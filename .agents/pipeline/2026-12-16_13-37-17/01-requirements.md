# Household Deletion Lifecycle — Implementation Phase Requirements

**Workflow:** `wf_2e85073f416ca8ef`  
**Phase:** Backend implementation and testing (pre-deployment)  
**Date:** 2026-12-16  
**Approved Design Reference:** `2026-12-16_13-22-30/02-design-corrected.md` (zero blockers)  
**Independent Review:** `2026-12-16_13-22-30/04-independent-review.md` (APPROVED)

---

## Summary

Implement the backend for secure, recoverable household deletion lifecycle. Scope covers HTTP DELETE endpoint, service layer authorization, repository layer with DynamoDB deletion marking, sparse GSI for cleanup queries, scheduled Lambda cleanup function, and comprehensive test coverage. All changes are local and use disposable test data only. No AWS resources will be deployed or modified.

**Key Implementation Boundaries:**
- Backend only (no frontend changes)
- Use existing patterns and project conventions
- Never modify Test or Cousins households
- Do not deploy or modify production AWS resources
- Recovery endpoint implementation is explicitly OUT OF SCOPE (future phase)

---

## Functional Requirements

### FR1: HTTP DELETE Endpoint (api/src/http.ts)

The endpoint initiates household deletion with owner authorization and dual confirmation.

**Endpoint Contract:**
- Route: `DELETE /v1/households/{householdId}`
- Request body schema:
  ```
  {
    "householdName": string (required, non-empty)
    "confirmed": boolean (required, must be strictly true)
  }
  ```
- Response: HTTP 202 (empty body) on success
- Response: HTTP 400 with field-level errors on validation failure
- Response: HTTP 403 on insufficient authorization (not an OWNER)
- Response: HTTP 404 if household not found or already DELETION_PENDING/DELETED
- Response: HTTP 409 on state conflict (already DELETION_PENDING)

**Validation Logic (Route Layer):**
- Extract `householdId` from URL path and validate as UUID
- Parse request body and extract `householdName` and `confirmed`
- Validate `householdName` is a non-empty string (via `parseString()`)
- Validate `confirmed === true` (strict boolean literal, not truthy) using `parseConfirmation()`
- If validation fails, throw `badRequest()` with field-level error messages
- Do not proceed to service layer if validation fails

**Authorization (Service Call):**
- Call `service.deleteHousehold(principal, householdId, householdName)`
- Principal is extracted from JWT (via existing `authoriseHousehold` calls)
- Do not validate household state or ownership in route layer; that is service responsibility

---

### FR2: HouseholdService.deleteHousehold() Method (api/src/householdService.ts)

The service method enforces authorization, validates state, and delegates to repository.

**Method Signature:**
```typescript
async deleteHousehold(
  principal: Principal,
  householdId: string,
  householdName: string
): Promise<void>
```

**Authorization & State Validation:**
- Call `authoriseHousehold(principal, householdId, "OWNER")` to verify OWNER role
  - Throws `HttpError` with status 403 if user is not an OWNER
  - Throws `HttpError` with status 404 if household not found
- Retrieve current household metadata via `repository.getHousehold(householdId)`
- Verify household exists and is currently `ACTIVE` (not already deleted)
  - Throw `HttpError` status 404 if `status !== "ACTIVE"`
  - Throw `HttpError` status 409 if `status === "DELETION_PENDING"`
- Verify provided `householdName` matches current household name exactly (case-sensitive)
  - Throw `badRequest()` if name does not match
- Call `repository.markHouseholdDeletionPending(principal, householdId, now)`
  - `now` is current ISO 8601 timestamp
  - Catch repository errors (conflict, not found) and re-throw as appropriate `HttpError`
- Return successfully with no value (HTTP 202 is handled by route layer)

**Error Handling:**
- Authorization failures: re-throw from `authoriseHousehold()` as-is (403, 404)
- Name mismatch: throw `badRequest("Household name does not match", { householdName: "..." })`
- Already deleted: throw `HttpError` status 409 (Conflict)
- Repository transactional failure: throw `HttpError` status 409 (Conflict)

---

### FR3: Repository Interface (api/src/repository.ts)

Add contract for deletion marking operation.

**New Interface Method:**
```typescript
export interface HouseholdRepository {
  // ... existing methods ...
  
  markHouseholdDeletionPending(
    principal: Principal,
    householdId: string,
    now: string
  ): Promise<void>;
}
```

**Method Responsibility:**
- Perform atomic transactional update to mark household DELETION_PENDING
- Do not modify any other records (memberships, trips, invitations, etc.)
- Implementation details deferred to DynamoDB adapter; interface is storage-agnostic

---

### FR4: DynamoDB Implementation (api/src/dynamoRepository.ts)

Implement transactional deletion marking with idempotency checks.

**Method Implementation: markHouseholdDeletionPending**

**Operation:**
- Perform transactional write (DynamoDB `TransactWriteItems`) with single update:
  - Item: `HOUSEHOLD#<householdId>` / `META`
  - Updates:
    ```
    SET #status = :newStatus,
        #deletionRequestedAt = :now,
        #deletionExpiresAt = :expiresAt,
        #deletionRequestedBy = :sub,
        #DeletionExpiryMarker = :marker,
        #updatedAt = :now
    ```
  - Attribute mapping:
    - `:newStatus` = `"DELETION_PENDING"`
    - `:now` = ISO 8601 current timestamp
    - `:expiresAt` = ISO 8601 timestamp (now + 30 days = 2,592,000 seconds)
    - `:sub` = `principal.sub` (user ID)
    - `:marker` = `"PENDING_DELETION"` (constant for sparse GSI)
  - Condition:
    ```
    attribute_exists(#pk) AND #status = :activeStatus
    ```
    - Prevents double-deletion and ensures only ACTIVE households can transition
    - `:activeStatus` = `"ACTIVE"`
  - On condition failure: catch `ConditionalCheckFailedException` and throw `HttpError` status 409

**Idempotency:**
- Each call with same `householdId` and `now` produces same result
- Subsequent calls with same household will trigger condition failure (not ACTIVE anymore) and throw 409; calling code must handle or surface to client

**Error Handling:**
- `ConditionalCheckFailedException`: throw `HttpError` status 409 Conflict
- DynamoDB service errors (timeout, rate limit): throw error (will bubble to route as 500)
- Do not catch or suppress errors; let caller decide retry strategy

---

### FR5: Type Definitions (api/src/types.ts)

Define deletion lifecycle attributes and states.

**Update HouseholdStatus Union:**
```typescript
export type HouseholdStatus = "ACTIVE" | "DELETION_PENDING" | "DELETED";
```

**Add Deletion Fields to Household Interface:**
```typescript
export interface Household {
  householdId: string;
  name: string;
  status: HouseholdStatus;
  createdAt: string;
  updatedAt: string;
  
  // Deletion lifecycle (optional, only present during/after deletion)
  deletionRequestedAt?: string;      // ISO 8601 timestamp
  deletionExpiresAt?: string;        // ISO 8601 timestamp (deletionRequestedAt + 30 days)
  deletionRequestedBy?: string;      // principal.sub of deletion requester
  deletedAt?: string;                // ISO 8601 timestamp (set when purge completed)
  
  // Sparse index support
  DeletionExpiryMarker?: string;     // "PENDING_DELETION" (only when status = DELETION_PENDING)
  DeletionCleanupPhase?: "STARTED" | "DYNAMODB_CLEANED" | "S3_CLEANED" | "COMPLETED";
}
```

**Add Validation Helper to validation.ts:**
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

---

### FR6: Validation Helper (api/src/validation.ts)

Add strict boolean validation for deletion confirmation.

**New Helper: parseConfirmation()**
- Input: unknown value (from JSON body)
- Accept only: `confirmed === true` (boolean literal)
- Reject: `confirmed: "true"` (string), `confirmed: 1` (number), `confirmed: null`, `undefined`, or any other value
- On rejection: throw `badRequest("Check the highlighted fields.", { confirmed: "You must acknowledge this action to continue." })`
- Used by: HTTP DELETE route handler

**Usage Example:**
```typescript
parseConfirmation(body.confirmed); // Throws if not exactly true
```

---

### FR7: Scheduled Cleanup Infrastructure (infrastructure/api.yaml)

Define Lambda function and EventBridge rule for 30-day cleanup.

**Lambda Function Configuration:**
- Function name: `FamilyTripHouseholdCleanup` (or suffix from stack name)
- Runtime: Node.js 20 (or current project runtime)
- Handler: `index.handler` (points to cleanup Lambda code)
- Timeout: 900 seconds (15 minutes, sufficient for typical cleanup batches)
- Memory: 512 MB (sufficient for DynamoDB/S3 operations)
- Environment variables:
  - `HOUSEHOLD_TABLE_NAME`: reference to FamilyTripData table name
  - `DOCUMENTS_BUCKET_NAME`: reference to documents S3 bucket name
- Execution role: `FamilyTripHouseholdCleanupRole` (new IAM role)
- Code path: `api/dist/cleanup.js` (compiled from `api/src/cleanup.ts`)

**EventBridge Rule Configuration:**
- Rule name: `FamilyTripHouseholdCleanupSchedule` (or suffix from stack name)
- Description: "Trigger cleanup of expired household deletions every hour"
- Schedule: `rate(1 hour)` (consistent with design specification)
- Target:
  - Lambda function: `FamilyTripHouseholdCleanup`
  - Input: `{ "action": "purgeExpiredHouseholds" }`
  - Retry policy: Automatic retry (EventBridge default: 2 retries, 60-second interval)

**IAM Execution Role Configuration:**
- Role name: `FamilyTripHouseholdCleanupRole`
- Trust relationship: Allow Lambda service to assume role
- Permissions (inline policy):
  - `dynamodb:Query` on base table (query pending deletions via sparse GSI)
  - `dynamodb:BatchGetItem` on base table (optional, retrieve full records)
  - `dynamodb:BatchWriteItem` on base table (delete batches)
  - `s3:GetObject` on documents bucket (retrieve object metadata before delete)
  - `s3:DeleteObject` on documents bucket (delete objects)
  - `logs:CreateLogGroup`, `logs:CreateLogStream`, `logs:PutLogEvents` (CloudWatch logging)
  - `kms:Decrypt` on DynamoDB/S3 KMS keys (if encryption-at-rest is enabled; check existing config)
- Explicit bucket ARN (not `*`)
- Explicit table ARN (not `*`)
- Do not grant: `dynamodb:DeleteTable`, `dynamodb:Scan`, `s3:*` or any broad permissions

---

### FR8: Cleanup Lambda Implementation (api/src/cleanup.ts)

Implement 30-day expiration cleanup process.

**Handler Signature:**
```typescript
export async function handler(event: any): Promise<void>
```

**Execution Flow:**

**Phase 1: Query Pending Households**
- Query sparse index `DeletionPendingHouseholdsIndex`:
  - `KeyConditionExpression: DeletionExpiryMarker = :marker AND deletionExpiresAt <= :now`
  - `:marker` = `"PENDING_DELETION"`
  - `:now` = current ISO 8601 timestamp
  - `ProjectionExpression`: `PK, SK, deletionExpiresAt, DeletionCleanupPhase`
  - `Limit`: 100 (to prevent timeout; pagination via `LastEvaluatedKey`)
- If query returns `LastEvaluatedKey`, log and exit (let next scheduled invocation continue)
- For each household returned:
  - Extract `householdId` from `PK` (`HOUSEHOLD#<householdId>`)
  - Set `DeletionCleanupPhase` to `"STARTED"` before proceeding (or skip if already started)

**Phase 2: Collect Associated Records**
- Query base table for all records under household:
  - `KeyConditionExpression: PK = :householdPk`
  - `:householdPk` = `HOUSEHOLD#<householdId>`
  - `ProjectionExpression`: `PK, SK`
  - Collect all items (may require pagination)
- Query GSI1 for all dependent records:
  - `KeyConditionExpression: GSI1PK = :householdPk`
  - `:householdPk` = `HOUSEHOLD#<householdId>`
  - `ProjectionExpression`: `PK, SK`
  - Collect all items (may require pagination)

**Phase 3: DynamoDB Batch Delete**
- Collect all `PK` and `SK` from phases 1 and 2 into delete requests:
  ```
  {
    DeleteRequest: {
      Key: { PK: "...", SK: "..." }
    }
  }
  ```
- Batch into groups of 25 (DynamoDB BatchWriteItem limit)
- Submit each batch via `BatchWriteItem`:
  - If batch fails, log error with householdId and exit (do NOT continue to S3)
  - If batch succeeds, record count of deleted items
- Update household metadata:
  - Set `DeletionCleanupPhase` = `"DYNAMODB_CLEANED"`
  - Set `deletedAt` = current ISO 8601 timestamp

**Phase 4: Retrieve Document Object Keys**
- Query or scan for all document records associated with household:
  - Use `householdId` attribute to filter
  - Retrieve `objectKey` from each document metadata
- Collect all object keys into list

**Phase 5: S3 Batch Delete**
- Collect all object keys from phase 4 into delete requests:
  ```
  {
    Delete: {
      Objects: [
        { Key: "..." },
        { Key: "..." },
        ...
      ]
    }
  }
  ```
- Batch into groups of 1000 (S3 DeleteObjects limit)
- Submit each batch via S3 `DeleteObjects` API:
  - If batch fails, log error with householdId and exit (leave household in DYNAMODB_CLEANED state for retry)
  - If batch succeeds, record count of deleted objects
- Update household metadata:
  - Set `DeletionCleanupPhase` = `"S3_CLEANED"`

**Phase 6: Completion**
- Update household metadata to mark cleanup complete:
  - Set `status` = `"DELETED"`
  - Set `DeletionCleanupPhase` = `"COMPLETED"`
  - Remove `DeletionExpiryMarker` attribute (optional, for sparse index efficiency)
- Log cleanup completion with householdId, counts, and execution time

**Error Handling & Idempotency:**
- **DynamoDB Query Timeout:** Log and exit; next invocation will retry
- **DynamoDB Batch Failure:** Log error with householdId; stop processing that household; next invocation will retry (DeletionCleanupPhase prevents duplicate work)
- **S3 Batch Failure:** Log error with householdId; leave in DYNAMODB_CLEANED state; next invocation will retry
- **Missing Document Records:** Log warning; skip object deletion for that document (eventual consistency)
- **S3 Object Already Deleted:** S3 DeleteObjects ignores missing objects (idempotent); no error
- **DynamoDB Record Already Deleted:** BatchWriteItem is idempotent; no error if key does not exist

**Logging Format:**
```json
{
  "action": "purgeExpiredHousehold",
  "householdId": "...",
  "phase": "STARTED|DYNAMODB_CLEANED|S3_CLEANED|COMPLETED",
  "deletedRecords": N,
  "deletedS3Objects": N,
  "durationMs": N,
  "status": "success|partial_failure|failure",
  "error": "... if applicable ..."
}
```

**Do NOT log:**
- Household names
- Member emails
- Document filenames
- S3 object keys
- Personal data

---

### FR9: Access Restriction During Deletion (Service Layer Guards)

Ensure DELETION_PENDING households are inaccessible to all API consumers.

**Implementation Location:** Service layer (existing `getHousehold()` and dependent methods)

**Requirement:**
- Any service method that retrieves household data must check `status !== "DELETION_PENDING"` and `status !== "DELETED"`
- If household is DELETION_PENDING or DELETED, return HTTP 404 (not found) to all users, including the original owner
- This includes:
  - `getHousehold()` (direct household fetch)
  - Implicit checks in trip retrieval, activity retrieval, expense retrieval, packing list retrieval, document retrieval
  - Invitation acceptance (reject if household is DELETION_PENDING)
  - Household listing (`GET /v1/me/households` must filter out DELETION_PENDING and DELETED)

**Assumption:**
- Existing service layer already has `getHousehold()` calls; ensure they all check status after retrieval
- Do not add status checks everywhere; leverage centralized `getHousehold()` method

---

## Non-Functional Requirements

### NF1: Data Consistency & Atomicity

- Household deletion state transition must be atomic (single transactional write)
- DynamoDB batch delete operations must handle partial failures gracefully (no retry within single batch; deferred to next Lambda invocation)
- S3 deletion must not proceed if DynamoDB records are not yet deleted (enforced by `DeletionCleanupPhase` state machine)
- Recovery mechanism (future phase) must be atomic and idempotent

### NF2: Performance & Scalability

- HTTP 202 response must be returned immediately (< 100 ms)
- Scheduled cleanup must not block on individual households; pagination ensures bounded Lambda execution time
- Cleanup process must handle households with hundreds of associated records efficiently
- DynamoDB Query operations must use sparse GSI (not full table scan)

### NF3: Security & Isolation

- Household deletion must not leak household ID, name, or member email to other households
- Cross-household access must be impossible during and after deletion
- S3 deletion must use exact object keys (not prefix patterns) to prevent accidental deletion of other households' objects
- OWNER authorization must be verified in service layer (not route layer)

### NF4: Auditability

- All deletion actions must be logged with actor (principal.sub), household ID, timestamp, and outcome
- Cleanup process must log each step (query, batch delete, S3 delete, completion) with counts and errors
- Logs must not contain personal data, secrets, or document contents

### NF5: Idempotency & Retry Safety

- Calling DELETE endpoint twice with same household should return 202 first time, 409 or 404 second time
- Calling cleanup Lambda multiple times should not raise errors; records already deleted remain deleted
- Partial failures in cleanup should not corrupt state; re-running from top produces consistent result

---

## Acceptance Criteria

1. **Endpoint Authorization:** DELETE request by non-Owner returns HTTP 403; request by Owner proceeds to validation.

2. **Name Confirmation:** DELETE request with incorrect `householdName` returns HTTP 400 with field error; exact case-sensitive match succeeds.

3. **Strict Boolean Validation:** DELETE request with `confirmed: "true"` (string), `confirmed: 1` (number), or `confirmed: false` returns HTTP 400; only `confirmed: true` (boolean literal) succeeds.

4. **Deletion Pending State:** After successful DELETE request, household `status = "DELETION_PENDING"` in DynamoDB within 1 second.

5. **Deletion Attributes Set:** After successful DELETE request, household metadata contains `deletionRequestedAt`, `deletionExpiresAt`, `deletionRequestedBy`, and `DeletionExpiryMarker = "PENDING_DELETION"`.

6. **Immediate Access Revocation:** GET request to deleted household immediately returns HTTP 404 while in `DELETION_PENDING` state.

7. **Household Listing Filter:** GET `/v1/me/households` excludes any household with `status = "DELETION_PENDING"` or `status = "DELETED"`.

8. **Idempotent Deletion:** Calling DELETE twice on same household returns 202 first time; second call returns HTTP 409 Conflict (or 404).

9. **Cleanup Query Efficiency:** Sparse GSI `DeletionPendingHouseholdsIndex` is used by cleanup Lambda; query does not perform table scan.

10. **Cleanup Completion:** 30+ days after deletion request, cleanup Lambda marks household `status = "DELETED"` and removes all DynamoDB records.

11. **Cleanup Idempotency:** Re-running cleanup Lambda on same household does not raise errors; records already deleted remain deleted.

12. **Cleanup IAM Isolation:** Lambda execution role does not include `dynamodb:DeleteTable`, `dynamodb:Scan`, `s3:*`, or other excessive permissions.

13. **DynamoDB Records Cleanup:** All household-scoped records are deleted: metadata, memberships, trips, activities, expenses, packing lists, documents.

14. **S3 Objects Cleanup:** All S3 objects with keys matching deleted household documents are removed.

15. **Household Isolation:** Deletion of Household A does not affect records, memberships, or S3 objects belonging to Household B.

16. **Membership Isolation:** Deleting a household removes all memberships; other households' memberships remain unchanged.

17. **Test Household Preservation:** Tests never modify the Test or Cousins household; a separate test household is created for deletion lifecycle tests.

18. **Authorization Recheck:** Service layer calls `authoriseHousehold()` with "OWNER" check before marking deletion pending.

19. **Error Logging:** Cleanup failures are logged with householdId and error; personal data or household names are not logged.

20. **Endpoint Response Format:** HTTP 202 response body is empty; no unnecessary metadata returned.

---

## Out of Scope (This Phase)

- UI implementation for Delete button, confirmation modal, or recovery interface (implemented in prior phase)
- Recovery endpoint implementation (`POST /v1/households/{householdId}/recovery`) — deferred to future phase
- Account-level deletion or user profile deletion — separate feature
- Personal data export during deletion window — separate feature
- Notification/email to members when household deletion is initiated — messaging layer design pending
- DynamoDB Global Secondary Index optimization beyond sparse GSI — assumed GSI1 and GSI2 remain stable
- S3 lifecycle policies or Glacier transitions — deletion is explicit, not time-based archival
- Deployment to production AWS accounts — local testing and validation only
- Changes to Cognito, API Gateway configuration, or CloudFormation stack deployment — only code and IAM additions in YAML
- Changes to Lambda layer configurations — use existing layer or inline code as appropriate

---

## Test Scope (Comprehensive Coverage)

### Unit Tests

- **Validation Layer:**
  - `parseConfirmation()` accepts only `true` boolean; rejects all other values
  - `parseString()` for `householdName` accepts non-empty strings; rejects empty or non-string
  
- **Service Layer Authorization:**
  - `deleteHousehold()` calls `authoriseHousehold()` with "OWNER" role
  - Non-Owner call raises HTTP 403
  - Already-deleted household raises HTTP 404 or 409 (as appropriate)
  - Name mismatch raises HTTP 400
  
- **Repository Layer:**
  - `markHouseholdDeletionPending()` performs transactional update with condition check
  - Conditional failure on non-ACTIVE state raises error

### Integration Tests

- **End-to-End Deletion Flow:**
  - Owner calls DELETE with correct name and confirmed=true → HTTP 202
  - Household immediately shows DELETION_PENDING in database
  - Subsequent GET request to same household returns HTTP 404
  - Household is excluded from household listing (`GET /v1/me/households`)

- **State Conflict Handling:**
  - DELETE on already-DELETION_PENDING household returns HTTP 404 or 409
  - DELETE on already-DELETED household returns HTTP 404

- **Authorization & Confirmation:**
  - Non-Owner DELETE returns HTTP 403
  - DELETE with wrong household name returns HTTP 400
  - DELETE with `confirmed: false` returns HTTP 400
  - DELETE with `confirmed: "true"` (string) returns HTTP 400

### Cleanup Integration Tests

- **Cleanup Query:**
  - Sparse GSI returns only DELETION_PENDING households with expired times
  - Query does not perform table scan

- **Cleanup Execution (Simulated):**
  - Cleanup marks household DELETED after DynamoDB and S3 cleanup
  - All associated records are removed
  - Cleanup is idempotent (re-running produces same result)

### Isolation & Data Preservation Tests

- **Household Isolation:**
  - Deleting Household A does not affect Household B
  - Household B's memberships, trips, documents remain intact

- **Test Data Preservation:**
  - Test and Cousins households are never modified
  - Test household contains expected data before and after all test runs

---

## Assumptions

1. Existing household and membership model, HTTP endpoint patterns, service/repository architecture, and DynamoDB key schema are stable and do not require refactoring.

2. EventBridge and Lambda cleanup infrastructure can be provisioned in existing CloudFormation template (`infrastructure/api.yaml`).

3. Authenticated user (principal) can be derived from JWT claims; no additional identity verification is required.

4. 30 days is measured as 2,592,000 seconds (30 × 24 × 60 × 60) from `deletionRequestedAt`.

5. Lambda timeout (15 minutes) is sufficient to process and delete all associated records for a single household in one invocation (up to hundreds of records).

6. S3 bucket policy and CloudFront configuration remain unchanged; no S3 versioning or event notifications are required.

7. Base table does not use DynamoDB Streams or Lambda triggers for record changes; cleanup is purely scheduled, not event-driven.

8. Test data isolation is achieved by using unique household IDs for test cases; Test and Cousins households are not used for deletion tests.

9. HTTP 202 Accepted pattern is acceptable; no long-polling or callback mechanism is required.

10. Logging can use `console.log()` or CloudWatch; structured JSON format is acceptable.

11. Sparse GSI behavior: items without `DeletionExpiryMarker` attribute are not included in index (confirmed in AWS DynamoDB documentation).

---

## Verification Requirements

**Build & Compilation:**
- Run `tsc --noEmit` and verify no TypeScript errors
- Run `npm run build` and verify successful compilation

**Test Execution:**
- Run existing test suite (`npm run test` or `npm test`) and verify all tests pass
- Run new deletion lifecycle tests and verify all pass
- Report any pre-existing test failures separately

**Code Quality:**
- Verify no linting errors in modified files
- Ensure all new methods have JSDoc comments or inline documentation
- Verify existing test and lint tooling is used (no new tool additions)

---

**Next Phase:** Design review complete with zero blockers. Implementation plan is ready. No deployment approval required at this stage.

