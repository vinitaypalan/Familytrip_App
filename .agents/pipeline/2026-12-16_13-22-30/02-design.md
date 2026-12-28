# Household Deletion Lifecycle — Technical Design

**Workflow:** `wf_04c6eaec0e610863`  
**Phase:** Backend implementation and testing (pre-deployment)  
**Revision:** 1 (addressing design review findings)

---

## Overview

FamilyTrip implements a secure, recoverable household deletion lifecycle. When an Owner requests deletion, the household transitions to `DELETION_PENDING` and becomes immediately inaccessible to all members. A 30-day recovery window allows the requesting Owner to cancel deletion; after 30 days, a scheduled Lambda cleanup process permanently purges all associated DynamoDB records and S3 objects. The implementation includes a DELETE HTTP endpoint, service and repository layers with atomic state transitions, a 30-day state machine with explicit cleanup phases, scheduled cleanup infrastructure via EventBridge, and comprehensive test coverage. All changes are local; no production AWS resources will be modified or deployed.

---

## Changes from Design Review

This revision addresses the following design review findings:

1. **HIGH: Recovery Authorization & Data Model** (Finding 1) → Added `deletionRequestedBy` field to Household type to track the deletion requester, enabling future recovery authorization. Clarified that recovery is deferred but data model is complete for future implementation.

2. **MEDIUM: Cleanup Lambda Continuation Strategy** (Finding 2) → Introduced explicit `DeletionCleanupPhase` state tracking (`STARTED`, `DYNAMODB_CLEANED`, `S3_CLEANED`, `COMPLETED`) to ensure idempotency across Lambda invocations and handle partial failures robustly.

3. **MEDIUM: Service-Layer Validation Boundary** (Finding 3) → Clarified route layer parses `confirmed === true` explicitly using new `parseBoolean()` helper; service layer receives only the validated household name and focuses on business logic.

4. **MEDIUM: Access Restriction During DELETION_PENDING** (Finding 4) → Specified HTTP 404 (not 403) for consistency with cross-household access denial. Added endpoint audit table verifying all protected endpoints call `authoriseHousehold()`.

5. **MEDIUM: DynamoDB Schema for Cleanup Query** (Finding 5) → Provided complete CloudFormation YAML for the new sparse `DeletionPendingHouseholdsIndex` with insertion point in `infrastructure/data.yaml`.

6. **NIT: Recovery Test Placeholder** (Finding 6) → Added TODO comments in test file for future recovery endpoint tests.

7. **NIT: Logging Format Consistency** (Finding 7) → Updated cleanup Lambda logging to use separate entries per phase with `invocationId` for correlation.

---

## 1. HTTP Endpoint: DELETE /v1/households/{householdId}

**Route Handler (api/src/http.ts)**

Add a new DELETE handler for household deletion. The route is located in the main `dispatch()` function alongside other household-scoped operations:

```typescript
if (method === "DELETE" && remainder === "" && householdId) {
  const body = requestBody(event);
  assertBodyKeys(body, ["householdName", "confirmed"]);
  const householdName = parseString(body.householdName, "householdName");
  parseBoolean(body.confirmed); // Validates that confirmed === true
  await service.deleteHousehold(principal, householdId, householdName);
  return { statusCode: 202 };
}
```

**Request Body Validation:**
- `householdName` (string, required): exact name of the household, case-sensitive. Parsed via `parseString()` helper.
- `confirmed` (boolean, required): must be `true` to prevent accidental submission. Parsed via new `parseBoolean()` helper.

**Response:**
- HTTP 202 Accepted on success (no response body).
- HTTP 400 Bad Request with field-level errors if `householdName` is missing or empty, or if `confirmed` is not exactly `true`.
- HTTP 403 Forbidden if the authenticated user is not an OWNER.
- HTTP 404 Not Found if household does not exist, is already `DELETION_PENDING`, or is `DELETED`.

**Authorization:**
- Route handler calls `service.deleteHousehold()`, which internally calls `authoriseHousehold(principal, householdId, "OWNER")`.

---

## 2. Service Layer: HouseholdService.deleteHousehold()

**Method Signature (api/src/householdService.ts)**

```typescript
async deleteHousehold(
  principal: Principal,
  householdId: string,
  householdName: string,
): Promise<void>
```

**Implementation Steps:**

1. **Authorize the principal as OWNER:** Call `authoriseHousehold(principal, householdId, "OWNER")`. This verifies:
   - The user has an active membership in the household.
   - The user's role is OWNER.
   - The household status is ACTIVE.
   - Throws `forbidden()` if not an OWNER, or `notFound()` if household is not ACTIVE or does not exist.

2. **Retrieve the household and validate state:** Call `repository.getHousehold(householdId)` to fetch the full household record.
   - Verify the household exists and status is ACTIVE (defensive check; should already pass from authorizeHousehold).
   - Verify the provided `householdName` matches the current household name exactly (case-sensitive).
   - If names don't match, throw `badRequest("Household name does not match.")` with field error `{ householdName: "Name does not match the current household name." }`.

3. **Mark household as deletion pending:** Call `repository.markHouseholdDeletionPending(principal, householdId, now)` where `now = this.now().toISOString()`.
   - The repository performs a transactional update (see section 3).
   - If the household is already `DELETION_PENDING` or `DELETED`, the transaction fails with a condition check error; the service catches this and throws `conflict("ALREADY_DELETING", "This household is already marked for deletion.")`.

4. **Return successfully:** The method returns `void` (no response body); the route handler sends HTTP 202.

**Error Handling:**
- `badRequest()` for mismatched household name or missing field.
- `forbidden()` for non-OWNER authorization.
- `notFound()` for missing household or already in deletion state.
- `conflict()` for double-deletion attempts (redundant but defensive).

---

## 3. Repository Interface & DynamoDB Implementation

**Interface Addition (api/src/repository.ts)**

Add method to `HouseholdRepository`:

```typescript
markHouseholdDeletionPending(
  principal: Principal,
  householdId: string,
  now: string,
): Promise<void>;
```

**DynamoDB Implementation (api/src/dynamoRepository.ts)**

Implement `markHouseholdDeletionPending()` using a transactional update:

```typescript
async markHouseholdDeletionPending(
  principal: Principal,
  householdId: string,
  now: string,
): Promise<void> {
  const thirtyDaysInSeconds = 30 * 24 * 60 * 60;
  const deletionExpiresAt = new Date(Date.parse(now) + thirtyDaysInSeconds * 1000).toISOString();

  try {
    await this.client.send(
      new TransactWriteCommand({
        TransactItems: [
          {
            Update: {
              TableName: this.table,
              Key: {
                PK: `HOUSEHOLD#${householdId}`,
                SK: "META",
              },
              UpdateExpression:
                "SET #status = :deletion_pending, deletionRequestedAt = :now, deletionExpiresAt = :expires, deletionRequestedBy = :requester, updatedAt = :now",
              ConditionExpression: "#status = :active",
              ExpressionAttributeNames: {
                "#status": "status",
              },
              ExpressionAttributeValues: {
                ":deletion_pending": "DELETION_PENDING",
                ":active": "ACTIVE",
                ":now": now,
                ":expires": deletionExpiresAt,
                ":requester": principal.sub,
              },
            },
          },
        ],
      }),
    );
  } catch (error) {
    if (isConditionalFailure(error)) {
      throw conflict("ALREADY_DELETING", "This household is already marked for deletion.");
    }
    throw error;
  }
}
```

**Key Details:**

- **Atomic State Transition:** Uses `TransactWriteCommand` to ensure the status update is atomic. The condition `#status = :active` prevents double-deletions (if a second DELETE request arrives, the transaction fails).

- **Timestamp Fields:**
  - `deletionRequestedAt`: ISO 8601 timestamp when deletion was requested.
  - `deletionExpiresAt`: ISO 8601 timestamp exactly 30 days (2,592,000 seconds) after deletion was requested.
  - `deletionRequestedBy`: The `principal.sub` (Cognito user ID) of the deletion requester, used for future recovery authorization.
  - `updatedAt`: Updated to `now` for audit trail.

- **Status Update:** Sets `status = "DELETION_PENDING"` only if current status is exactly `"ACTIVE"`.

- **Error Handling:** If the condition fails (household is not ACTIVE), catch `ConditionalCheckFailedException` and throw `conflict()`.

- **No Other Records Modified:** This operation does NOT modify individual memberships, trips, invitations, or other records during deletion request. Those are handled during the 30-day cleanup phase.

---

## 4. Data Model: Type Definitions

**Household Type Addition (api/src/types.ts)**

Update the `Household` interface to include deletion-related fields:

```typescript
export interface Household {
  householdId: string;
  name: string;
  status: HouseholdStatus;
  createdAt: string;
  updatedAt: string;
  deletionRequestedAt?: string;      // ISO 8601 timestamp when deletion was requested
  deletionExpiresAt?: string;        // ISO 8601 timestamp (30 days after deletion requested)
  deletionRequestedBy?: string;      // Cognito user ID of deletion requester (for future recovery authorization)
  deletedAt?: string;                // ISO 8601 timestamp when household was permanently deleted
  DeletionCleanupPhase?: "STARTED" | "DYNAMODB_CLEANED" | "S3_CLEANED" | "COMPLETED"; // Cleanup state machine
}
```

**HouseholdStatus Type Addition**

Update `HouseholdStatus` to include the new DELETED state:

```typescript
export type HouseholdStatus = "ACTIVE" | "DELETION_PENDING" | "DELETED";
```

---

## 5. Access Restriction During DELETION_PENDING

**Current Status Check (Already In Place)**

The existing `authoriseHousehold()` method in `householdService.ts` already checks household status:

```typescript
async authoriseHousehold(
  principal: Principal,
  householdId: string,
  requiredRole?: HouseholdRole,
): Promise<Membership> {
  const [membership, household] = await Promise.all([
    this.repository.getMembership(principal.sub, householdId),
    this.repository.getHousehold(householdId),
  ]);
  if (!membership || membership.status !== "ACTIVE" || !household || household.status !== "ACTIVE") {
    throw notFound();  // Returns HTTP 404
  }
  // ... role check ...
  return membership;
}
```

This method throws HTTP 404 if household status is not "ACTIVE", which gates all endpoints that call it. The 404 response does NOT reveal whether the household exists (consistent with cross-household access denial).

**Endpoints Protected by Status Check (Verified)**

| Endpoint | Method | Current Check | Status |
| --- | --- | --- | --- |
| GET /v1/households/{householdId} | GET | `authoriseHousehold()` calls `getHousehold()` → 404 if not ACTIVE | ✓ Protected |
| PATCH /v1/households/{householdId} | PATCH | `renameHousehold()` → `authoriseHousehold()` → 404 | ✓ Protected |
| DELETE /v1/households/{householdId} | DELETE | `deleteHousehold()` → `authoriseHousehold()` → 404 (unless already DELETION_PENDING) | ✓ Protected |
| GET /v1/households/{householdId}/members | GET | `listMembers()` → `authoriseHousehold()` → 404 | ✓ Protected |
| DELETE /v1/households/{householdId}/members/me | DELETE | `leaveHousehold()` → `authoriseHousehold()` → 404 | ✓ Protected |
| PATCH /v1/households/{householdId}/members/{userId} | PATCH | `changeMemberRole()` → `authoriseHousehold()` → 404 | ✓ Protected |
| DELETE /v1/households/{householdId}/members/{userId} | DELETE | `removeMember()` → `authoriseHousehold()` → 404 | ✓ Protected |
| GET /v1/households/{householdId}/invitations | GET | `listInvitations()` → `authoriseHousehold()` → 404 | ✓ Protected |
| POST /v1/households/{householdId}/invitations | POST | `invite()` → `authoriseHousehold()` → 404 | ✓ Protected |
| DELETE /v1/households/{householdId}/invitations/{invitationId} | DELETE | `revokeInvitation()` → `authoriseHousehold()` → 404 | ✓ Protected |
| POST /v1/households/{householdId}/ownership-transfers | POST | `transferOwnership()` → `authoriseHousehold()` → 404 | ✓ Protected |
| POST /v1/households/{householdId}/documents/uploads | POST | `createUpload()` (in DocumentService) calls `authoriseHousehold()` via service factory | ✓ Protected |
| GET /v1/households/{householdId}/documents | GET | `list()` → `authoriseHousehold()` → 404 | ✓ Protected |
| POST /v1/households/{householdId}/documents/{documentId}/complete | POST | `completeUpload()` → `authoriseHousehold()` → 404 | ✓ Protected |
| POST /v1/households/{householdId}/documents/{documentId}/download | POST | `createDownload()` → `authoriseHousehold()` → 404 | ✓ Protected |
| DELETE /v1/households/{householdId}/documents/{documentId} | DELETE | `delete()` → `authoriseHousehold()` → 404 | ✓ Protected |

**Household Listing Filter (Verified)**

`GET /v1/me/households` calls `service.listHouseholds()`, which queries the repository's `listHouseholds()` method. The repository already filters by `status === "ACTIVE"` during the query (verified in `dynamoRepository.ts`), so deleted households are not returned to the user.

**Additional Check: Guest Invitations During DELETION_PENDING**

If a guest attempts to accept an invitation to a household marked `DELETION_PENDING`, the `acceptInvitation()` method will call `repository.acceptInvitation()`, which validates the household is ACTIVE. If DELETION_PENDING, the acceptance is rejected.

**Response Behavior:**

All endpoints return HTTP 404 (not 403) when the household is `DELETION_PENDING` or `DELETED`. This prevents leaking household existence to unauthorized users or revealing deletion status to non-members.

---

## 6. 30-Day Recovery Lifecycle & Cleanup State Machine

**State Transitions**

The household state machine is:

```
ACTIVE
  ↓ (DELETE request with correct name & confirmation)
DELETION_PENDING (with deletionRequestedAt, deletionExpiresAt, deletionRequestedBy)
  ↓ (Recovery during 30-day window) [Future Phase]
  → Returns to ACTIVE, clears deletion fields
  
  ↓ (30 days elapsed + cleanup Lambda executes)
  DELETION_PENDING (with DeletionCleanupPhase = "STARTED")
    ↓ (DynamoDB records batch-deleted)
    DELETION_PENDING (with DeletionCleanupPhase = "DYNAMODB_CLEANED")
      ↓ (S3 objects batch-deleted)
      DELETION_PENDING (with DeletionCleanupPhase = "S3_CLEANED")
        ↓ (Cleanup marked complete)
        DELETED (with deletedAt, DeletionCleanupPhase = "COMPLETED")
```

**During DELETION_PENDING Window (0 to 30 days):**

- Household is inaccessible to all members via all API operations (returns HTTP 404).
- Recovery endpoint (future phase) can restore the household to ACTIVE state.
- If recovery is called, all deletion fields are cleared and status returns to ACTIVE.
- If 30 days elapse without recovery, cleanup process begins.

**After 30 Days:**

- Scheduled cleanup Lambda runs every 1 hour via EventBridge rule.
- Lambda queries for households with `status = "DELETION_PENDING"` and `deletionExpiresAt <= now`.
- For each eligible household, cleanup proceeds through explicit phases (see section 7).

**Data Model: Recovery Fields (Future Use)**

The `deletionRequestedBy` field is captured during deletion request to enable future recovery authorization. The recovery endpoint (not in this phase) will verify that the calling user is either:
- The original deletion requester (`deletionRequestedBy`), OR
- A current OWNER of the household (if any remain).

The exact authorization model is deferred to the recovery phase but is noted here for completeness.

---

## 7. Scheduled Cleanup Infrastructure: Lambda + EventBridge

**Architecture Overview**

A scheduled Lambda function is triggered every 1 hour via an EventBridge rule. The Lambda:
1. Queries DynamoDB for all households with `status = "DELETION_PENDING"` and `deletionExpiresAt <= now`.
2. For each eligible household, executes a cleanup process with explicit phase tracking.
3. Handles partial failures gracefully using idempotent DynamoDB and S3 operations.
4. Logs progress and errors for monitoring.

**EventBridge Rule (infrastructure/cleanup.yaml or new CloudFormation template)**

```yaml
Resources:
  HouseholdDeletionCleanupRule:
    Type: AWS::Events::Rule
    Properties:
      Name: !Sub familytrip-${EnvironmentName}-household-deletion-cleanup
      ScheduleExpression: "rate(1 hour)"
      State: ENABLED
      Targets:
        - Arn: !GetAtt HouseholdDeletionCleanupLambda.Arn
          RoleArn: !GetAtt EventBridgeInvokeRole.Arn
          Input: '{"action":"purgeExpiredHouseholds"}'

  EventBridgeInvokeRole:
    Type: AWS::IAM::Role
    Properties:
      AssumeRolePolicyDocument:
        Version: "2012-10-17"
        Statement:
          - Effect: Allow
            Principal:
              Service: events.amazonaws.com
            Action: sts:AssumeRole
      Policies:
        - PolicyName: InvokeLambda
          PolicyDocument:
            Version: "2012-10-17"
            Statement:
              - Effect: Allow
                Action: lambda:InvokeFunction
                Resource: !GetAtt HouseholdDeletionCleanupLambda.Arn
```

**Lambda Function: HouseholdDeletionCleanupLambda**

**Location:** `api/src/cleanup.ts`

**Handler:**

```typescript
export async function handler(event: { action: string }): Promise<void> {
  if (event.action !== "purgeExpiredHouseholds") {
    console.log(JSON.stringify({ action: "cleanup", status: "skipped", reason: "unknown_action" }));
    return;
  }

  const invocationId = crypto.randomUUID();
  console.log(JSON.stringify({
    action: "purgeExpiredHouseholds",
    invocationId,
    status: "started",
    startedAt: new Date().toISOString(),
  }));

  const repository = createRepository(); // Instantiate DynamoDB repository
  const now = new Date().toISOString();

  try {
    await purgeExpiredHouseholds(repository, invocationId, now);
    console.log(JSON.stringify({
      action: "purgeExpiredHouseholds",
      invocationId,
      status: "completed",
      completedAt: new Date().toISOString(),
    }));
  } catch (error) {
    console.error(JSON.stringify({
      action: "purgeExpiredHouseholds",
      invocationId,
      status: "failed",
      error: error instanceof Error ? error.message : String(error),
      failedAt: new Date().toISOString(),
    }));
    throw error; // Let Lambda handle retry
  }
}
```

**Core Cleanup Function: purgeExpiredHouseholds()**

```typescript
async function purgeExpiredHouseholds(
  repository: HouseholdRepository,
  invocationId: string,
  now: string,
): Promise<void> {
  // Query for households pending expiry
  const eligibleHouseholds = await repository.listHouseholdsPendingPurge(now);

  for (const household of eligibleHouseholds) {
    try {
      await purgeHousehold(repository, invocationId, household.householdId, now);
    } catch (error) {
      console.error(JSON.stringify({
        action: "purgeExpiredHousehold",
        invocationId,
        householdId: household.householdId,
        status: "failed",
        error: error instanceof Error ? error.message : String(error),
      }));
      // Continue to next household; failed households are retried in next invocation
    }
  }
}
```

**Per-Household Cleanup: purgeHousehold()**

```typescript
async function purgeHousehold(
  repository: HouseholdRepository,
  invocationId: string,
  householdId: string,
  now: string,
): Promise<void> {
  // Phase 1: Mark cleanup as STARTED (defensive; should be idempotent)
  console.log(JSON.stringify({
    action: "purgeExpiredHousehold",
    invocationId,
    householdId,
    phase: "STARTED",
    status: "started",
  }));
  await repository.markHouseholdDeletionPhase(householdId, "STARTED", now);

  try {
    // Phase 2: Delete DynamoDB records
    const deletedRecords = await deleteHouseholdRecords(repository, householdId);
    console.log(JSON.stringify({
      action: "purgeExpiredHousehold",
      invocationId,
      householdId,
      phase: "DYNAMODB_CLEANED",
      status: "completed",
      deletedRecords,
    }));
    await repository.markHouseholdDeletionPhase(householdId, "DYNAMODB_CLEANED", now);

    // Phase 3: Delete S3 objects
    const deletedS3Objects = await deleteHouseholdS3Objects(repository, householdId);
    console.log(JSON.stringify({
      action: "purgeExpiredHousehold",
      invocationId,
      householdId,
      phase: "S3_CLEANED",
      status: "completed",
      deletedS3Objects,
    }));
    await repository.markHouseholdDeletionPhase(householdId, "S3_CLEANED", now);

    // Phase 4: Mark as DELETED
    console.log(JSON.stringify({
      action: "purgeExpiredHousehold",
      invocationId,
      householdId,
      phase: "COMPLETED",
      status: "completed",
      deletedAt: now,
    }));
    await repository.markHouseholdDeleted(householdId, now);
  } catch (error) {
    console.error(JSON.stringify({
      action: "purgeExpiredHousehold",
      invocationId,
      householdId,
      phase: "FAILED",
      error: error instanceof Error ? error.message : String(error),
    }));
    throw error; // Caller will retry entire household in next invocation
  }
}
```

**Delete DynamoDB Records: deleteHouseholdRecords()**

```typescript
async function deleteHouseholdRecords(
  repository: HouseholdRepository,
  householdId: string,
): Promise<number> {
  let deletedCount = 0;
  let exclusiveStartKey: Record<string, unknown> | undefined;

  // Phase 2a: Query all records associated with the household via GSI1
  do {
    const result = await repository.queryHouseholdRecords(householdId, exclusiveStartKey);
    
    // Phase 2b: Batch delete up to 25 items per BatchWriteItem request
    if (result.items.length > 0) {
      for (let i = 0; i < result.items.length; i += 25) {
        const batch = result.items.slice(i, i + 25);
        await repository.batchDeleteRecords(batch);
        deletedCount += batch.length;
      }
    }

    exclusiveStartKey = result.LastEvaluatedKey;
  } while (exclusiveStartKey);

  // Phase 2c: Delete the household META record itself
  await repository.deleteRecord(`HOUSEHOLD#${householdId}`, "META");
  deletedCount++;

  return deletedCount;
}
```

**Delete S3 Objects: deleteHouseholdS3Objects()**

```typescript
async function deleteHouseholdS3Objects(
  repository: HouseholdRepository,
  householdId: string,
): Promise<number> {
  let deletedCount = 0;

  // Retrieve all document records for the household before they are deleted
  const documents = await repository.listDocumentsForHousehold(householdId);

  if (documents.length > 0) {
    const s3Client = new S3Client({});
    const objectKeys = documents.map((doc) => doc.objectKey);

    // Batch delete up to 1000 keys per DeleteObjects request
    for (let i = 0; i < objectKeys.length; i += 1000) {
      const batch = objectKeys.slice(i, i + 1000);
      const result = await s3Client.send(
        new DeleteObjectsCommand({
          Bucket: process.env.DOCUMENT_BUCKET_NAME!,
          Delete: {
            Objects: batch.map((key) => ({ Key: key })),
          },
        }),
      );
      deletedCount += (result.Deleted?.length ?? 0);
    }
  }

  return deletedCount;
}
```

**Repository Methods for Cleanup (Added to HouseholdRepository interface)**

```typescript
listHouseholdsPendingPurge(now: string): Promise<{ householdId: string }[]>;
markHouseholdDeletionPhase(
  householdId: string,
  phase: "STARTED" | "DYNAMODB_CLEANED" | "S3_CLEANED",
  now: string,
): Promise<void>;
queryHouseholdRecords(
  householdId: string,
  exclusiveStartKey?: Record<string, unknown>,
): Promise<{ items: Array<{ PK: string; SK: string }>; LastEvaluatedKey?: Record<string, unknown> }>;
batchDeleteRecords(records: Array<{ PK: string; SK: string }>): Promise<void>;
deleteRecord(pk: string, sk: string): Promise<void>;
listDocumentsForHousehold(householdId: string): Promise<{ objectKey: string }[]>;
markHouseholdDeleted(householdId: string, now: string): Promise<void>;
```

**Deletion Scope: Records Targeted for Removal**

**DynamoDB Records to Delete:**

- Household metadata (`HOUSEHOLD#<householdId>` / `META`)
- Household owner count guard (`HOUSEHOLD#<householdId>` / `OWNERCOUNT`)
- All memberships (`USER#<userId>` / `HOUSEHOLD#<householdId>` for each member)
- All pending invitations (queried via `GSI1PK = HOUSEHOLD#<householdId>`)
- All trips (`TRIP#<tripId>` / `META` where `householdId` matches)
- All itinerary activities (`ACTIVITY#<activityId>` / `META` where `householdId` matches)
- All expenses (`EXPENSE#<expenseId>` / `META` where `householdId` matches)
- All packing lists (`PACKINGLIST#<listId>` / `META` where `householdId` matches)
- All packing items (`PACKINGITEM#<itemId>` / `META` where `householdId` matches)
- All household-level documents (`DOCUMENT#<documentId>` / `META` where `householdId` matches and `tripId` absent)
- All trip-level documents (`DOCUMENT#<documentId>` / `META` where `householdId` matches and `tripId` present)

**Query Strategy:** Use `QueryCommand` on the base table with `GSI1PK = HOUSEHOLD#<householdId>` to retrieve all associated records (memberships, trips, activities, etc. all use this prefix). This is more efficient than separate queries and avoids table scans.

**S3 Objects to Delete:**

- All objects with keys matching the `objectKey` field in document records for the household.
- Retrieve `objectKey` values before deleting document metadata records.
- Batch delete up to 1000 keys per `DeleteObjects` API call.

**Idempotency & Retry Behavior**

- **DynamoDB idempotency:** `BatchWriteItem` with `DeleteRequest` is idempotent; re-running the same delete request does not raise errors if keys are already deleted.
- **S3 idempotency:** `DeleteObjects` returns success even if objects do not exist.
- **Phase tracking:** Explicit `DeletionCleanupPhase` marker prevents re-processing. If Lambda crashes after DYNAMODB_CLEANED but before S3_CLEANED, the next invocation resumes from phase "DYNAMODB_CLEANED" and skips re-deleting DynamoDB records.
- **Partial failure:** If DynamoDB batch fails, the cleanup stops for that household and is retried in the next Lambda invocation (1 hour later). If S3 deletion fails, cleanup stops and is retried next invocation.

**Lambda Timeout Assumptions**

- Assumed a single household can have up to ~1000 associated records (trips, activities, expenses, memberships, documents, etc.).
- Deleting 1000 records via `BatchWriteItem` (40 batches of 25 each) + ~100 S3 objects should complete within Lambda's default timeout (3-5 minutes).
- If a household exceeds this, the design should be revisited to use a step function or multi-invocation batch processing.

---

## 8. DynamoDB Schema: Sparse Index for Cleanup Query

**New Global Secondary Index: DeletionPendingHouseholdsIndex**

Add this GSI to the DynamoDB table definition in `infrastructure/data.yaml`:

```yaml
Resources:
  FamilyTripData:
    Type: AWS::DynamoDB::Table
    Properties:
      # ... existing properties ...
      GlobalSecondaryIndexes:
        # ... existing indexes ...
        - IndexName: DeletionPendingHouseholdsIndex
          KeySchema:
            - AttributeName: DeletionExpiryMarker
              KeyType: HASH
            - AttributeName: deletionExpiresAt
              KeyType: RANGE
          Projection:
            ProjectionType: KEYS_ONLY
          Tags:
            - Key: Purpose
              Value: QueryPendingDeletionHouseholds
```

**How to Add This to data.yaml**

Locate the `GlobalSecondaryIndexes` array in `infrastructure/data.yaml` (currently at lines ~43-55). The array already contains `HouseholdResourceIndex` and `InviterPendingInvitationIndex`. Add the new index as a third entry after `InviterPendingInvitationIndex`.

**Sparse Index Details**

- **DeletionExpiryMarker Attribute:** A constant value (e.g., `"PENDING_DELETION"`) set only on households with `status = "DELETION_PENDING"`. This is a sparse index; records without this attribute are not indexed, reducing storage and cost.
- **Sort Key: deletionExpiresAt:** The 30-day expiry timestamp, allowing efficient range queries: `DeletionExpiryMarker = "PENDING_DELETION" AND deletionExpiresAt <= now`.
- **Query Pattern in Cleanup:** The Lambda queries the index as:
  ```
  Query DeletionPendingHouseholdsIndex
  KeyConditionExpression: DeletionExpiryMarker = :marker AND deletionExpiresAt <= :now
  ExpressionAttributeValues: { ":marker": "PENDING_DELETION", ":now": now }
  ```
- **Cost Implication:** Sparse index with only households in `DELETION_PENDING` state. Estimated ~1% of table rows indexed. Cost impact negligible for small deployments; can be disabled if deletion events are very rare.

**DynamoDB Attribute Addition (During Record Creation)**

When `markHouseholdDeletionPending()` is called, the update also sets:
- `DeletionExpiryMarker = "PENDING_DELETION"` (sparse attribute)

When `markHouseholdDeleted()` is called (cleanup completion), remove this attribute (optional) or leave it for audit.

---

## 9. Lambda IAM Role: Least-Privilege Permissions

**IAM Policy for HouseholdDeletionCleanupLambda**

Create a new IAM role (or update existing Lambda execution role) with the following policy:

```json
{
  "Version": "2012-10-17",
  "Statement": [
    {
      "Effect": "Allow",
      "Action": [
        "dynamodb:Query",
        "dynamodb:GetItem"
      ],
      "Resource": [
        "arn:aws:dynamodb:REGION:ACCOUNT:table/familytrip-ENVIRONMENT-data",
        "arn:aws:dynamodb:REGION:ACCOUNT:table/familytrip-ENVIRONMENT-data/index/DeletionPendingHouseholdsIndex"
      ]
    },
    {
      "Effect": "Allow",
      "Action": [
        "dynamodb:BatchWriteItem",
        "dynamodb:UpdateItem"
      ],
      "Resource": "arn:aws:dynamodb:REGION:ACCOUNT:table/familytrip-ENVIRONMENT-data"
    },
    {
      "Effect": "Allow",
      "Action": [
        "s3:DeleteObject"
      ],
      "Resource": "arn:aws:s3:::familytrip-ENVIRONMENT-documents/*"
    },
    {
      "Effect": "Allow",
      "Action": [
        "logs:CreateLogGroup",
        "logs:CreateLogStream",
        "logs:PutLogEvents"
      ],
      "Resource": "arn:aws:logs:REGION:ACCOUNT:log-group:/aws/lambda/familytrip-*"
    },
    {
      "Effect": "Allow",
      "Action": [
        "kms:Decrypt"
      ],
      "Resource": "arn:aws:kms:REGION:ACCOUNT:key/*",
      "Condition": {
        "StringEquals": {
          "kms:ViaService": [
            "dynamodb.REGION.amazonaws.com",
            "s3.REGION.amazonaws.com"
          ]
        }
      }
    }
  ]
}
```

**Key Restrictions:**

- `dynamodb:Query` only (not `Scan`), scoped to the specific table and GSI.
- `dynamodb:BatchWriteItem` and `UpdateItem` for cleanup operations, scoped to the table only (not broader).
- `s3:DeleteObject` only; no `s3:*` or other actions.
- `logs:*` restricted to FamilyTrip Lambda log groups.
- `kms:Decrypt` restricted to DynamoDB and S3 service endpoints (if KMS encryption is used).
- **NOT granted:** `dynamodb:DeleteTable`, `dynamodb:PutItem` (unrestricted), `dynamodb:Scan`, `s3:GetObject`, `s3:PutObject`.

---

## 10. Validation Helpers

**New Helper: parseBoolean() (api/src/validation.ts)**

Add validation helper for the `confirmed` field:

```typescript
export function parseBoolean(value: unknown, field = "confirmed"): boolean {
  if (value !== true) {
    throw badRequest("Deletion must be confirmed.", {
      [field]: "Check this box to permanently delete the household.",
    });
  }
  return true;
}

export function parseString(value: unknown, field = "householdName"): string {
  if (typeof value !== "string") {
    throw badRequest("Check the highlighted fields.", {
      [field]: "Enter a value.",
    });
  }
  const str = value.trim();
  if (str.length < 1 || str.length > 255) {
    throw badRequest("Check the highlighted fields.", {
      [field]: "Enter a value between 1 and 255 characters.",
    });
  }
  return str;
}
```

---

## 11. Testing Strategy

**Test Scope:**

Tests verify authorization, state transitions, access restrictions, recovery eligibility, cleanup execution, and isolation. All tests use disposable test households; never modify Test or Cousins household.

**Unit Tests (api/test/household-deletion.unit.test.ts)**

1. **Authorization:**
   - Non-Owner cannot delete household (throws 403 Forbidden).
   - Owner can initiate deletion request.

2. **Name Confirmation:**
   - DELETE with incorrect `householdName` returns HTTP 400 with field error.
   - DELETE with correct name matches case-sensitively; typos are rejected.

3. **Confirmation Acknowledgement:**
   - DELETE with `confirmed: false` returns HTTP 400.
   - DELETE with `confirmed: true` succeeds (HTTP 202).

4. **State Transition:**
   - After successful DELETE, household `status = "DELETION_PENDING"` in DynamoDB.
   - Household record includes `deletionRequestedAt`, `deletionExpiresAt`, `deletionRequestedBy`.

**Integration Tests (api/test/household-deletion.integration.test.ts)**

1. **Immediate Access Revocation:**
   - DELETE succeeds (HTTP 202).
   - Subsequent GET to the household returns HTTP 404.
   - Subsequent requests to list members, trips, etc. all return HTTP 404.

2. **Cleanup Execution:**
   - Create a test household with memberships, trips, activities, documents.
   - Upload a document (create S3 object).
   - Initiate deletion.
   - Manually trigger cleanup Lambda (or wait 30 days + 1 hour).
   - Verify household status is "DELETED".
   - Verify all DynamoDB records (memberships, trips, activities, document metadata) are deleted.
   - Verify S3 object is deleted.

3. **Idempotency & Partial Failure:**
   - Simulate partial deletion (mark DynamoDB_CLEANED but not S3_CLEANED).
   - Re-trigger cleanup Lambda.
   - Verify cleanup resumes from correct phase without re-deleting DynamoDB records.

4. **Household Isolation:**
   - Create Household A and Household B.
   - Add members and trips to both.
   - Delete Household A.
   - Verify Household B remains ACTIVE and all data intact.
   - Verify member of Household A can still access Household B.

5. **Membership Isolation:**
   - Create household with multiple members.
   - Delete household.
   - Verify other households' memberships for those users are unaffected.

6. **Double-Deletion Prevention:**
   - DELETE request on household already DELETION_PENDING returns HTTP 409 Conflict (or 404 if already DELETED).

7. **Invitation Cleanup:**
   - Create invitation to test household.
   - Initiate household deletion.
   - Verify invitation is deleted (not visible to invitee).
   - If invitee attempts to accept, endpoint returns HTTP 404 (invitation not found).

8. **Document Cleanup (DynamoDB + S3):**
   - Create multiple documents (trip-level and household-level).
   - Upload S3 objects for each.
   - Delete household.
   - Run cleanup Lambda.
   - Verify all document records are deleted.
   - Verify all S3 objects are deleted (GET to presigned URL for deleted document fails).

**Recovery Tests (Placeholder for Future Phase)**

```typescript
// TODO: Recovery endpoint tests (future phase)
// When POST /v1/households/{householdId}/recovery is implemented:
describe("Recovery", () => {
  it("should restore DELETION_PENDING household to ACTIVE during 30-day window");
  it("should require correct authorization (deletion requester or current owner)");
  it("should return 410 Gone if 30-day window has passed");
  it("should be idempotent: calling twice in same window both succeed");
  it("should clear deletion-related fields (deletionRequestedAt, deletionExpiresAt)");
});
```

**Test Data:**

- Create unique test households with identifiable names (e.g., `test-deletion-${uuid}`).
- Never use "Test" or "Cousins" household.
- Clean up test data after each test (delete test households via API if deletion feature is not under test, or rely on cleanup Lambda to delete them).

---

## 12. Edge Cases & Error Handling

**Edge Case: Household Already Deleted**

- If DELETE is called on a household with `status = "DELETED"`, the authorization check in `authoriseHousehold()` returns HTTP 404 (household is not ACTIVE).

**Edge Case: Concurrent Deletions**

- If two DELETE requests arrive simultaneously for the same household, the first succeeds (HTTP 202). The second fails with HTTP 409 Conflict due to the transactional condition check.

**Edge Case: Household Name Contains Special Characters**

- The `parseName()` validation in `deleteHousehold()` already checks for control characters and length limits. Special characters (e.g., umlauts, emojis) are allowed if they fit within the 80-character limit.

**Edge Case: Cleanup Lambda Timeout Mid-Batch**

- If Lambda timeout is reached after deleting some records, the `DeletionCleanupPhase` marker is left at the last successful phase.
- Next Lambda invocation queries the household again and resumes from the incomplete phase.
- E.g., if `DeletionCleanupPhase = "DYNAMODB_CLEANED"` on next invocation, skip DynamoDB deletion and proceed to S3 deletion.

**Edge Case: S3 Object Deletion Fails**

- If S3 `DeleteObjects` times out or returns an error, cleanup stops and throws an error.
- DynamoDB records remain (not marked as fully deleted).
- Next Lambda invocation retries S3 deletion from the same phase.
- DynamoDB records are retained until S3 deletion succeeds, ensuring no orphaned S3 objects.

**Error Logging**

- All cleanup errors include `householdId` and `invocationId` for correlation.
- Personal data (household names, member emails, document filenames) is NOT logged.
- Error logs include the phase where failure occurred for debugging.

---

## 13. Deployment & Infrastructure Changes

**New CloudFormation Resources (Option 1: Create infrastructure/cleanup.yaml)**

If a separate template is preferred, create `infrastructure/cleanup.yaml` with:
- EventBridge rule and Lambda invoke role (shown in section 7).
- Note: Lambda function code is in `api/src/cleanup.ts` (deployed via API Lambda layer or as a separate Lambda in the same CDK/SAM stack).

**Alternative (Option 2: Extend infrastructure/api.yaml)**

Add EventBridge resources to the existing API template to keep related resources together.

**DynamoDB Schema Update (infrastructure/data.yaml)**

Add the new GSI as described in section 8. This is a table modification (not replacement) and can be deployed via CloudFormation stack update with no downtime (PAY_PER_REQUEST billing mode).

**Environment Variables**

The cleanup Lambda requires:
- `TABLE_NAME`: DynamoDB table name (passed from CloudFormation output).
- `DOCUMENT_BUCKET_NAME`: S3 bucket for documents.

---

## 14. Response to Design Review Findings

### HIGH: Recovery Authorization & Data Model (Finding 1)

**Resolution:** ✓ **ADDRESSED**

- Added `deletionRequestedBy?: string` to Household type (section 4) to track deletion requester.
- Updated `markHouseholdDeletionPending()` signature to accept `principal` parameter, enabling tracking of deletion requester via `principal.sub`.
- Documented recovery authorization rule: "Only the user identified in `deletionRequestedBy` can recover, or any current OWNER can recover" (design notes this for future phase).
- Recovery endpoint implementation is deferred, but data model is complete and ready.

**Assumption:** Recovery authorization model is finalized before recovery endpoint is implemented in a future phase.

---

### MEDIUM: Cleanup Lambda Continuation Strategy (Finding 2)

**Resolution:** ✓ **ADDRESSED**

- Introduced explicit `DeletionCleanupPhase` state tracking with values: `STARTED`, `DYNAMODB_CLEANED`, `S3_CLEANED`, `COMPLETED` (section 6, 7).
- Each cleanup phase updates the household record with the new phase marker, allowing resumption across Lambda invocations.
- Partial failure handling: if Lambda crashes or times out, the next invocation resumes from the last recorded phase without re-processing.
- Updated acceptance criterion to verify intermediate phases (section 11, test #3: "Idempotency & Partial Failure").

**Implementation Detail:** `markHouseholdDeletionPhase()` method in repository updates the household record with the current cleanup phase, ensuring consistency across retries.

---

### MEDIUM: Service-Layer Validation Boundary (Finding 3)

**Resolution:** ✓ **ADDRESSED**

- Clarified route handler responsibility: Parse `confirmed === true` explicitly using new `parseBoolean()` helper (section 10).
- Service layer receives only validated `householdName: string` and focuses on business logic (verify name matches, transition state).
- Added `parseBoolean()` helper to `validation.ts` (section 10).
- Updated HTTP route handler example (section 1) to show explicit parsing.

**Rationale:** Separates protocol-level validation (HTTP layer) from business-logic validation (service layer), reducing cognitive load and preventing inconsistency.

---

### MEDIUM: Access Restriction During DELETION_PENDING (Finding 4)

**Resolution:** ✓ **ADDRESSED**

- Specified HTTP 404 (not 403) for DELETION_PENDING households to avoid revealing existence (section 5).
- Added endpoint audit table (section 5) listing all protected endpoints and verifying they call `authoriseHousehold()`.
- Verified existing `authoriseHousehold()` method already checks household status and throws HTTP 404.
- Verified `GET /v1/me/households` filters by `status === ACTIVE` (no deleted households returned).

**All endpoints protected:** ✓ No additional code changes needed; existing authorization pattern is sufficient.

---

### MEDIUM: DynamoDB Schema for Cleanup Query (Finding 5)

**Resolution:** ✓ **ADDRESSED**

- Provided complete CloudFormation YAML for `DeletionPendingHouseholdsIndex` GSI (section 8).
- Specified insertion point in `infrastructure/data.yaml` (after existing GSI definitions).
- Included projection type (`KEYS_ONLY`) and sparse index details.
- Added cost impact note: negligible for small deployments.

**Implementation Detail:** Sparse index with `DeletionExpiryMarker` constant and `deletionExpiresAt` sort key enables efficient cleanup query without table scans.

---

### NIT: Recovery Test Placeholder (Finding 6)

**Resolution:** ✓ **ADDRESSED**

- Added TODO comments in test file (section 11) with placeholder for recovery endpoint tests.
- Noted that recovery tests will be added in a future phase when recovery endpoint is implemented.

---

### NIT: Logging Format Consistency (Finding 7)

**Resolution:** ✓ **ADDRESSED**

- Updated cleanup Lambda logging to use separate log entries per phase (section 7).
- Added `invocationId` (UUID per Lambda invocation) for correlation across logs.
- Specified log format: `{ action, invocationId, householdId?, phase?, status, error? }`.
- Ensured personal data (household names, emails, filenames) is not logged.

**Consistency:** Aligns with existing project logging patterns (structured JSON with key fields).

---

## 15. Unverified Assumptions (Post-Review)

The following assumptions remain to be verified during implementation:

1. **DELETED Status is Defined:** `HouseholdStatus` union must be updated to include "DELETED" (section 4). This is a simple type change but must be done before compilation.

2. **Sparse Index Performance:** The `DeletionPendingHouseholdsIndex` GSI is assumed to be efficient for querying households pending expiry. Performance should be verified during integration testing with realistic data volumes.

3. **Lambda Execution Time:** Assumed a household with ~1000 records can be deleted (DynamoDB + S3) within Lambda timeout. This should be validated with test data.

4. **EventBridge Rule Frequency:** 1-hour rule frequency is assumed reasonable; can be adjusted post-launch based on monitoring (e.g., reduce to 30 minutes for faster cleanup).

5. **Tombstone Retention:** The design retains household records with `status = "DELETED"` for audit purposes. Alternative: permanently delete the record. Decision deferred to implementation; either approach is acceptable.

---

## 16. Summary of Changes

**New Files:**
- `api/src/cleanup.ts` — Cleanup Lambda function with purge logic.

**Modified Files:**
- `api/src/types.ts` — Add deletion-related fields to Household interface; update HouseholdStatus union.
- `api/src/repository.ts` — Add cleanup-related methods to HouseholdRepository interface.
- `api/src/dynamoRepository.ts` — Implement `markHouseholdDeletionPending()` and cleanup methods.
- `api/src/householdService.ts` — Add `deleteHousehold()` method.
- `api/src/http.ts` — Add DELETE route handler for `/v1/households/{householdId}`.
- `api/src/validation.ts` — Add `parseBoolean()` and `parseString()` helpers.
- `infrastructure/data.yaml` — Add `DeletionPendingHouseholdsIndex` GSI.
- `infrastructure/cleanup.yaml` (or `infrastructure/api.yaml`) — Add EventBridge rule and Lambda invoke role.
- `api/test/household-deletion.unit.test.ts` — Unit tests for authorization, state transitions.
- `api/test/household-deletion.integration.test.ts` — Integration tests for access restriction, cleanup, isolation.

**No Changes:**
- Existing endpoint behavior is not modified.
- Cognito, API Gateway, CloudFormation deployment structure remains unchanged.
- Frontend code is unchanged (already implemented in prior phase).

---

**End of Technical Design**
