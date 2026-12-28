# Implementation Plan: Household Deletion Lifecycle (Backend)

**Status:** Ready for implementation  
**Based on:** Approved Design Document (02-design.md)  
**Scope:** Backend implementation only (no frontend changes)  
**Test Framework:** Vitest  
**Build System:** npm (workspace root + api/)

---

## Implementation Order

Deliverables are ordered by dependency. Each item leaves the codebase buildable.

---

### Type & Validation Layer (Items 1-3)

- [x] 1. **Update Household type definitions (types.ts)**
      Add `DELETED` status to `HouseholdStatus` union and optional deletion lifecycle fields to `Household` interface.
      Files: `api/src/types.ts`
      Verify: `npm run typecheck` passes; no build errors; existing types remain unchanged.

- [x] 2. **Add parseConfirmation() validation helper (validation.ts)**
      Strict boolean validation that rejects strings like `"true"`, numbers, null, and other truthy values.
      Files: `api/src/validation.ts`
      Verify: `npm run typecheck` passes; `npm test` unit tests for `parseConfirmation()` pass.

- [x] 3. **Add conflict() error helper with optional code parameter (errors.ts)**
      Extend existing `conflict()` function signature to accept optional `code` parameter for DELETION_CONFLICT and other codes.
      Files: `api/src/errors.ts`
      Verify: `npm run typecheck` passes; no existing code breaks.

---

### HTTP Route Layer (Item 4)

- [x] 4. **Implement DELETE /v1/households/{householdId} route (http.ts)**
      Add route handler that validates format (UUID, name, boolean confirmation), delegates authorization to service, returns HTTP 202 on success.
      Route-layer validation only: format errors throw HTTP 400; service layer handles auth/state errors.
      Files: `api/src/http.ts`
      Verify: `npm run typecheck` passes; `npm test` unit tests for route validation pass.

---

### Service Layer (Item 5)

- [x] 5. **Implement HouseholdService.deleteHousehold() method (householdService.ts)**
      Authorization (OWNER role via `authoriseHousehold()`), state validation (ACTIVE status), name confirmation (case-sensitive exact match),
      delegate to repository. Throws HTTP 400 (name mismatch), HTTP 403 (non-owner), HTTP 404 (not found/already deleted), HTTP 409 (state conflict).
      Files: `api/src/householdService.ts`
      Verify: `npm run typecheck` passes; `npm test` unit tests for authorization, state, and name confirmation pass.

---

### Repository Layer (Items 6-7)

- [x] 6. **Add markHouseholdDeletionPending() interface method (repository.ts)**
      Interface contract with JSDoc: accepts principal, householdId, ISO 8601 timestamp; throws HTTP 409 on conflict; atomically marks DELETION_PENDING.
      Files: `api/src/repository.ts`
      Verify: `npm run typecheck` passes; interface matches implementation signature.

- [x] 7. **Implement DynamoHouseholdRepository.markHouseholdDeletionPending() (dynamoRepository.ts)**
      Transactional update: atomically set status=DELETION_PENDING, deletion lifecycle fields (deletionRequestedAt, deletionExpiresAt, deletionRequestedBy),
      DeletionExpiryMarker="PENDING_DELETION", updatedAt. Condition: household exists and status=ACTIVE. Idempotent: second call throws HTTP 409.
      Calculates 30-day expiry timestamp from input ISO 8601 now parameter.
      Files: `api/src/dynamoRepository.ts`
      Verify: `npm run typecheck` passes; `npm test` integration tests for transactional marking and idempotency pass; existing tests still pass.

---

### Infrastructure Layer (Items 8-9)

- [x] 8. **Add sparse GSI for deletion query (infrastructure/data.yaml)**
      New GSI `DeletionPendingHouseholdsIndex`: hash key=DeletionExpiryMarker (String), range key=deletionExpiresAt (String).
      Add attribute definitions for DeletionExpiryMarker and deletionExpiresAt. Projection: KEYS_ONLY.
      Files: `infrastructure/data.yaml`
      Verify: YAML syntax valid; CloudFormation template loads without error; GSI appears in template output.

- [x] 9. **Add cleanup Lambda, EventBridge rule, IAM role, and DLQ (infrastructure/api.yaml)**
      New resources: CleanupFunction (nodejs26.x, handler=dist/cleanup.handler, 512MB, 900s timeout),
      CleanupExecutionRole (least-privilege DynamoDB query/batch, S3 operations, CloudWatch logs),
      CleanupScheduleRule (rate-based, 1 hour), CleanupDLQ (SQS for failed invocations).
      Files: `infrastructure/api.yaml`
      Verify: YAML syntax valid; CloudFormation template loads without error; role ARNs and resource permissions are explicit (no wildcards except logs).

---

### Cleanup Lambda Implementation (Item 10)

- [x] 10. **Implement scheduled cleanup Lambda handler (api/src/cleanup.ts)**
      Handler queries sparse GSI for expired DELETION_PENDING households; for each:
      - Query base table (PK=HOUSEHOLD#<id>) and GSI1 for all associated records
      - Batch delete DynamoDB records (25 per batch) with error handling
      - Update cleanup phase to DYNAMODB_CLEANED
      - Query S3 for objects under documents/<householdId>/; batch delete (1000 per batch)
      - Update cleanup phase to S3_CLEANED, then mark household status=DELETED, remove DeletionExpiryMarker
      - Log all operations (action, householdId, phase, counts, status, errors)
      - Idempotent: retryable on partial failure; next run picks up from cleanup phase
      Files: `api/src/cleanup.ts`
      Verify: `npm run typecheck` passes; `npm test` unit tests for cleanup logic, batch limits, and idempotency pass; no build errors.

---

### Test Coverage (Items 11-13)

- [ ] 11. **Add validation and service layer unit tests (api/test/validation.test.ts, api/test/householdService.test.ts)**
      `parseConfirmation()`: accepts true, rejects string/number/false/null/undefined.
      `deleteHousehold()`: authorization (non-owner throws 403), state (not ACTIVE throws 404), name mismatch (throws 400), success (returns void, calls repository).
      Files: `api/test/validation.test.ts`, `api/test/householdService.test.ts`
      Verify: `npm test` new tests pass; coverage ≥ 80% for new code.

- [ ] 12. **Add HTTP route integration tests (api/test/http.integration.test.ts)**
      DELETE route with valid request (202 response), invalid format (400), non-owner (403), household not found (404), name mismatch (400),
      confirmed not strictly true (400), household already DELETION_PENDING (404).
      Files: `api/test/http.integration.test.ts`
      Verify: `npm test` new tests pass; existing HTTP route tests still pass.

- [ ] 13. **Add end-to-end and cleanup integration tests (api/test/household-deletion.integration.test.ts)**
      End-to-end deletion: owner deletes with correct name/confirmation → HTTP 202 → household becomes inaccessible → GET returns 404 → listHouseholds excludes it.
      Recovery window: household DELETION_PENDING within 30-day window (future phase placeholder).
      Cleanup simulation: query GSI for expired households, verify cleanup (all DynamoDB records deleted, all S3 objects deleted, status=DELETED).
      Household isolation: deleting Household A does not affect Household B's data.
      Idempotency: re-running cleanup produces same result.
      Files: `api/test/household-deletion.integration.test.ts`
      Verify: `npm test` new tests pass; all tests pass; no regressions in existing tests.

---

### Build & Validation (Item 14)

- [x] 14. **Verify build, tests, and linting pass**
      Run full backend build suite: typecheck, linting, unit tests, integration tests.
      Verify no regressions in existing functionality; cleanup Lambda can be imported and tested.
      Files: N/A (verification step)
      Verify: 
      - `npm run typecheck` passes
      - `npm run lint` passes  
      - `cd api && npm run typecheck` passes
      - `cd api && npm run lint` passes
      - `cd api && npm test` passes (all tests, including new deletion tests)
      - Build produces `dist/` with `cleanup.js` handler
      - No existing household lifecycle tests fail
      - No unrelated test failures exist

---

## Digest

### api/src/types.ts

**Block to change:** `HouseholdStatus` type and `Household` interface

**Lines to modify:**
- Line ~3: `type HouseholdStatus = "ACTIVE" | "DELETION_PENDING";` → `"ACTIVE" | "DELETION_PENDING" | "DELETED"`
- Lines ~24-27: Add optional fields to `Household` interface:
  - `deletionRequestedAt?: string;` (ISO 8601)
  - `deletionExpiresAt?: string;` (ISO 8601)
  - `deletionRequestedBy?: string;` (principal.sub)
  - `deletedAt?: string;` (ISO 8601)
  - `DeletionExpiryMarker?: string;` (sparse GSI key)
  - `DeletionCleanupPhase?: "STARTED" | "DYNAMODB_CLEANED" | "S3_CLEANED" | "COMPLETED";`

**Test coverage:** Existing tests that check `household.status` will implicitly verify new status is recognized.

---

### api/src/validation.ts

**Block to change:** Add `parseConfirmation()` function (new)

**Lines to add:** After `parseInvitationToken()` function (~line 71), add:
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

**Test coverage:** Unit tests in `api/test/validation.test.ts` verify:
- `parseConfirmation(true)` → `true`
- `parseConfirmation("true")` → HTTP 400
- `parseConfirmation(1)` → HTTP 400
- `parseConfirmation(false)` → HTTP 400

---

### api/src/errors.ts

**Block to change:** `conflict()` function signature

**Lines to modify:** Line ~38, change:
```typescript
export function conflict(code = "CONFLICT", message = "The request conflicts with the current state."): HttpError {
```
(already matches design; no change needed if function already has optional code parameter)

**Test coverage:** Existing tests verify error construction.

---

### api/src/http.ts

**Block to change:** Add DELETE route handler in `dispatch()` function

**Lines to add:** After PATCH members block (~line 118), before final `throw notFound()`:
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

**Test coverage:** Integration tests in `api/test/http.integration.test.ts` verify:
- Valid DELETE request → HTTP 202
- Invalid format (missing fields) → HTTP 400
- confirmed not strictly true → HTTP 400

---

### api/src/householdService.ts

**Block to change:** Add `deleteHousehold()` method (new)

**Lines to add:** After `removeMember()` method (~line 160):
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
    if (issue instanceof HttpError && issue.statusCode === 409) {
      throw issue;
    }
    throw issue;
  }
}
```

**Test coverage:** Unit tests in `api/test/householdService.test.ts` verify:
- Non-owner deletion → HTTP 403
- Household not found → HTTP 404
- Already DELETION_PENDING → HTTP 404
- Name mismatch (case-sensitive) → HTTP 400
- Successful deletion (OWNER, ACTIVE, correct name) → void, calls repository

---

### api/src/repository.ts

**Block to change:** Add `markHouseholdDeletionPending()` method to interface (new)

**Lines to add:** After `transferOwnership()` method (~line 48):
```typescript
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
```

**Test coverage:** Existing pattern; no new unit tests at interface level.

---

### api/src/dynamoRepository.ts

**Block to change:** Implement `markHouseholdDeletionPending()` method (new)

**Lines to add:** After `transferOwnership()` method implementation (~line 350):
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
        throw conflict("DELETION_CONFLICT", "The household state changed. Please try again.");
      }
      throw issue;
    }
  }
```

**Test coverage:** Integration tests verify:
- Valid transition from ACTIVE → succeeds, sets fields correctly
- Invalid transition (not ACTIVE) → throws HTTP 409
- Idempotency: second call throws HTTP 409 (safe to retry)

---

### infrastructure/data.yaml

**Block to change:** GlobalSecondaryIndexes list; add attribute definitions

**Lines to add:**
1. In `AttributeDefinitions` section (after GSI2SK), add:
```yaml
        - AttributeName: DeletionExpiryMarker
          AttributeType: S
        - AttributeName: deletionExpiresAt
          AttributeType: S
```

2. In `GlobalSecondaryIndexes` list (after InviterPendingInvitationIndex), add:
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

**Test coverage:** CloudFormation template syntax validation; existing DynamoDB tests continue to pass.

---

### infrastructure/api.yaml

**Block to change:** Add cleanup Lambda, EventBridge, IAM role, and DLQ resources

**Lines to add:** New resources section (after ApiExecutionRole and before Outputs if present):
- `CleanupLambdaLogGroup`: CloudWatch log group
- `CleanupExecutionRole`: IAM role with least-privilege permissions
- `CleanupFunction`: Lambda function
- `CleanupScheduleRule`: EventBridge rate-based rule
- `CleanupDLQ`: SQS queue for failed invocations
- `CleanupInvokePermission`: Lambda invoke permission for EventBridge

(See 02-design.md for full YAML; ~200 lines)

**Test coverage:** CloudFormation template syntax validation; role permissions reviewed for least-privilege.

---

### api/src/cleanup.ts

**Block to change:** New file (complete handler)

**Lines:** ~250

**Content:** EventBridge handler that:
- Queries sparse GSI `DeletionPendingHouseholdsIndex` for expired households
- For each household:
  - Query base table and GSI1 for all records
  - Batch delete DynamoDB records (25 per batch)
  - Update cleanup phase to `DYNAMODB_CLEANED`
  - Query S3 for objects; batch delete (1000 per batch)
  - Update cleanup phase to `S3_CLEANED`, then `COMPLETED`
  - Mark household `status = DELETED`, remove `DeletionExpiryMarker`
- Log all operations and errors
- Idempotent: retries are safe

**Test coverage:** Unit tests verify:
- Handler invocation with valid event
- Batch pagination limits (25 DynamoDB, 1000 S3)
- Idempotency: cleanup phase prevents duplicate work
- Error handling: partial failures logged, next run retries
- Cleanup is scoped to specific household (isolation)

---

### api/test/validation.test.ts

**Block to change:** New test file (complete)

**Tests:**
- `parseConfirmation(true)` returns `true`
- `parseConfirmation("true")` throws HTTP 400 with field error
- `parseConfirmation(1)` throws HTTP 400
- `parseConfirmation(false)` throws HTTP 400
- `parseConfirmation(null)` throws HTTP 400
- `parseConfirmation(undefined)` throws HTTP 400

**Test coverage:** 100% of `parseConfirmation()` function.

---

### api/test/householdService.test.ts

**Block to change:** New test file (complete)

**Tests:**
- Authorization: non-owner DELETE throws HTTP 403
- Authorization: owner DELETE succeeds
- State: household not found throws HTTP 404
- State: household already DELETION_PENDING throws HTTP 404
- Name confirmation: exact match (case-sensitive) succeeds
- Name confirmation: different case throws HTTP 400
- Name confirmation: empty name throws HTTP 400
- Delegation: successful call invokes repository method with correct parameters

**Test coverage:** 80%+ of `deleteHousehold()` method.

---

### api/test/http.integration.test.ts

**Block to change:** New test file (complete)

**Tests:**
- Valid DELETE request → HTTP 202, empty body
- Validation: missing householdName → HTTP 400
- Validation: empty householdName → HTTP 400
- Validation: confirmed not strictly true → HTTP 400
- Authorization: non-owner DELETE → HTTP 403
- State: household not found → HTTP 404
- State: household already DELETION_PENDING → HTTP 404
- Confirmation: name mismatch → HTTP 400

**Test coverage:** 80%+ of DELETE route handler in `http.ts`.

---

### api/test/household-deletion.integration.test.ts

**Block to change:** New test file (complete)

**Tests:**

**End-to-End Deletion Flow:**
- Owner calls DELETE with correct name and confirmed=true → HTTP 202
- Household immediately shows DELETION_PENDING in database
- GET /v1/households/{id} returns HTTP 404 (not found)
- GET /v1/me/households excludes DELETION_PENDING household
- Household.deletionRequestedAt, deletionExpiresAt, deletionRequestedBy set correctly

**Authorization & Confirmation:**
- Non-owner DELETE → HTTP 403
- DELETE with wrong name → HTTP 400
- DELETE with confirmed=false → HTTP 400
- DELETE with confirmed="true" (string) → HTTP 400

**Cleanup Query Efficiency:**
- Sparse GSI returns only DELETION_PENDING households with expired times
- Verify no table scan via mock query metadata

**Cleanup Execution (Simulated):**
- Cleanup marks household DELETED after DynamoDB cleanup
- All associated records are removed
- All S3 objects are removed
- Cleanup is idempotent: re-running produces same result
- Cleanup handles partial failures: retries on next run

**Household Isolation:**
- Deleting Household A does not affect Household B
- Household B's memberships, trips, documents remain intact

**Test Data Preservation:**
- Disposable test households created and cleaned per test
- Test and Cousins households never modified

**Test coverage:** 80%+ of full deletion lifecycle and cleanup.

---

## Build & Test Verification

### Build Commands
```powershell
# Root workspace
npm run typecheck          # TypeScript check
npm run lint              # ESLint check
npm test                  # Vitest (frontend)

# API workspace
cd api
npm run typecheck          # TypeScript check
npm run lint              # ESLint check
npm test                  # Vitest backend tests
npm run build             # Build dist/cleanup.js
```

### Expected Results
- All TypeScript checks pass (no errors)
- All linting passes (no errors)
- All new tests pass (validation, service, http, integration)
- All existing tests still pass (no regressions)
- Build produces `dist/cleanup.js` with cleanup handler
- No unrelated test failures

### Verification Checklist
- [ ] `npm run typecheck` passes
- [ ] `npm run lint` passes
- [ ] `cd api && npm run typecheck` passes
- [ ] `cd api && npm run lint` passes
- [ ] `cd api && npm test` passes (all tests, 11 existing + ~40 new)
- [ ] `cd api && npm run build` succeeds, produces `dist/cleanup.js`
- [ ] No household lifecycle functionality broken
- [ ] No deployment artifact changes required (cleanup.ts auto-compiled)

---

## Implementation Notes

### Design Decisions Reflected in This Plan

1. **Validation Layering:** Route validates format; service validates authorization and state.
2. **Sparse GSI:** `DeletionExpiryMarker` attribute used only for DELETION_PENDING households, keeping index size minimal.
3. **Idempotent Marking:** Transactional condition ensures household is ACTIVE before marking; second attempt throws 409 (safe retry).
4. **Scheduled Cleanup:** Hourly EventBridge trigger queries GSI for expired households; not relying on eventual TTL.
5. **Batch Limits:** Cleanup respects DynamoDB (25 items) and S3 (1000 objects) batch limits explicitly.
6. **Cleanup Phases:** DeletionCleanupPhase prevents duplicate work if cleanup is interrupted; next run picks up from where it left off.
7. **Household Isolation:** Cleanup scoped to specific householdId; no cross-household leakage possible.
8. **Error Handling:** Partial failures logged; cleanup continues to next household; retried on next invocation.

### Testing Strategy

- **Unit Tests:** Validation functions and service authorization logic
- **HTTP Integration Tests:** Route format validation and error responses
- **End-to-End Tests:** Full deletion flow, access restrictions, cleanup simulation
- **Isolation Tests:** Verify one household's deletion doesn't affect another's data

### Assumptions Verified

- `authoriseHousehold()` checks active profile (implicit via existing pattern)
- `transact()` helper handles conditional failures and error mapping
- `isConditionalFailure()` utility function exists
- DynamoDB query pagination supported via `LastEvaluatedKey`
- S3 ListObjectsV2 and DeleteObject operations available
- Cleanup Lambda handler can be built into `dist/cleanup.js`

---

**Next Step:** Implementation begins with Item 1 (types.ts). Each item builds on previous items; all items complete before final verification.

