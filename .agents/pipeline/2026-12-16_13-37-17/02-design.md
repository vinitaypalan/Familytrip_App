# Household Deletion Lifecycle — Technical Design

**Workflow:** `wf_2e85073f416ca8ef`  
**Phase:** Backend implementation and testing (pre-deployment)  
**Date:** 2026-12-16  
**Based on Requirements:** `.agents/pipeline/2026-12-16_13-37-17/01-requirements.md`

---

## Overview

This design specifies the backend implementation of the household deletion lifecycle, which allows household owners to request deletion with a 30-day recovery window, then permanently purges all associated data via scheduled Lambda cleanup. The implementation preserves the existing API patterns, service-layer authorization model, and DynamoDB single-table design. It adds:

- HTTP DELETE endpoint with strict boolean confirmation validation
- Service-layer authorization and state management
- Transactional DynamoDB marking with sparse GSI support
- Scheduled cleanup Lambda function triggered hourly via EventBridge
- Comprehensive test coverage (unit, integration, cleanup simulation)

All changes are confined to the backend; no frontend modifications are required. No AWS resources will be deployed during this phase. Test households are disposable; production households (Test, Cousins) are never modified.

---

## Technology Stack (Locked)

- **Language:** TypeScript 6.0.3
- **Runtime:** Node.js 26 (Lambda, build)
- **HTTP Framework:** AWS Lambda with API Gateway HTTP API (existing)
- **Database:** AWS DynamoDB single-table design (existing tables, new sparse GSI)
- **Scheduled Execution:** AWS EventBridge rule → Lambda (new)
- **Build Tool:** Vite (existing)
- **Test Framework:** Vitest (existing)
- **IAM:** Least-privilege execution role with explicit permissions (new role for cleanup Lambda)

---

## Architectural Decisions

### 1. Deletion as Soft Deletion, then Hard Deletion

**Decision:** Use a two-phase deletion model: immediate soft-marking with `DELETION_PENDING` status, then scheduled hard-deletion after 30 days.

**Rationale:**
- Recoverable within 30 days (future phase requirement)
- Prevents accidental permanent loss
- Allows audit trail and manual intervention
- Separates authorization (owner approval) from automatic cleanup (batch process)

### 2. Sparse GSI for Cleanup Query Efficiency

**Decision:** Add `DeletionExpiryMarker` attribute (value `"PENDING_DELETION"`) and sparse GSI `DeletionPendingHouseholdsIndex` to query only expired households.

**Rationale:**
- Table scan would be O(n) across all households; GSI query is O(expired households) only
- Sparse index contains only households with `DeletionExpiryMarker` attribute, keeping index small
- DynamoDB charges only for data stored; sparse GSI avoids bloat from ACTIVE households
- Existing code uses GSI1 and GSI2 for membership/invitation queries; new GSI is independent

**Limitations:** Households without the marker are not included in the index (this is correct behavior).

### 3. Scheduled Cleanup via EventBridge + Lambda

**Decision:** Use EventBridge to trigger a cleanup Lambda every hour (rate-based rule), not Lambda-on-DynamoDB-Stream or TTL.

**Rationale:**
- TTL is eventual (not guaranteed within 30 days) and not suitable for critical deletions
- DynamoDB Streams add complexity and cost for filtering
- EventBridge rate-based rule is explicit, testable, and allows manual triggers
- Cleanup is idempotent: can retry or run manually without data corruption
- Handles DynamoDB batch limits (25 items) and S3 deletion limits (1000 objects) explicitly

### 4. Transactional Deletion Marking

**Decision:** Use `TransactWriteItems` to atomically mark household `DELETION_PENDING` with status, timestamps, and markers in a single operation.

**Rationale:**
- Prevents race conditions (e.g., marking deleted, then failing to record who requested it)
- Idempotent: second call with same household raises ConditionalCheckFailedException (safe to retry)
- Condition checks that household is ACTIVE, preventing double-deletion

### 5. Access Control During Deletion Window

**Decision:** Treat `DELETION_PENDING` and `DELETED` households as not found (HTTP 404) for all API consumers, including the original owner.

**Rationale:**
- Clear semantics: deleted household is gone from API perspective
- Prevents accidental access or modification during cleanup
- Existing `getHousehold()` method already has status checks; leverage centralized guard
- Recovery endpoint (future phase) will have explicit authorization separate from main API

### 6. Household Isolation in Cleanup

**Decision:** Query and delete only records under the specific household being cleaned up; do not use prefix or pattern matching that could leak across households.

**Rationale:**
- Security: prevents accidental deletion of another household's data
- Data integrity: each household's cleanup is independent
- Testability: can verify isolation in unit tests

### 7. Validation Responsibility

**Decision:** Route layer validates format (strict boolean, non-empty string); service layer validates state and authorization.

**Rationale:**
- Aligns with existing patterns (validation.ts for format, service for business logic)
- Route layer is stateless; service layer accesses repository
- Clear error handling: 400 for bad format, 403/404 for auth/state

---

## Implementation Details

### FR1: HTTP DELETE Endpoint (api/src/http.ts)

**Route Pattern:** `DELETE /v1/households/{householdId}`

**Route-Layer Validation:**
```typescript
// In dispatch() function, add new conditional:
if (method === "DELETE" && remainder === "") {
  const body = requestBody(event);
  assertBodyKeys(body, ["householdName", "confirmed"]);
  
  // Validate format, not state
  const householdName = parseName(body.householdName, "householdName");
  parseConfirmation(body.confirmed); // Throws if not exactly true
  
  // Call service with validated inputs
  await service.deleteHousehold(principal, householdId, householdName);
  return { statusCode: 202 }; // Empty body, accepted for async processing
}
```

**Request Validation:**
- Extract `householdId` from URL path: validate as UUID via `parseId()`
- Parse request body:
  - `householdName`: required, non-empty string (use existing `parseName()`)
  - `confirmed`: required, must be strictly `true` boolean (new `parseConfirmation()`)
- If validation fails, throw `badRequest()` with field-level errors
- Do NOT proceed to service layer if validation fails

**Response:**
- Success: HTTP 202 Accepted, empty body
- Validation failure: HTTP 400 with field errors
- Authorization failure: Delegated to service layer, returns 403 or 404
- State conflict: Delegated to service layer, returns 404 or 409

---

### FR2: HouseholdService.deleteHousehold() (api/src/householdService.ts)

**Method Signature:**
```typescript
async deleteHousehold(
  principal: Principal,
  householdId: string,
  householdName: string
): Promise<void>
```

**Authorization & State Validation:**

1. **Active Profile Check:** Implicit via `authoriseHousehold()` call, which calls `requireActiveProfile()`
2. **OWNER Authorization:** Call `authoriseHousehold(principal, householdId, "OWNER")`
   - Returns `Membership` if authorized
   - Throws HTTP 403 if not OWNER
   - Throws HTTP 404 if household not found (leverages existing behavior)
3. **Retrieve Household:** Call `repository.getHousehold(householdId)`
   - Verify status is `ACTIVE` (not already deleted)
   - Throw HTTP 404 if status is `DELETION_PENDING` or `DELETED`
   - Throw HTTP 404 if household does not exist
4. **Name Confirmation:** Compare `householdName` (from request) with `household.name` (from DB)
   - Case-sensitive exact match required
   - Throw HTTP 400 `badRequest("Household name does not match", { householdName: "..." })`  if mismatch
5. **Delegate to Repository:** Call `repository.markHouseholdDeletionPending(principal, householdId, now.toISOString())`
   - Pass current ISO 8601 timestamp
   - On success, return void
   - On transactional conflict (ConditionalCheckFailedException), throw HTTP 409

**Error Handling:**
- Authorization errors from `authoriseHousehold()`: re-throw as-is (403, 404 from existing code)
- Household not found: throw HTTP 404
- Household already DELETION_PENDING: throw HTTP 404
- Name mismatch: throw HTTP 400 with field error
- Repository transactional conflict: throw HTTP 409

**Example Code Flow:**
```typescript
async deleteHousehold(
  principal: Principal,
  householdId: string,
  householdName: string,
): Promise<void> {
  // Authorization & active profile check
  await this.authoriseHousehold(principal, householdId, "OWNER");
  
  // Retrieve and validate household state
  const household = await this.repository.getHousehold(householdId);
  if (!household || household.status !== "ACTIVE") {
    throw notFound();
  }
  
  // Name confirmation
  if (household.name !== householdName) {
    throw badRequest("Household name does not match", { householdName: "..." });
  }
  
  // Delegate to repository
  try {
    await this.repository.markHouseholdDeletionPending(principal, householdId, this.now().toISOString());
  } catch (issue) {
    if (isConditionalFailure(issue)) {
      throw conflict("DELETION_CONFLICT", "The household state changed. Please try again.");
    }
    throw issue;
  }
}
```

---

### FR3 & FR6: Type Definitions & Validation Helper (api/src/types.ts, api/src/validation.ts)

**Add to types.ts:**

```typescript
// Update HouseholdStatus union to include DELETED
export type HouseholdStatus = "ACTIVE" | "DELETION_PENDING" | "DELETED";

// Add optional deletion lifecycle fields to Household interface
export interface Household {
  householdId: string;
  name: string;
  status: HouseholdStatus;
  createdAt: string;
  updatedAt: string;
  
  // Deletion lifecycle (optional, populated during/after deletion)
  deletionRequestedAt?: string;      // ISO 8601 when deletion was requested
  deletionExpiresAt?: string;        // ISO 8601 when deletion expires (deletionRequestedAt + 30 days)
  deletionRequestedBy?: string;      // principal.sub of who requested deletion
  deletedAt?: string;                // ISO 8601 when purge completed (set during cleanup)
  
  // Sparse index support
  DeletionExpiryMarker?: string;     // "PENDING_DELETION" (only when status = "DELETION_PENDING")
  DeletionCleanupPhase?: "STARTED" | "DYNAMODB_CLEANED" | "S3_CLEANED" | "COMPLETED";
}
```

**Add to validation.ts:**

```typescript
export function parseConfirmation(value: unknown): boolean {
  if (value !== true) {
    throw badRequest("Check the highlighted fields.", {
      confirmed: "You must acknowledge this action to continue.",
    });
  }
  return true;
}
```

**Rationale for `value !== true`:**
- Rejects `"true"` (string), `1` (number), `null`, `undefined`, `{}`, `[]`
- Accepts only the boolean literal `true`
- Aligns with strict input validation pattern already used in `principalFromClaims()`

---

### FR4: Repository Interface (api/src/repository.ts)

**Add to HouseholdRepository interface:**

```typescript
export interface HouseholdRepository {
  // ... existing methods ...
  
  /**
   * Mark a household as DELETION_PENDING with expiration timestamp.
   * Atomically updates status and stores deletion metadata.
   * 
   * @param principal Current user (authorization already verified by caller)
   * @param householdId The household to mark for deletion
   * @param now ISO 8601 current timestamp
   * @throws HttpError 409 if household is not ACTIVE (already deleted or state changed)
   */
  markHouseholdDeletionPending(
    principal: Principal,
    householdId: string,
    now: string,
  ): Promise<void>;
}
```

---

### FR5: DynamoDB Implementation (api/src/dynamoRepository.ts)

**Add to DynamoHouseholdRepository class:**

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
      throw conflict("HOUSEHOLD_NOT_ACTIVE", "The household state changed. Please try again.");
    }
    throw issue;
  }
}
```

**Idempotency:** 
- Calling twice with same `householdId` on the same household:
  - First call: succeeds, sets DELETION_PENDING
  - Second call: fails condition check (not ACTIVE), throws 409 (safe to retry at HTTP layer)

**Error Handling:**
- `ConditionalCheckFailedException`: Household is not ACTIVE → throw HTTP 409
- DynamoDB service error (timeout, rate limit): Let bubble (caller handles retry)

---

### FR7 & FR8: Scheduled Cleanup Infrastructure & Lambda

**Add to infrastructure/data.yaml:**

Add sparse GSI for deletion query (before closing GlobalSecondaryIndexes):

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

Add attribute definitions (if not already present):

```yaml
- AttributeName: DeletionExpiryMarker
  AttributeType: S
- AttributeName: deletionExpiresAt
  AttributeType: S
```

**Add to infrastructure/api.yaml:**

Add cleanup Lambda function and execution role:

```yaml
CleanupLambdaLogGroup:
  Type: AWS::Logs::LogGroup
  DeletionPolicy: Retain
  UpdateReplacePolicy: Retain
  Properties:
    LogGroupName: !Sub /aws/lambda/familytrip-${EnvironmentName}-cleanup
    RetentionInDays: !Ref LogRetentionInDays
    Tags:
      - Key: Project
        Value: FamilyTrip
      - Key: Environment
        Value: !Ref EnvironmentName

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

**Cleanup Lambda Implementation (api/src/cleanup.ts):**

```typescript
import {
  DynamoDBDocumentClient,
  BatchGetCommand,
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
const ACTIVE = "ACTIVE";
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

function householdPk(householdId: string): string {
  return `HOUSEHOLD#${householdId}`;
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
          const baseResult = await dynamoClient.send(new QueryCommand({
            ...baseTableQuery,
            ...(baseTableCursor ? { ExclusiveStartKey: baseTableCursor } : {}),
          }));
          recordsToDelete.push(...((baseResult.Items || []).map(item => ({
            PK: item.PK as string,
            SK: item.SK as string,
          }))));
          baseTableCursor = baseResult.LastEvaluatedKey;
        } while (baseTableCursor);

        // Query GSI1 for dependent records
        let gsi1Cursor: Record<string, unknown> | undefined;
        do {
          const gsi1Result = await dynamoClient.send(new QueryCommand({
            TableName: TABLE_NAME,
            IndexName: "HouseholdResourceIndex",
            KeyConditionExpression: "GSI1PK = :pk",
            ExpressionAttributeValues: { ":pk": pk },
            ProjectionExpression: "PK, SK",
            ...(gsi1Cursor ? { ExclusiveStartKey: gsi1Cursor } : {}),
          }));
          recordsToDelete.push(...((gsi1Result.Items || []).map(item => ({
            PK: item.PK as string,
            SK: item.SK as string,
          }))));
          gsi1Cursor = gsi1Result.LastEvaluatedKey;
        } while (gsi1Cursor);

        // Phase 3: Batch delete DynamoDB records
        let deletedCount = 0;
        for (let i = 0; i < recordsToDelete.length; i += BATCH_SIZE_DYNAMODB) {
          const batch = recordsToDelete.slice(i, i + BATCH_SIZE_DYNAMODB);
          const writeInput: BatchWriteCommandInput = {
            RequestItems: {
              [TABLE_NAME]: batch.map(item => ({
                DeleteRequest: { Key: { PK: item.PK, SK: item.SK } },
              })),
            },
          };
          const writeResult = await dynamoClient.send(new BatchWriteCommand(writeInput));
          deletedCount += batch.length - ((writeResult.UnprocessedItems?.[TABLE_NAME] || []).length);
        }

        // Update cleanup phase
        await dynamoClient.send(new UpdateCommand({
          TableName: TABLE_NAME,
          Key: { PK: pk, SK: HOUSEHOLD_META_SK },
          UpdateExpression: "SET DeletionCleanupPhase = :phase, updatedAt = :now",
          ExpressionAttributeValues: {
            ":phase": "DYNAMODB_CLEANED",
            ":now": now,
          },
        }));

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
          const listResult = await s3Client.send(new ListObjectsV2Command({
            Bucket: DOCUMENTS_BUCKET,
            Prefix: `documents/${householdId}/`,
            MaxKeys: 1000,
            ContinuationToken: s3Cursor,
          }));
          if (listResult.Contents) {
            objectsToDelete.push(...listResult.Contents.map(obj => ({ Key: obj.Key! })));
          }
          s3Cursor = listResult.NextContinuationToken;
        } while (s3Cursor);

        let deletedS3Count = 0;
        for (let i = 0; i < objectsToDelete.length; i += BATCH_SIZE_S3) {
          const batch = objectsToDelete.slice(i, i + BATCH_SIZE_S3);
          for (const obj of batch) {
            await s3Client.send(new DeleteObjectCommand({
              Bucket: DOCUMENTS_BUCKET,
              Key: obj.Key,
            }));
            deletedS3Count += 1;
          }
        }

        // Phase 5: Mark cleanup complete
        await dynamoClient.send(new UpdateCommand({
          TableName: TABLE_NAME,
          Key: { PK: pk, SK: HOUSEHOLD_META_SK },
          UpdateExpression: "SET #status = :deleted, DeletionCleanupPhase = :completed, deletedAt = :now, updatedAt = :now REMOVE DeletionExpiryMarker",
          ExpressionAttributeNames: {
            "#status": "status",
          },
          ExpressionAttributeValues: {
            ":deleted": "DELETED",
            ":completed": "COMPLETED",
            ":now": now,
          },
        }));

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

---

### FR9: Access Restriction During Deletion

**Implementation Location:** Service layer (existing `getHousehold()` method)

**Current Behavior (via existing code):**
```typescript
async getHousehold(principal: Principal, householdId: string): Promise<Household> {
  await this.authoriseHousehold(principal, householdId);
  const household = await this.repository.getHousehold(householdId);
  if (!household || household.status !== "ACTIVE") {
    throw notFound();
  }
  return household;
}
```

**Analysis:** The check `household.status !== "ACTIVE"` already rejects `DELETION_PENDING` and `DELETED` households. No code change required for `getHousehold()`.

**Other Methods to Verify:**
- `listHouseholds()`: Already filters by status (existing code filters `item.status === ACTIVE`)
- `renameHousehold()`: Calls `authoriseHousehold()`, which calls `getHousehold()`, which checks status ✓
- Invitation acceptance: Checks household status before allowing join ✓
- Document operations: Implicitly guarded by household fetch (which checks status) ✓

**Conclusion:** Existing service-layer status checks already prevent access to DELETION_PENDING and DELETED households. No additional code required.

---

## Data Flow Diagram

```
User Request
  ↓
HTTP DELETE /v1/households/{householdId}
  ↓
Route Layer (http.ts)
  ├─ Validate path: parseId(householdId)
  ├─ Parse body: parseName(householdName), parseConfirmation(confirmed)
  └─ Call service.deleteHousehold()
       ↓
Service Layer (householdService.ts)
  ├─ authoriseHousehold(principal, householdId, "OWNER")
  ├─ getHousehold(householdId) → verify status = ACTIVE
  ├─ Confirm name matches exactly (case-sensitive)
  └─ Call repository.markHouseholdDeletionPending()
       ↓
Repository Layer (dynamoRepository.ts)
  ├─ TransactWrite: Mark household DELETION_PENDING
  ├─ Set deletionRequestedAt, deletionExpiresAt, deletionRequestedBy
  ├─ Set DeletionExpiryMarker = "PENDING_DELETION"
  └─ Condition: household.status must be ACTIVE
       ↓
HTTP 202 Accepted
(Empty body)

---

[After 30 days, EventBridge triggers cleanup]

Scheduled Cleanup Lambda (api/src/cleanup.ts)
  ├─ Query sparse GSI: DeletionExpiryMarker = "PENDING_DELETION" AND deletionExpiresAt <= now
  ├─ For each expired household:
  │   ├─ Query base table (PK = HOUSEHOLD#<id>): collect all records
  │   ├─ Query GSI1: collect all dependent records
  │   ├─ Batch delete from DynamoDB (25 items per batch)
  │   ├─ Update cleanup phase to DYNAMODB_CLEANED
  │   ├─ Query S3: list all objects under documents/<householdId>/
  │   ├─ Batch delete from S3 (1000 objects per batch)
  │   ├─ Update cleanup phase to S3_CLEANED
  │   ├─ Mark household status = DELETED, set deletedAt
  │   └─ Remove DeletionExpiryMarker from sparse index
  └─ Log all operations

CloudWatch Logs: Cleanup execution recorded
```

---

## Error Handling

### HTTP Layer

| Scenario | Status | Code | Message | Field Errors |
|----------|--------|------|---------|--------------|
| Missing `householdName` | 400 | VALIDATION_FAILED | Check the highlighted fields. | householdName: Enter a name. |
| Empty `householdName` | 400 | VALIDATION_FAILED | Check the highlighted fields. | householdName: Name must be between 1 and 80 characters... |
| `confirmed` is `"true"` (string) | 400 | VALIDATION_FAILED | Check the highlighted fields. | confirmed: You must acknowledge this action to continue. |
| `confirmed` is `false` or missing | 400 | VALIDATION_FAILED | Check the highlighted fields. | confirmed: You must acknowledge this action to continue. |
| Non-Owner attempts deletion | 403 | FORBIDDEN | You do not have permission to perform this action. | (none) |
| Household not found | 404 | NOT_FOUND | The requested resource is unavailable. | (none) |
| Household already DELETION_PENDING | 404 | NOT_FOUND | The requested resource is unavailable. | (none) |
| Name does not match exactly | 400 | VALIDATION_FAILED | Household name does not match | householdName: (details) |
| Household state changed (race) | 409 | CONFLICT | The request conflicts with the current state. | (none) |

### Service Layer

- Authorization failures: re-throw from `authoriseHousehold()` unchanged
- Household state errors: throw HTTP 404 (treats DELETION_PENDING as "not found")
- Name mismatch: throw HTTP 400 with field error
- Transactional failure: throw HTTP 409

### Repository Layer

- Conditional check failure (not ACTIVE): caught by `transact()`, converted to HTTP 409
- DynamoDB service errors: bubble up (HTTP 500)

### Cleanup Lambda

- Query timeout: log and exit (will retry on next hourly run)
- Batch write failure: log error, skip to next household (DeletionCleanupPhase prevents duplicate work)
- S3 deletion failure: log error, stay in DYNAMODB_CLEANED state (retry on next run)
- Missing document record: log warning, continue

---

## Testing Strategy

### Unit Tests (api/test/validation.test.ts, api/test/householdService.test.ts)

1. **parseConfirmation()**
   - `parseConfirmation(true)` → returns `true`
   - `parseConfirmation("true")` → throws HTTP 400 with field error
   - `parseConfirmation(1)` → throws HTTP 400
   - `parseConfirmation(false)` → throws HTTP 400
   - `parseConfirmation(null)` → throws HTTP 400
   - `parseConfirmation(undefined)` → throws HTTP 400

2. **deleteHousehold() Authorization**
   - Non-Owner deletion attempt → throws HTTP 403
   - Owner deletion succeeds → returns void, calls repository
   - Household not found → throws HTTP 404
   - Household already DELETION_PENDING → throws HTTP 404

3. **deleteHousehold() Name Confirmation**
   - Exact match (case-sensitive) → succeeds
   - Different case → throws HTTP 400
   - Partial match → throws HTTP 400
   - Empty name → throws HTTP 400

4. **markHouseholdDeletionPending()**
   - Valid transition from ACTIVE → succeeds, sets fields
   - Invalid transition (not ACTIVE) → throws HTTP 409
   - Idempotent: second call → throws HTTP 409 (safe retry)

### Integration Tests (api/test/http.integration.test.ts, api/test/cleanup.integration.test.ts)

5. **End-to-End Deletion Flow**
   - Owner calls DELETE with correct name and confirmed=true → HTTP 202
   - Household immediately shows DELETION_PENDING in database
   - Household.deletionRequestedAt, deletionExpiresAt, deletionRequestedBy set correctly
   - GET /v1/households/{id} returns HTTP 404 (not found)
   - GET /v1/me/households excludes DELETION_PENDING household

6. **State Conflict Handling**
   - DELETE on already-DELETION_PENDING → HTTP 404 or 409
   - DELETE on already-DELETED → HTTP 404 or 409
   - Concurrent DELETE attempts → one succeeds (202), other gets 409

7. **Authorization & Confirmation**
   - Non-Owner DELETE → HTTP 403
   - DELETE with wrong name → HTTP 400
   - DELETE with confirmed=false → HTTP 400
   - DELETE with confirmed="true" (string) → HTTP 400

8. **Cleanup Query Efficiency**
   - Sparse GSI returns only DELETION_PENDING households with expired times
   - Query does not perform table scan (verify via mock or query metadata)

9. **Cleanup Execution (Simulated)**
   - Cleanup marks household DELETED after DynamoDB cleanup
   - All associated records are removed (verify item count)
   - All S3 objects are removed (verify bucket state)
   - Cleanup is idempotent: re-running produces same result
   - Cleanup handles partial failures: retries on next run

10. **Household Isolation**
   - Deleting Household A does not affect Household B
   - Household B's memberships, trips, documents remain intact
   - S3 objects from Household B are untouched

11. **Test Data Preservation**
   - Test and Cousins households are never modified
   - Test household contains expected data before and after all test runs
   - Disposable test households are created and cleaned per test

---

## Infrastructure Changes Summary

### DynamoDB Table (infrastructure/data.yaml)

**New Attributes:**
- `DeletionExpiryMarker` (String, sparse index key)
- `deletionExpiresAt` (String, sparse index sort key)

**New GSI:**
- `DeletionPendingHouseholdsIndex`: Query households with `DeletionExpiryMarker = "PENDING_DELETION"` and `deletionExpiresAt <= now`
- Projection: KEYS_ONLY (minimal storage)
- Sparse: contains only households with `DeletionExpiryMarker` attribute

### Lambda & EventBridge (infrastructure/api.yaml)

**New Lambda Function:**
- `FamilyTripHouseholdCleanup`: Cleanup function
- Handler: `dist/cleanup.handler`
- Timeout: 900 seconds (15 minutes)
- Memory: 512 MB

**New EventBridge Rule:**
- `FamilyTripHouseholdCleanupSchedule`: Hourly trigger
- Schedule: `rate(1 hour)`
- Target: Cleanup Lambda

**New IAM Role:**
- `FamilyTripHouseholdCleanupRole`: Execution role for cleanup Lambda
- Permissions: DynamoDB query/batch operations, S3 object operations, CloudWatch logging
- Explicit resource ARNs (no wildcards)

**New DLQ:**
- `FamilyTripHouseholdCleanupDLQ`: Captures failed cleanup invocations for debugging

---

## Code Organization

### Files to Modify

| File | Changes | Lines |
|------|---------|-------|
| `api/src/types.ts` | Add DELETED to HouseholdStatus; add deletion fields to Household | ~15 |
| `api/src/validation.ts` | Add parseConfirmation() function | ~10 |
| `api/src/http.ts` | Add DELETE /v1/households/{id} route handler | ~12 |
| `api/src/householdService.ts` | Add deleteHousehold() method | ~30 |
| `api/src/repository.ts` | Add markHouseholdDeletionPending() interface method | ~8 |
| `api/src/dynamoRepository.ts` | Implement markHouseholdDeletionPending() | ~50 |
| `infrastructure/data.yaml` | Add sparse GSI for deletion query | ~15 |
| `infrastructure/api.yaml` | Add cleanup Lambda, EventBridge rule, IAM role, DLQ | ~150 |

### Files to Create

| File | Purpose | Lines |
|------|---------|-------|
| `api/src/cleanup.ts` | Scheduled cleanup Lambda handler | ~250 |
| `api/test/household-deletion.test.ts` | Integration tests for deletion flow | ~200 |

---

## Assumptions & Dependencies

1. **Active Profile Guard:** `requireActiveProfile()` is called by `authoriseHousehold()`, so profile state is implicitly checked
2. **Existing Service Patterns:** `authoriseHousehold()`, `getHousehold()`, status checks already in place
3. **Existing Repository Patterns:** `transact()` helper, `query()` helper, error mapping already in place
4. **DynamoDB Consistency:** Strong consistency for immediate reads after transactional write (testable via mock)
5. **Lambda Timeout:** 15 minutes sufficient for typical household cleanup (< 1000 records)
6. **EventBridge Reliability:** Automatic retry with exponential backoff; manual recovery via console if needed
7. **No Frontend Changes:** Recovery endpoint (future phase) will have separate UI implementation

---

## Known Limitations & Future Work

- **Recovery Endpoint:** `POST /v1/households/{householdId}/recovery` (future phase) will implement recovery within 30-day window
- **Partial Failure Handling:** Cleanup Lambda logs errors but does not raise exception if individual S3 deletion fails; next run retries
- **DynamoDB Pagination:** Cleanup queries with Limit=100 per batch; large households may require multiple runs
- **S3 Prefix Matching:** Cleanup uses exact path `documents/{householdId}/` to avoid cross-household accidents; assumes consistent key structure
- **TTL vs. Scheduled:** Not using DynamoDB TTL for critical deletion (eventual consistency risky); using explicit scheduled cleanup
- **Audit Trail:** Deletion audit recorded in household metadata (deletionRequestedBy, deletionRequestedAt); no separate audit table

---

## Verification Checklist

Before implementation:

- [ ] Requirements document confirms all acceptance criteria
- [ ] Type definitions and validation patterns reviewed for correctness
- [ ] Service-layer authorization logic follows existing pattern (authoriseHousehold with role check)
- [ ] Repository transactional pattern matches existing code (transact helper, error mapping)
- [ ] DynamoDB sparse GSI design confirmed (ProjectionType KEYS_ONLY, sparse index markers)
- [ ] Cleanup Lambda memory/timeout settings confirmed (512 MB, 900s)
- [ ] IAM permissions scoped with explicit resource ARNs (no wildcards except logs)
- [ ] Test framework (Vitest) confirmed in package.json
- [ ] Build output directory confirmed (dist/)

After implementation:

- [ ] TypeScript compilation succeeds (`tsc --noEmit`)
- [ ] Build succeeds (`npm run build`)
- [ ] All new tests pass (`npm test`)
- [ ] Existing tests still pass (no regressions)
- [ ] Linting passes (`npm run lint`)
- [ ] Coverage for new code ≥ 80%
- [ ] No secrets or personal data in logs
- [ ] Cleanup Lambda handler can be invoked locally (test via AWS SAM or mock)

---

**Next Phase:** Independent review of this design. No implementation begins until design is approved. No deployment without separate explicit approval.

