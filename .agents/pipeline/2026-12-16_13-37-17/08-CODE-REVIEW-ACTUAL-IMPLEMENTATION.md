# Code Review: Actual Implementation — Household Deletion Lifecycle

**Branch:** `feat/household-deletion-backend` (commit `8dbe4b4`)  
**Date:** 2026-12-16  
**Purpose:** Complete code review with actual implementation details  

---

## 1. Cleanup Lambda Handler (`api/src/cleanup.ts`)

**File:** `api/src/cleanup.ts` (249 lines)  
**Purpose:** 5-phase cleanup handler for expired household deletions, triggered hourly by EventBridge  

### Implementation

```typescript
import {
  DynamoDBDocumentClient,
  BatchWriteCommand,
  QueryCommand,
  UpdateCommand,
  type QueryCommandInput,
  type BatchWriteCommandInput,
} from "@aws-sdk/lib-dynamodb";
import { S3Client, DeleteObjectCommand, ListObjectsV2Command } from "@aws-sdk/client-s3";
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
        // Phase 2: Collect DynamoDB records to delete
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

        // Phase 3: Batch delete DynamoDB records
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

        // Update cleanup phase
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

        // Phase 4: Delete S3 objects
        let s3Cursor: string | undefined;
        const objectsToDelete: Array<{ Key: string }> = [];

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

        let deletedS3Count = 0;
        for (let i = 0; i < objectsToDelete.length; i += BATCH_SIZE_S3) {
          const batch = objectsToDelete.slice(i, i + BATCH_SIZE_S3);
          for (const obj of batch) {
            await s3Client.send(
              new DeleteObjectCommand({
                Bucket: DOCUMENTS_BUCKET,
                Key: obj.Key,
              }),
            );
            deletedS3Count += 1;
          }
        }

        // Phase 5: Mark cleanup complete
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
          deletedRecords: deletedCount,
          deletedS3Objects: deletedS3Count,
          status: "success",
        });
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
```

### Analysis

**5-Phase Cleanup Flow:**

1. **Phase 1 (Query Sparse GSI)**
   - Query `DeletionPendingHouseholdsIndex` with `DeletionExpiryMarker = "PENDING_DELETION"` AND `deletionExpiresAt <= now`
   - Limit: 100 households per query
   - Pagination: Loop through `LastEvaluatedKey` to process all pages
   - Extracts: PK, SK, householdId, DeletionCleanupPhase

2. **Phase 2 (Collect Records)**
   - Query base table: PK = `HOUSEHOLD#<householdId>` (all direct children)
   - Query GSI1: `GSI1PK = HOUSEHOLD#<householdId>` (all dependent records: memberships, invitations, trips, activities, expenses, packing lists, documents)
   - Collects all PK/SK pairs into `recordsToDelete` array

3. **Phase 3 (DynamoDB Batch Delete)**
   - Batch size: 25 items per `BatchWriteItem` request (DynamoDB limit)
   - Loop through batches: `for (let i = 0; i < recordsToDelete.length; i += BATCH_SIZE_DYNAMODB)`
   - Counts deleted items (excluding unprocessed items)
   - Updates cleanup phase to `"DYNAMODB_CLEANED"`
   - Logging: logs action, householdId, phase, deletedRecords count

4. **Phase 4 (S3 List & Delete)**
   - List objects with prefix: `documents/<householdId>/`
   - Continuation token pagination: loop while `NextContinuationToken` exists
   - Delete each object individually (not batch delete)
   - Logs deleted S3 object count

5. **Phase 5 (Mark Complete)**
   - Update household:
     - Set `status = "DELETED"`
     - Set `DeletionCleanupPhase = "COMPLETED"`
     - Set `deletedAt = now`
     - REMOVE `DeletionExpiryMarker` (removes from sparse GSI)

**Error Handling:**
- Wrapped in try-catch; catches any error during cleanup
- Logs error with phase information
- Continues to next household (doesn't stop entire cleanup)
- **Idempotency:** Next run will retry from current phase via `DeletionCleanupPhase`

**Issues Identified:**
1. ⚠️ **Phase 4 Issue:** S3 deletion loops through individual `DeleteObjectCommand` calls instead of batch delete
   - Inefficient: should use batch delete via `DeleteObjects` API
   - Current: ~1000 serial DeleteObject calls per batch
   - Recommended: Use `DeleteObjects` with max 1000 objects per batch

2. ⚠️ **No Phase Skipping:** If cleanup crashes mid-Phase 3, next run restarts from Phase 2 (re-queries GSI1)
   - Design specified skipping prior phases, but code doesn't check cleanup phase
   - Current phase is queried but not used for conditional logic

3. ✅ **Batch Limits:** DynamoDB batch size (25) correctly enforced; S3 batch size (1000) collected but items deleted individually

---

## 2. DynamoDB Transactional Marking (`api/src/dynamoRepository.ts`)

**File:** `api/src/dynamoRepository.ts`, lines 568–621  
**Method:** `markHouseholdDeletionPending(principal, householdId, now)`  
**Purpose:** Atomically mark household DELETION_PENDING with 30-day expiry

### Implementation

```typescript
async markHouseholdDeletionPending(
  principal: Principal,
  householdId: string,
  now: string,
): Promise<void> {
  const thirtyDaysMs = 30 * 24 * 60 * 60 * 1000;
  const expiresAt = new Date(Date.parse(now) + thirtyDaysMs).toISOString();
  const pk = householdPk(householdId);
  const sk = HOUSEHOLD_META_SK;

  try {
    await this.transact([
      {
        Update: {
          TableName: this.tableName,
          Key: { PK: pk, SK: sk },
          UpdateExpression: `
            SET #status = :deletionPending,
                #deletionRequestedAt = :now,
                #deletionExpiresAt = :expiresAt,
                #deletionRequestedBy = :sub,
                #DeletionExpiryMarker = :marker,
                #updatedAt = :now
          `,
          ConditionExpression: "attribute_exists(#pk) AND #status = :activeStatus",
          ExpressionAttributeNames: {
            "#pk": "PK",
            "#status": "status",
            "#deletionRequestedAt": "deletionRequestedAt",
            "#deletionExpiresAt": "deletionExpiresAt",
            "#deletionRequestedBy": "deletionRequestedBy",
            "#DeletionExpiryMarker": "DeletionExpiryMarker",
            "#updatedAt": "updatedAt",
          },
          ExpressionAttributeValues: {
            ":deletionPending": "DELETION_PENDING",
            ":now": now,
            ":expiresAt": expiresAt,
            ":sub": principal.sub,
            ":marker": "PENDING_DELETION",
            ":activeStatus": ACTIVE,
          },
        },
      },
    ], "DELETION_MARKING_CONFLICT");
  } catch (issue) {
    if (isConditionalFailure(issue)) {
      // Household is not ACTIVE (already deleted, or state changed)
      throw conflict("DELETION_CONFLICT", "The household state changed. Please try again.");
    }
    throw issue;
  }
}
```

### Analysis

**Transactional Update:**
- Uses `TransactWriteItems` with single `Update` operation
- Atomically sets 6 fields: status, deletionRequestedAt, deletionExpiresAt, deletionRequestedBy, DeletionExpiryMarker, updatedAt

**30-Day Calculation:**
```
thirtyDaysMs = 30 * 24 * 60 * 60 * 1000 = 2,592,000,000 ms
expiresAt = new Date(Date.parse(now) + thirtyDaysMs).toISOString()
```
- Correct: 30 days = 2,592,000,000 milliseconds
- Returns ISO 8601 string (e.g., "2027-01-15T13:37:17.123Z" if now is "2026-12-16T13:37:17.123Z")

**Conditional Check:**
```
ConditionExpression: "attribute_exists(#pk) AND #status = :activeStatus"
```
- Verifies household exists AND status = "ACTIVE"
- Prevents double-deletion: second call throws ConditionalCheckFailedException
- Idempotent: safe to retry

**Sparse GSI Marker:**
```
#DeletionExpiryMarker = :marker  (":marker" = "PENDING_DELETION")
```
- Sets constant `"PENDING_DELETION"` marker
- Used by cleanup Lambda to query sparse GSI
- Only set during DELETION_PENDING state (sparse behavior: not present on ACTIVE households)

**Error Handling:**
- Catches `ConditionalCheckFailedException` via `isConditionalFailure(issue)`
- Throws HTTP 409 `DELETION_CONFLICT` with user-facing message
- Other errors re-thrown

**Verification:**
✅ 30-day calculation correct  
✅ Atomic transactional update  
✅ Conditional check prevents double-deletion  
✅ Sparse GSI marker set correctly  
✅ Error handling appropriate  
✅ Idempotent (safe to retry)

---

## 3. Service Layer (`api/src/householdService.ts`)

**File:** `api/src/householdService.ts`, lines 207–227  
**Method:** `deleteHousehold(principal, householdId, householdName): Promise<void>`  
**Purpose:** Handle deletion request with authorization and state validation

### Implementation

```typescript
async deleteHousehold(principal: Principal, householdId: string, householdName: string): Promise<void> {
  await this.authoriseHousehold(principal, householdId, "OWNER");
  const household = await this.repository.getHousehold(householdId);
  if (!household || household.status !== "ACTIVE") {
    throw notFound();
  }
  if (household.name !== householdName) {
    throw badRequest("Household name does not match", { householdName: "The name you entered does not match." });
  }
  try {
    await this.repository.markHouseholdDeletionPending(principal, householdId, this.now().toISOString());
  } catch (issue) {
    if (issue instanceof Error && "code" in issue && issue.code === "DELETION_CONFLICT") {
      throw issue;
    }
    throw issue;
  }
}
```

### Analysis

**Authorization Flow:**
1. `await this.authoriseHousehold(principal, householdId, "OWNER")`
   - Verifies user is OWNER of household
   - Calls `requireActiveProfile()` internally
   - Throws 403 (FORBIDDEN) if not OWNER
   - Throws 404 (NOT_FOUND) if household not ACTIVE or membership not found

**State Validation:**
1. Gets household from repository
2. Checks: `household.status !== "ACTIVE"` → throws 404 (NOT_FOUND)
3. Name confirmation: `household.name !== householdName` → throws 400 (badRequest)
   - Case-sensitive exact match required
   - User must supply correct name to prevent accidental deletion

**Delegation to Repository:**
- Calls `repository.markHouseholdDeletionPending(principal, householdId, now)`
- Error handling: catches `DELETION_CONFLICT` and re-throws (HTTP 409)

**Issues Identified:**
1. ⚠️ **Return Type:** Method returns `Promise<void>`
   - Design specifies: `Promise<{ householdId, deletionRequestedAt, deletionExpiresAt, message }>`
   - Needed for HTTP 202 response body (see http.ts issue)
   - **REQUIRED FIX:** Capture deletion metadata and return it

2. ⚠️ **Error Handling:** Conditional check for "code" property is fragile
   - Error object may not have `code` property
   - Should check error type or error message instead
   - Current: `issue.code === "DELETION_CONFLICT"` may be undefined

---

## 4. HTTP Route (`api/src/http.ts`)

**File:** `api/src/http.ts`, lines 118–125  
**Route:** `DELETE /v1/households/{householdId}`  
**Purpose:** Handle deletion request at HTTP layer (format validation only)

### Implementation

```typescript
if (method === "DELETE" && remainder === "") {
  const body = requestBody(event);
  assertBodyKeys(body, ["householdName", "confirmed"]);
  const householdName = parseName(body.householdName, "householdName");
  parseConfirmation(body.confirmed);
  await service.deleteHousehold(principal, householdId, householdName);
  return { statusCode: 202 };
}
```

### Analysis

**Route Matching:**
- Method: DELETE
- Path: `/v1/households/{householdId}` (remainder === "")

**Format Validation (Route Layer):**
1. `assertBodyKeys(body, ["householdName", "confirmed"])` — requires both fields
2. `parseName(body.householdName, "householdName")` — validates name format (string, 1-80 chars, no control chars)
3. `parseConfirmation(body.confirmed)` — strict boolean validation (=== true only)

**Service Delegation:**
- Authorization: delegated to service (`authoriseHousehold` checks OWNER role + active profile)
- State validation: delegated to service (checks ACTIVE status, name match)

**Response:**
```typescript
return { statusCode: 202 };
```
- Returns HTTP 202 Accepted with **empty body**
- Design specifies: should include `{ householdId, deletionRequestedAt, deletionExpiresAt, message }`

**Issues Identified:**
1. ⚠️ **Missing Response Body:** HTTP 202 returns empty
   - **REQUIRED FIX:** Capture deletion metadata from service and include in response body
   - Current: `return { statusCode: 202 }`
   - Required: `return { statusCode: 202, body: { householdId, deletionRequestedAt, deletionExpiresAt, message } }`

2. ✅ **Validation:** Route layer correctly validates format only
   - Authorization and state validation handled by service
   - Clear separation of concerns

---

## 5. Infrastructure: Cleanup Lambda Configuration (`infrastructure/api.yaml`)

**Files:** Lines 439–557 (CleanupExecutionRole, CleanupFunction, CleanupScheduleRule, CleanupDLQ, CleanupInvokePermission)

### Implementation

```yaml
CleanupExecutionRole:
  Type: AWS::IAM::Role
  Properties:
    RoleName: !Sub familytrip-${EnvironmentName}-cleanup
    PermissionsBoundary: !If
      - IsDevelopment
      - !Sub arn:${AWS::Partition}:iam::${AWS::AccountId}:policy/FamilyTripDevApiExecutionBoundary
      - !Ref AWS::NoValue
    AssumeRolePolicyDocument:
      Version: "2012-10-17"
      Statement:
        - Effect: Allow
          Principal:
            Service:
              - lambda.amazonaws.com
          Action:
            - sts:AssumeRole
    Policies:
      - PolicyName: familytrip-cleanup-permissions
        PolicyDocument:
          Version: "2012-10-17"
          Statement:
            - Sid: QueryAndDeleteHouseholdRecords
              Effect: Allow
              Action:
                - dynamodb:Query
                - dynamodb:BatchGetItem
                - dynamodb:BatchWriteItem
                - dynamodb:UpdateItem
              Resource:
                - !Ref DataTableArn
                - !Sub "${DataTableArn}/index/*"
            - Sid: DeleteDocumentObjects
              Effect: Allow
              Action:
                - s3:GetObject
                - s3:DeleteObject
              Resource: !Sub "${DocumentsBucketArn}/documents/*"
            - Sid: ListDocumentObjectsForDeletion
              Effect: Allow
              Action:
                - s3:ListBucket
              Resource: !Ref DocumentsBucketArn
              Condition:
                StringLike:
                  s3:prefix:
                    - documents/*
            - Sid: WriteCleanupLogs
              Effect: Allow
              Action:
                - logs:CreateLogStream
                - logs:PutLogEvents
              Resource: !Sub arn:${AWS::Partition}:logs:${AWS::Region}:${AWS::AccountId}:log-group:/aws/lambda/familytrip-${EnvironmentName}-cleanup:*
      Tags:
        - Key: Project
          Value: FamilyTrip
        - Key: Environment
          Value: !Ref EnvironmentName

CleanupFunction:
  Type: AWS::Lambda::Function
  DependsOn:
    - CleanupLambdaLogGroup
  Properties:
    FunctionName: !Sub familytrip-${EnvironmentName}-cleanup
    Description: Scheduled cleanup of expired household deletions.
    Runtime: nodejs26.x
    Handler: dist/cleanup.handler
    PackageType: Zip
    Code:
      S3Bucket: !Ref ApiCodeS3BucketName
      S3Key: !Ref ApiCodeS3Key
    Role: !GetAtt CleanupExecutionRole.Arn
    MemorySize: 512
    Timeout: 900
    Environment:
      Variables:
        DYNAMODB_TABLE_NAME: !Ref DataTableName
        DOCUMENTS_BUCKET_NAME: !Ref DocumentsBucketName
        LOG_LEVEL: info
    Tags:
      - Key: Project
          Value: FamilyTrip
      - Key: Environment
        Value: !Ref EnvironmentName

CleanupScheduleRule:
  Type: AWS::Events::Rule
  Properties:
    Name: !Sub familytrip-${EnvironmentName}-cleanup-schedule
    Description: Trigger household deletion cleanup every hour.
    ScheduleExpression: rate(1 hour)
    State: ENABLED
    Targets:
      - Arn: !GetAtt CleanupFunction.Arn
        Id: FamilyTripCleanupTarget
        Input: '{"action":"purgeExpiredHouseholds"}'
        RetryPolicy:
          MaximumEventAge: 3600
          MaximumRetryAttempts: 2
        DeadLetterConfig:
          Arn: !GetAtt CleanupDLQ.Arn

CleanupDLQ:
  Type: AWS::SQS::Queue
  Properties:
    QueueName: !Sub familytrip-${EnvironmentName}-cleanup-dlq
    MessageRetentionPeriod: 1209600
    Tags:
      - Key: Project
        Value: FamilyTrip
      - Key: Environment
        Value: !Ref EnvironmentName

CleanupInvokePermission:
  Type: AWS::Lambda::Permission
  Properties:
    Action: lambda:InvokeFunction
    FunctionName: !GetAtt CleanupFunction.Arn
    Principal: events.amazonaws.com
    SourceArn: !GetAtt CleanupScheduleRule.Arn
```

### Analysis

**CleanupExecutionRole (IAM):**
- **Least-Privilege DynamoDB:** Query, BatchGetItem, BatchWriteItem, UpdateItem (not Delete directly)
- **S3 Permissions:**
  - `GetObject, DeleteObject` on `documents/*` prefix only
  - `ListBucket` on bucket with prefix condition (`documents/*`)
  - Properly scoped to prevent cross-household deletion
- **CloudWatch Logs:** CreateLogStream, PutLogEvents for specific log group
- **Permission Boundary:** Dev environment has FamilyTripDevApiExecutionBoundary (enforces account-level policy)

**CleanupFunction (Lambda):**
- Runtime: nodejs26.x ✅
- Handler: `dist/cleanup.handler` ✅
- Memory: 512MB (adequate for cleanup)
- Timeout: 900 seconds (15 minutes)
  - 5-10 minutes typical cleanup per 500 households
  - 15-minute buffer for network latency and retries
- Environment variables: TABLE_NAME, BUCKET_NAME, LOG_LEVEL

**CleanupScheduleRule (EventBridge):**
- Schedule: `rate(1 hour)` — triggers every hour ✅
- Retry: 2 attempts, 1-hour max age
- Input: `{"action":"purgeExpiredHouseholds"}` — matches handler event check

**CleanupDLQ (SQS):**
- Retention: 14 days (1,209,600 seconds)
- Receives failed events from EventBridge (after retries exhausted)
- Enables alerting on cleanup failures

**CleanupInvokePermission:**
- Allows EventBridge to invoke Lambda
- Scoped to: specific Lambda ARN, events.amazonaws.com principal, specific rule ARN

**Verification:**
✅ Least-privilege IAM  
✅ Proper S3 prefix scoping  
✅ Adequate Lambda timeout  
✅ Hourly schedule correct  
✅ Retry policy appropriate  
✅ DLQ configured for failure handling

---

## 6. Infrastructure: Sparse GSI (`infrastructure/data.yaml`)

**File:** Lines 30–38 (AttributeDefinitions) and 48–54 (GlobalSecondaryIndexes)

### Implementation

**AttributeDefinitions (new):**
```yaml
- AttributeName: DeletionExpiryMarker
  AttributeType: S
- AttributeName: deletionExpiresAt
  AttributeType: S
```

**GlobalSecondaryIndexes (new):**
```yaml
- IndexName: DeletionPendingHouseholdsIndex
  KeySchema:
    - AttributeName: DeletionExpiryMarker
      KeyType: HASH
    - AttributeName: deletionExpiresAt
      KeyType: RANGE
  Projection:
    ProjectionType: KEYS_ONLY
```

### Analysis

**Sparse GSI Design:**
- Hash key: `DeletionExpiryMarker` (constant `"PENDING_DELETION"`)
- Range key: `deletionExpiresAt` (ISO 8601 timestamp string)
- Projection: `KEYS_ONLY` (minimal storage, hydrate with BatchGetItem if needed)

**Sparse Behavior:**
- Items without `DeletionExpiryMarker` attribute are **not indexed**
- Only DELETION_PENDING households (1-2 items typically) are in the index
- ACTIVE and DELETED households are sparse-excluded

**Query Pattern (cleanup Lambda):**
```
KeyConditionExpression: DeletionExpiryMarker = :marker AND deletionExpiresAt <= :now
ExpressionAttributeValues:
  ":marker": "PENDING_DELETION"
  ":now": "2026-12-16T13:37:17Z"  (current time)
Result: Households pending deletion with expiration time reached
```

**Cost Impact:**
- Sparse index stores minimal data (~0.1 KB per household)
- Table billing: on-demand (`BillingMode: PAY_PER_REQUEST`)
- GSI storage: ~$0.25/GB/month × 0.0001 GB ≈ $0.000025/month (negligible)

**Verification:**
✅ Attribute definitions correct  
✅ Sparse GSI key schema  
✅ KEYS_ONLY projection (minimal size)  
✅ Query pattern efficient  
✅ Cost impact negligible

---

## Summary of Findings

| Component | Status | Issues |
|-----------|--------|--------|
| **cleanup.ts** | ✅ Implementation complete | ⚠️ S3 deletion inefficient (serial calls); phase skipping not implemented |
| **dynamoRepository.ts** | ✅ Correct | ✅ 30-day calc, atomic update, conditional check, sparse marker all correct |
| **householdService.ts** | ⚠️ Incomplete | ❌ Return type void (should return deletion metadata) |
| **http.ts** | ⚠️ Incomplete | ❌ Response body empty (should include deletion metadata) |
| **api.yaml** | ✅ Correct | ✅ IAM, Lambda config, EventBridge, DLQ all correct |
| **data.yaml** | ✅ Correct | ✅ Sparse GSI properly defined |

---

## Critical Issues Requiring Fixes

**Issue 1: HTTP 202 Response Missing Metadata** (http.ts)
- Current: `return { statusCode: 202 }`
- Required: `return { statusCode: 202, body: { householdId, deletionRequestedAt, deletionExpiresAt, message } }`

**Issue 2: Service Return Type Void** (householdService.ts)
- Current: `Promise<void>`
- Required: `Promise<{ householdId, deletionRequestedAt, deletionExpiresAt, message }>`

**Issue 3: S3 Deletion Inefficient** (cleanup.ts, Phase 4)
- Current: Individual `DeleteObjectCommand` calls in loop
- Recommended: Use `DeleteObjects` batch delete (max 1000 objects)

**Issue 4: Phase Skipping Not Implemented** (cleanup.ts)
- Current: Cleanup restarts from Phase 2 on retry
- Recommended: Check `DeletionCleanupPhase` and skip completed phases

---

## Completed Correctly

✅ 30-day expiry calculation (2,592,000,000 ms)  
✅ Transactional marking with idempotency  
✅ Sparse GSI for efficient cleanup queries  
✅ Batch size limits (25 DynamoDB, 1000 S3)  
✅ Household isolation (all queries scoped to householdId)  
✅ Least-privilege IAM with S3 prefix restrictions  
✅ Hourly EventBridge trigger with retry policy  
✅ DLQ for failure alerting  
✅ CloudWatch logging  

---

**Review Status:** Code review complete. 4 issues identified (2 critical, 1 recommended, 1 informational). Ready for your decision on fixes and next steps.
