# Household Deletion Lifecycle — Requirements

**Workflow:** `wf_04c6eaec0e610863`  
**Phase:** Backend implementation and testing (pre-deployment)

## Summary

FamilyTrip must support secure, recoverable household deletion. When an Owner requests deletion, the household is marked `DELETION_PENDING` and becomes immediately inaccessible to all members. A 30-day recovery window allows the requesting Owner to cancel deletion; after 30 days, a scheduled cleanup process permanently purges the household and all associated data from DynamoDB and S3. The implementation includes a DELETE HTTP endpoint, service and repository layers, 30-day lifecycle state machine, scheduled cleanup infrastructure, and comprehensive test coverage. All changes are local; no production AWS resources will be modified or deployed.

## Functional Requirements

### FR1: HTTP DELETE Endpoint (api/src/http.ts)

- Route: `DELETE /v1/households/{householdId}` with request body:
  - `householdName` (string, required): exact name of the household, case-sensitive
  - `confirmed` (boolean, required): must be `true` to prevent accidental submission
- Return HTTP 202 on successful deletion initiation
- Enforce OWNER role (via `authoriseHousehold` with "OWNER" check)
- Validate both confirmation fields; return HTTP 400 with field-level errors if either is missing or incorrect
- Return HTTP 404 if household not found or already `DELETION_PENDING`/`DELETED`
- Return HTTP 403 if the authenticated user is not an OWNER

### FR2: HouseholdService.deleteHousehold() Method

- Signature: `async deleteHousehold(principal: Principal, householdId: string, householdName: string): Promise<void>`
- Call `authoriseHousehold(principal, householdId, "OWNER")` to verify ownership
- Retrieve the current household metadata and confirm it exists and is `ACTIVE`
- Verify the provided `householdName` matches the household's current name exactly (case-sensitive comparison)
- Call `repository.markHouseholdDeletionPending(principal, householdId, now)` to mark it pending
- Return successfully with no response body (HTTP 202 response is handled by the route handler)
- Raise `HttpError` (badRequest, forbidden, notFound, or conflict) for validation/state failures

### FR3: Repository Interface Contract (repository.ts)

Add method to `HouseholdRepository` interface:
- `markHouseholdDeletionPending(principal: Principal, householdId: string, now: string): Promise<void>`

The method is repository-agnostic; implementation details are in the DynamoDB adapter.

### FR4: DynamoDB Implementation (dynamoRepository.ts)

- Implement `markHouseholdDeletionPending` to perform a **transactional update**:
  - Update `HOUSEHOLD#<householdId>` / `META` to set `status = "DELETION_PENDING"` and `deletionRequestedAt = now`
  - Conditionally only if current `status = "ACTIVE"` (prevent double-deletion)
  - Add `deletionExpiresAt = now + 30 days` (Unix seconds or ISO 8601 timestamp)
  - Use `ConditionExpression` to enforce status check; return conflict error if condition fails
- Do not modify individual membership, trip, or other records during this operation
- Do not write to S3 during this operation (S3 cleanup happens during scheduled purge)

### FR5: Deletion Scope Definition

The following household-associated records are marked for deletion and tracked during purge:

**DynamoDB Records:**
- Household metadata (`HOUSEHOLD#<householdId>` / `META`)
- Household owner count guard (`HOUSEHOLD#<householdId>` / `OWNERCOUNT`)
- All memberships (`USER#<sub>` / `HOUSEHOLD#<householdId>` for each member)
- All pending invitations (by `GSI1PK = HOUSEHOLD#<householdId>` and `GSI2PK = USER#<inviterSub>` where household matches)
- All trips (`TRIP#<tripId>` / `META` where `householdId` matches)
- All itinerary activities (`ACTIVITY#<activityId>` / `META` where `householdId` matches)
- All expenses (`EXPENSE#<expenseId>` / `META` where `householdId` matches)
- All packing lists (`PACKINGLIST#<listId>` / `META` where `householdId` matches)
- All packing items (`PACKINGITEM#<itemId>` / `META` where `householdId` matches)
- All household-level documents (`DOCUMENT#<documentId>` / `META` where `householdId` matches and `tripId` is absent)
- All trip-level documents (`DOCUMENT#<documentId>` / `META` where `householdId` matches and `tripId` is present)

**S3 Objects:**
- All objects with keys matching documents in the household (retrieved from document metadata `objectKey`)
- All versions of each object (S3 is not versioning-enabled in current deployment, but cleanup must handle multiple versions if versioning is added in future)

**Access Restrictions:**
- Once `DELETION_PENDING`, the household is inaccessible to all members via all API operations
- Queries and GetItem calls must check `status != "DELETION_PENDING"` and `status != "DELETED"` before returning any household data
- Existing endpoint guards in `getHousehold()`, trip/activity/expense/document lookups must enforce this

### FR6: 30-Day Recovery Lifecycle

**State Transition:**
- `ACTIVE` → (deletion requested) → `DELETION_PENDING` (immediate)
- `DELETION_PENDING` → (30 days elapsed) → eligible for purge
- Purge completes → `DELETED` (tombstone for audit)

**Recovery Mechanism:**
- During `DELETION_PENDING` window (up to 30 days after `deletionRequestedAt`), the requesting Owner may call a recovery endpoint `POST /v1/households/{householdId}/recovery` (future implementation; not included in this phase)
- Recovery updates `HOUSEHOLD#<householdId>` / `META` back to `status = "ACTIVE"` and clears `deletionRequestedAt` and `deletionExpiresAt`
- Recovery is idempotent; a second recovery request during the same window is a no-op
- If 30 days have elapsed, recovery is rejected with HTTP 410 Gone

**Access During Pending:**
- No household member (Owner, Member, or Viewer) may list, retrieve, or modify the household or any of its resources
- Membership list, trip list, itinerary, budget, documents, and packing lists all return HTTP 404 or HTTP 403 (Forbidden) during `DELETION_PENDING`
- Invitation acceptance is rejected if the household is `DELETION_PENDING`

**Assumptions:**
- 30 days is measured from `deletionRequestedAt` in ISO 8601 format; cleanup scheduled job compares `now > deletionExpiresAt`
- If system clocks are not synchronized, the cleanup job uses server time (not client time)

### FR7: Scheduled Cleanup Infrastructure

**Trigger and Execution:**
- Use an EventBridge rule to trigger a Lambda function every 1 hour (configurable; starts at 1 hour)
- Lambda is invoked with event `{ "action": "purgeExpiredHouseholds" }`
- Lambda executes once per invocation and processes all eligible households in that run

**Cleanup Process (Lambda):**

1. **DynamoDB Query & Pagination:**
   - Query base table for all `HOUSEHOLD#<householdId>` / `META` records with `status = "DELETION_PENDING"` and `deletionExpiresAt <= now`
   - Use `Query` with `ProjectionExpression` to retrieve only `PK`, `SK`, and attributes needed to identify all associated records
   - If result count approaches 1 MB limit, use `LastEvaluatedKey` and restart in next invocation
   - Assumption: pagination is handled by explicit continuation in a future invocation, not recursive depth; a single Lambda run does not block on cleaning thousands of households

2. **Record Collection & Batch Delete:**
   - For each eligible household:
     - Query/scan to find all GSI1 records where `GSI1PK = HOUSEHOLD#<householdId>` (to find memberships, trips, activities, etc. in one query)
     - Query base table for `HOUSEHOLD#<householdId>` / `*` (all sort keys under that household)
     - Collect batch delete requests (DynamoDB batch delete limit is 25 items per request)
     - Submit batches via `BatchWriteItem` operation
   - Idempotency: if a record is already deleted, `BatchWriteItem` with `DeleteRequest` is idempotent; no error if key does not exist

3. **S3 Batch Delete:**
   - For each document record (before it is deleted from DynamoDB), retrieve `objectKey`
   - Collect all object keys for the household
   - Batch delete via S3 `DeleteObjects` operation (up to 1000 keys per request)
   - Idempotency: `DeleteObjects` returns success even if objects do not exist
   - If S3 deletion fails (timeout, service error), do NOT mark household as deleted; leave in `DELETION_PENDING` for retry

4. **Completion:**
   - After all associated records are deleted from DynamoDB and S3, update the household record `HOUSEHOLD#<householdId>` / `META` to `status = "DELETED"`
   - Set `deletedAt = now`
   - Optionally retain the metadata record as a tombstone (for audit) or delete it entirely; design decision deferred to implementation

5. **Partial Failure & Idempotency:**
   - If DynamoDB batch fails, log error with household ID and stop processing that household (retry in next Lambda invocation)
   - If S3 batch fails, log error with household ID and stop processing that household (retry in next Lambda invocation)
   - If Lambda timeout is reached mid-batch, partial results remain; next invocation will retry from the top (re-query pending households)
   - Each `BatchWriteItem` is idempotent; re-running the same batch does not corrupt state
   - Assumption: a single household's cleanup completes within Lambda timeout (typically 15 minutes); if not, the design must be revised

**Monitoring & Logging:**
- Log each household deletion attempt with format: `{ "action": "purgeExpiredHousehold", "householdId": "...", "status": "started|completed|failed", "deletedRecords": N, "deletedS3Objects": N, "error": "..." }`
- Include `requestId` or trace ID for correlation
- Do not log household names, member emails, or document filenames
- Record any retriable errors (timeout, service unavailable) and permanent failures separately

**IAM Permissions (Least Privilege):**
- Lambda execution role requires:
  - `dynamodb:Query` on base table (for pagination query)
  - `dynamodb:Scan` on GSI1 (for finding household-scoped records)
  - `dynamodb:BatchGetItem` on base table (optional, if retrieving full records before delete)
  - `dynamodb:BatchWriteItem` on base table (delete records)
  - `s3:DeleteObject` on the private documents bucket (delete all versions)
  - `logs:CreateLogGroup`, `logs:CreateLogStream`, `logs:PutLogEvents` (CloudWatch logging)
  - `kms:Decrypt` (if DynamoDB/S3 use CMK encryption)
- Do not grant `dynamodb:Scan` on base table; use Query only
- Do not grant `dynamodb:DeleteTable` or `dynamodb:PutItem` with unrestricted conditions
- Explicit bucket ARN (not `*`)

### FR8: Access Restriction During Deletion Pending

**Endpoint Behavior:**
- `GET /v1/me/households` must filter out any household with `status != "ACTIVE"` (or populate but mark as inaccessible)
- `GET /v1/households/{householdId}` must return HTTP 404 or HTTP 403 if `status = "DELETION_PENDING"`
- All trip, activity, expense, packing list, and document endpoints must check household status before returning data
- Assumption: existing service layer already has `getHousehold()` calls; ensuring they check status gates all dependent operations

## Non-Functional Requirements

### NF1: Data Consistency & Atomicity

- Household deletion state transition must be atomic (single transactional write)
- DynamoDB batch delete operations must handle partial failures gracefully
- S3 deletion must not proceed if DynamoDB records are not yet deleted (order: DynamoDB first, then S3)
- Recovery mechanism must be atomic and idempotent

### NF2: Performance & Scalability

- HTTP 202 response must be returned immediately (< 100 ms); no waiting for cleanup
- Scheduled cleanup must not block on individual households; pagination ensures bounded Lambda execution time
- Cleanup process must handle households with hundreds of associated records efficiently
- DynamoDB Query operations must be scoped to household ID (via GSI1) to avoid table scans

### NF3: Security & Isolation

- Household deletion must not leak household ID, name, or member email to other households
- Cross-household access must be impossible during and after deletion
- Recovery endpoint (future) must verify the requesting user was the original deletion requester (or is still an Owner post-deletion-window, if not yet purged)
- S3 deletion must not accidentally remove objects from other households (use exact object key, not prefix patterns)

### NF4: Auditability

- All deletion actions (request, recovery, purge) must be logged with actor, household ID, timestamp, and outcome
- Tombstone records (optional) may be retained for audit purposes
- Logs must not contain personal data, secrets, or document contents

### NF5: Testing & Verification

- Tests must use disposable test households; never modify Test or Cousins household
- Both success and failure paths must be tested (authorization, state conflicts, partial failures)
- Integration tests must verify end-to-end flow (request → pending → recovery → active, or request → pending → 30 days → purged)

## Acceptance Criteria

1. **Endpoint Authorization:** DELETE request by non-Owner returns HTTP 403; request by Owner returns HTTP 202.

2. **Name Confirmation:** DELETE request with incorrect `householdName` returns HTTP 400 with field error; exact match succeeds.

3. **Confirmation Acknowledgement:** DELETE request with `confirmed: false` returns HTTP 400; `confirmed: true` succeeds.

4. **Deletion Pending State:** After successful DELETE, household `status = "DELETION_PENDING"` in DynamoDB.

5. **Immediate Access Revocation:** GET request to deleted household immediately returns HTTP 404 (or 403) while in `DELETION_PENDING` state.

6. **Recovery Idempotency:** POST to recovery endpoint twice during 30-day window both succeed; household is active after first recovery.

7. **Recovery Expiry:** POST to recovery endpoint after 30 days returns HTTP 410 Gone.

8. **Cleanup Purge:** 30+ days after deletion request, Lambda cleanup function marks household `status = "DELETED"` and removes all DynamoDB records and S3 objects.

9. **Cleanup Idempotency:** Re-running cleanup Lambda on same household (or batch) does not raise errors; records already deleted remain deleted.

10. **Cleanup IAM Isolation:** Lambda role does not include `dynamodb:DeleteTable`, `dynamodb:PutItem` without conditions, `s3:*`, or other excessive permissions.

11. **Household Isolation:** Deletion of Household A does not affect records, memberships, or S3 objects belonging to Household B.

12. **Membership Isolation:** Deleting a household removes all memberships; other households' memberships remain unchanged.

13. **Invitation Cleanup:** Pending invitations to a deleted household are removed; invitees do not receive acceptance links.

14. **Document Metadata Cleanup:** All document records (household and trip-level) are removed; orphaned documents do not remain in DynamoDB.

15. **S3 Object Cleanup:** All S3 objects with keys matching deleted household documents are removed; subsequent GET to presigned URL for those documents fails (object not found).

16. **Test Household Preservation:** Tests never modify the Test or Cousins household; a separate test household is created for deletion lifecycle tests.

17. **Authorization Recheck:** Service layer calls `authoriseHousehold()` with "OWNER" check before marking deletion pending; endpoint does not rely solely on JWT role data.

18. **State Conflict Handling:** Calling DELETE on a household already `DELETION_PENDING` returns HTTP 409 Conflict (or 404 "not found"), not 202.

19. **Error Logging:** Cleanup failures are logged with householdId and error; personal data or household names are not logged.

20. **Endpoint Response Format:** HTTP 202 response body is empty or minimal; no unnecessary metadata returned.

## Out of Scope

- UI implementation for Delete button, confirmation modal, or recovery interface (frontend was already implemented in a prior phase)
- Recovery endpoint implementation (will be a separate phase if approved)
- Account-level deletion or user profile deletion (separate feature)
- Personal data export during deletion window (separate feature)
- Notification/email to members when household deletion is initiated (messaging layer design pending)
- DynamoDB Global Secondary Index cleanup or cost optimization (assumed GSI1 and GSI2 remain unchanged)
- S3 lifecycle policies or Glacier transitions (deletion is explicit, not time-based archival)
- Deployment to production AWS accounts (local testing and validation only)
- Changes to Cognito, API Gateway, CloudFormation templates, or Lambda layer configurations beyond code and IAM role additions

## Assumptions

1. The existing household and membership model, HTTP endpoint patterns, service/repository architecture, and DynamoDB key schema are stable and do not require refactoring for this feature.

2. EventBridge and Lambda cleanup infrastructure can be provisioned in the existing CloudFormation template (`api.yaml` or a new `cleanup.yaml` file).

3. The user requesting deletion is the authenticated Cognito subject and can be derived from the JWT claim; no additional user identity verification is required.

4. DynamoDB is not versioning-enabled in the current deployment; if versioning is added later, cleanup must handle multiple object versions.

5. 30 days is measured as 30 × 24 × 60 × 60 seconds = 2,592,000 seconds from `deletionRequestedAt`.

6. Lambda timeout is sufficient to process and delete all associated records for a single household in one invocation (up to hundreds of records); if a household has thousands of records, the design should be revisited.

7. EventBridge rule frequency (1 hour) is a reasonable balance between cleanup latency and cost; can be adjusted post-launch based on monitoring.

8. S3 bucket policy and CloudFront configuration remain unchanged; no S3 event notifications or versioning are required for cleanup.

9. The base table does not use DynamoDB Streams or Lambda triggers for record changes; cleanup is purely scheduled, not event-driven.

10. Test data isolation is achieved by using unique household IDs for test cases; the Test and Cousins households are not used for deletion tests (verified by test setup).

11. Logging is done via `console.log()` or CloudWatch; structured logging format is acceptable (JSON objects with explicit field keys).

12. The 202 Accepted response pattern is acceptable to the frontend; no long-polling or callback mechanism is required.

---

**Assumptions noted for design review:**
- Recovery endpoint signature and authorization model (can the original requester only recover, or any Owner?)
- Tombstone retention policy (keep deleted records for audit, or delete completely?)
- Partial failure strategy for large households (should Lambda retry on timeout, or is eventual consistency acceptable?)
