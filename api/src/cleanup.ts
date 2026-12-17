import {
  DynamoDBDocumentClient,
  BatchWriteCommand,
  QueryCommand,
  UpdateCommand,
  type QueryCommandInput,
  type BatchWriteCommandInput,
} from "@aws-sdk/lib-dynamodb";
import { S3Client, DeleteObjectCommand, ListObjectsV2Command, DeleteObjectsCommand } from "@aws-sdk/client-s3";
import { DynamoDBClient } from "@aws-sdk/client-dynamodb";

const TABLE_NAME = process.env.DYNAMODB_TABLE_NAME || "";
const DOCUMENTS_BUCKET = process.env.DOCUMENTS_BUCKET_NAME || "";

const dynamoClient = DynamoDBDocumentClient.from(new DynamoDBClient({}));
const s3Client = new S3Client({});

const HOUSEHOLD_META_SK = "META";
const DELETION_PENDING = "DELETION_PENDING";
const DELETION_GSI_NAME = "DeletionPendingHouseholdsIndex";
const BATCH_SIZE_DYNAMODB = 25;
const BATCH_SIZE_S3 = 1000;

interface CleanupLog {
  action: string;
  householdId: string;
  phase: string;
  deletedRecords?: number;
  deletedS3Objects?: number;
  durationMs?: number;
  status: "success" | "partial_failure" | "failure";
  error?: string;
}

function logCleanup(log: CleanupLog): void {
  console.log(JSON.stringify(log));
}

export async function handler(event: { action?: string }): Promise<void> {
  if (event.action !== "purgeExpiredHouseholds") {
    logCleanup({
      action: "unknown_action",
      householdId: "N/A",
      phase: "INIT",
      status: "failure",
      error: "Unknown action",
    });
    return;
  }

  const now = new Date().toISOString();
  let queryCursor: Record<string, unknown> | undefined;

  do {
    // Phase 1: Query pending households with expired times
    const queryInput: QueryCommandInput = {
      TableName: TABLE_NAME,
      IndexName: DELETION_GSI_NAME,
      KeyConditionExpression: "DeletionExpiryMarker = :marker AND deletionExpiresAt <= :now",
      ExpressionAttributeValues: {
        ":marker": DELETION_PENDING,
        ":now": now,
      },
      ProjectionExpression: "PK, SK, householdId, DeletionCleanupPhase",
      Limit: 100,
      ...(queryCursor ? { ExclusiveStartKey: queryCursor } : {}),
    };

    const queryResult = await dynamoClient.send(new QueryCommand(queryInput));
    const households = queryResult.Items || [];

    for (const householdRow of households) {
      const pk = householdRow.PK as string;
      const householdId = pk.replace(/^HOUSEHOLD#/, "");
      const cleanupPhase = (householdRow.DeletionCleanupPhase as string | undefined) || "STARTED";

      try {
        // Skip phases that have already completed
        if (cleanupPhase === "COMPLETED") {
          logCleanup({
            action: "purgeExpiredHousehold",
            householdId,
            phase: "SKIP",
            status: "success",
            error: "Already completed",
          });
          continue;
        }

        // Phase 2 & 3: Collect and delete DynamoDB records (skip if already done)
        if (cleanupPhase === "STARTED") {
          const recordsToDelete: Array<{ PK: string; SK: string }> = [];

          // Query base table for all records under household
          const baseTableQuery: QueryCommandInput = {
            TableName: TABLE_NAME,
            KeyConditionExpression: "PK = :pk",
            ExpressionAttributeValues: { ":pk": pk },
            ProjectionExpression: "PK, SK",
          };

          let baseTableCursor: Record<string, unknown> | undefined;
          do {
            const baseResult = await dynamoClient.send(
              new QueryCommand({
                ...baseTableQuery,
                ...(baseTableCursor ? { ExclusiveStartKey: baseTableCursor } : {}),
              }),
            );
            recordsToDelete.push(
              ...((baseResult.Items || []).map((item) => ({
                PK: item.PK as string,
                SK: item.SK as string,
              }))),
            );
            baseTableCursor = baseResult.LastEvaluatedKey;
          } while (baseTableCursor);

          // Query GSI1 for dependent records (invitations, memberships, etc.)
          let gsi1Cursor: Record<string, unknown> | undefined;
          do {
            const gsi1Result = await dynamoClient.send(
              new QueryCommand({
                TableName: TABLE_NAME,
                IndexName: "HouseholdResourceIndex",
                KeyConditionExpression: "GSI1PK = :pk",
                ExpressionAttributeValues: { ":pk": pk },
                ProjectionExpression: "PK, SK",
                ...(gsi1Cursor ? { ExclusiveStartKey: gsi1Cursor } : {}),
              }),
            );
            recordsToDelete.push(
              ...((gsi1Result.Items || []).map((item) => ({
                PK: item.PK as string,
                SK: item.SK as string,
              }))),
            );
            gsi1Cursor = gsi1Result.LastEvaluatedKey;
          } while (gsi1Cursor);

          // Batch delete DynamoDB records
          let deletedCount = 0;
          for (let i = 0; i < recordsToDelete.length; i += BATCH_SIZE_DYNAMODB) {
            const batch = recordsToDelete.slice(i, i + BATCH_SIZE_DYNAMODB);
            const writeInput: BatchWriteCommandInput = {
              RequestItems: {
                [TABLE_NAME]: batch.map((item) => ({
                  DeleteRequest: { Key: { PK: item.PK, SK: item.SK } },
                })),
              },
            };
            const writeResult = await dynamoClient.send(new BatchWriteCommand(writeInput));
            deletedCount += batch.length - ((writeResult.UnprocessedItems?.[TABLE_NAME] || []).length);
          }

          // Update cleanup phase to DYNAMODB_CLEANED
          await dynamoClient.send(
            new UpdateCommand({
              TableName: TABLE_NAME,
              Key: { PK: pk, SK: HOUSEHOLD_META_SK },
              UpdateExpression: "SET DeletionCleanupPhase = :phase, updatedAt = :now",
              ExpressionAttributeValues: {
                ":phase": "DYNAMODB_CLEANED",
                ":now": now,
              },
            }),
          );

          logCleanup({
            action: "purgeExpiredHousehold",
            householdId,
            phase: "DYNAMODB_CLEANED",
            deletedRecords: deletedCount,
            status: "success",
          });
        }

        // Phase 4 & 5: Delete S3 objects and mark complete (skip if already done)
        if (cleanupPhase === "STARTED" || cleanupPhase === "DYNAMODB_CLEANED") {
          let s3Cursor: string | undefined;
          const objectsToDelete: Array<{ Key: string }> = [];

          // Query S3 for all objects under household
          do {
            const listResult = await s3Client.send(
              new ListObjectsV2Command({
                Bucket: DOCUMENTS_BUCKET,
                Prefix: `documents/${householdId}/`,
                MaxKeys: 1000,
                ContinuationToken: s3Cursor,
              }),
            );
            if (listResult.Contents) {
              objectsToDelete.push(...listResult.Contents.map((obj) => ({ Key: obj.Key! })));
            }
            s3Cursor = listResult.NextContinuationToken;
          } while (s3Cursor);

          // Batch delete S3 objects (using DeleteObjects API, not individual calls)
          let deletedS3Count = 0;
          for (let i = 0; i < objectsToDelete.length; i += BATCH_SIZE_S3) {
            const batch = objectsToDelete.slice(i, i + BATCH_SIZE_S3);
            if (batch.length > 0) {
              const deleteResult = await s3Client.send(
                new DeleteObjectsCommand({
                  Bucket: DOCUMENTS_BUCKET,
                  Delete: {
                    Objects: batch.map((obj) => ({ Key: obj.Key })),
                  },
                }),
              );
              deletedS3Count += (deleteResult.Deleted || []).length;
              // Log any failures but continue (DeleteObjects returns partial successes)
              if (deleteResult.Errors && deleteResult.Errors.length > 0) {
                logCleanup({
                  action: "s3_deletion_partial_failure",
                  householdId,
                  phase: "S3_CLEANED",
                  status: "partial_failure",
                  error: `${deleteResult.Errors.length} objects failed to delete`,
                });
              }
            }
          }

          // Update cleanup phase to S3_CLEANED before marking DELETED
          await dynamoClient.send(
            new UpdateCommand({
              TableName: TABLE_NAME,
              Key: { PK: pk, SK: HOUSEHOLD_META_SK },
              UpdateExpression: "SET DeletionCleanupPhase = :phase, updatedAt = :now",
              ExpressionAttributeValues: {
                ":phase": "S3_CLEANED",
                ":now": now,
              },
            }),
          );

          // Mark cleanup complete: set status=DELETED, remove sparse marker, set deletedAt
          await dynamoClient.send(
            new UpdateCommand({
              TableName: TABLE_NAME,
              Key: { PK: pk, SK: HOUSEHOLD_META_SK },
              UpdateExpression:
                "SET #status = :deleted, DeletionCleanupPhase = :completed, deletedAt = :now, updatedAt = :now REMOVE DeletionExpiryMarker",
              ExpressionAttributeNames: {
                "#status": "status",
              },
              ExpressionAttributeValues: {
                ":deleted": "DELETED",
                ":completed": "COMPLETED",
                ":now": now,
              },
            }),
          );

          logCleanup({
            action: "purgeExpiredHousehold",
            householdId,
            phase: "COMPLETED",
            deletedRecords: 0,
            deletedS3Objects: deletedS3Count,
            status: "success",
          });
        }
      } catch (issue) {
        logCleanup({
          action: "purgeExpiredHousehold",
          householdId,
          phase: cleanupPhase,
          status: "failure",
          error: issue instanceof Error ? issue.message : String(issue),
        });
        // Continue to next household; this one will retry on next invocation
      }
    }

    queryCursor = queryResult.LastEvaluatedKey;
  } while (queryCursor);
}
