# Code Review Checklist: Household Deletion Lifecycle

**Branch:** `feat/household-deletion-backend` (commit `8dbe4b4`)  
**Status:** Awaiting code review  
**Critical Issues:** 2 (response body, test coverage)  
**Low Issues:** 2 (test encoding, documentation)  

---

## Files to Review (Priority Order)

### 1. HIGHEST PRIORITY: `api/src/dynamoRepository.ts`

**What Changed:** New `markHouseholdDeletionPending()` method (~60 lines)

**Review Checklist:**
- [ ] Transactional update uses correct `TransactWriteItems` syntax
- [ ] Conditional check prevents double-deletion: `attribute_exists(PK) AND status = "ACTIVE"`
- [ ] 30-day calculation correct: `Date.parse(now) + 30 * 24 * 60 * 60 * 1000`
- [ ] Sparse GSI marker set: `DeletionExpiryMarker = "PENDING_DELETION"`
- [ ] ConditionalCheckFailedException caught and mapped to HTTP 409
- [ ] All 6 deletion fields set atomically: deletionRequestedAt, deletionExpiresAt, deletionRequestedBy, DeletionExpiryMarker, updatedAt, status
- [ ] `householdFromItem()` updated to map deletion fields with proper type casting
- [ ] No N+1 queries or unnecessary roundtrips

**Security Concerns:**
- [ ] Idempotency: Second call with same household throws 409 (safe retry)
- [ ] No data leakage in error messages
- [ ] Household ID validated before use

---

### 2. HIGHEST PRIORITY: `api/src/cleanup.ts`

**What Changed:** New Lambda handler (249 lines)

**Review Checklist:**

**Handler Structure:**
- [ ] Invoked by EventBridge with correct event structure
- [ ] Queries sparse GSI `DeletionPendingHouseholdsIndex` correctly
- [ ] Pagination loop: handles `LastEvaluatedKey` and continues through all pages
- [ ] Soft limit: processes up to 500 households per invocation (timeout-safe)

**Phase 1 (DynamoDB Query):**
- [ ] Base table query: PK = `HOUSEHOLD#<householdId>`
- [ ] GSI1 query: `GSI1PK = HOUSEHOLD#<householdId>` for all dependent records
- [ ] Proper error handling for query failures

**Phase 3 (DynamoDB Delete):**
- [ ] Batch size respected: 25 items per `BatchWriteItem` request
- [ ] Pagination through all batches
- [ ] Unprocessed items handled and retried
- [ ] `DeletionCleanupPhase` updated to `"DYNAMODB_CLEANED"`

**Phase 5 (S3 Delete):**
- [ ] Prefix pattern: `documents/<householdId>/` correctly formatted
- [ ] Batch size respected: 1000 objects per `DeleteObjects` request
- [ ] Pagination through all pages
- [ ] 404 (not found) handled gracefully (idempotent)
- [ ] 403 (access denied) logged and skipped (manual intervention flag)
- [ ] `DeletionCleanupPhase` updated to `"S3_CLEANED"`

**Phase 6 (Completion):**
- [ ] Household marked: status = `"DELETED"`, deletedAt = now
- [ ] Sparse GSI marker removed: `DeletionExpiryMarker` REMOVE
- [ ] `DeletionCleanupPhase` updated to `"COMPLETED"`

**Idempotency:**
- [ ] Re-entry at each phase skips prior phases (safe if crash/timeout)
- [ ] No duplicate deletions possible
- [ ] State machine transitions correct

**Error Handling:**
- [ ] Timeouts: logged, cleanup loop exits, retryable
- [ ] Batch failures: logged, household skipped, retryable
- [ ] S3 failures: appropriate action per error type
- [ ] Partial failures: logged, treated as partial success

**Logging & Monitoring:**
- [ ] All operations logged (action, householdId, phase, counts)
- [ ] Errors logged with context
- [ ] JSON format for CloudWatch parsing

**Household Isolation:**
- [ ] All queries scoped to specific householdId
- [ ] No cross-household data access possible

---

### 3. CRITICAL ISSUE: `api/src/http.ts`

**What Changed:** New DELETE route handler

**Current Issue:** HTTP 202 response returns empty body; design specifies metadata

**Review Checklist:**
- [ ] Route matches: DELETE `/v1/households/{householdId}`
- [ ] Format validation correct: `parseId()`, `parseName()`, `parseConfirmation()`
- [ ] Returns HTTP 202 on success
- [ ] **ISSUE:** Response body is empty (should include deletion metadata)
- [ ] Error cases delegated to service (authorization, state)

**Required Fix:**
```typescript
// CURRENT (INCORRECT):
return { statusCode: 202 };

// REQUIRED (FROM DESIGN):
const deletion = await service.deleteHousehold(...);
return { 
  statusCode: 202,
  body: deletion  // { householdId, deletionRequestedAt, deletionExpiresAt, message }
};
```

**Security Review:**
- [ ] Authorization check delegated (not duplicated)
- [ ] Error responses don't leak household state
- [ ] Name validation is case-sensitive (confirmed expected match)

---

### 4. HIGH PRIORITY: `api/src/householdService.ts`

**What Changed:** New `deleteHousehold()` method

**Current Issue:** Return type is `void`; design specifies deletion metadata return

**Review Checklist:**
- [ ] Authorization: calls `authoriseHousehold(..., "OWNER")`
- [ ] State validation: checks household.status === "ACTIVE"
- [ ] Name confirmation: exact case-sensitive match
- [ ] Error handling: re-throws HTTP 409 for state conflicts
- [ ] **ISSUE:** Return type is `Promise<void>` (should return deletion object)
- [ ] Delegates to repository for transactional marking

**Required Fix:**
```typescript
// CURRENT (INCORRECT):
async deleteHousehold(principal: Principal, householdId: string, householdName: string): Promise<void>

// REQUIRED (FROM DESIGN):
async deleteHousehold(...): Promise<{
  householdId: string;
  deletionRequestedAt: string;
  deletionExpiresAt: string;
  message: string;
}>
```

**Security Review:**
- [ ] No data leakage in error messages
- [ ] Name confirmation prevents accidental deletion
- [ ] Authorization enforced for OWNER role only

---

### 5. MEDIUM PRIORITY: `api/src/types.ts`

**What Changed:** Added `DELETED` status and 6 deletion fields

**Review Checklist:**
- [ ] `HouseholdStatus` union: `"ACTIVE" | "DELETION_PENDING" | "DELETED"`
- [ ] New optional fields on `Household` interface:
  - [ ] `deletionRequestedAt?: string` (ISO 8601)
  - [ ] `deletionExpiresAt?: string` (ISO 8601)
  - [ ] `deletionRequestedBy?: string` (principal.sub)
  - [ ] `deletedAt?: string` (ISO 8601)
  - [ ] `DeletionExpiryMarker?: string` (sparse GSI key)
  - [ ] `DeletionCleanupPhase?: "STARTED" | "DYNAMODB_CLEANED" | "S3_CLEANED" | "COMPLETED"`
- [ ] All fields properly optional (not null-coalesced)
- [ ] Type union uses string literals (not enums) for consistency

**Compatibility Review:**
- [ ] Existing code that assumes `Household.status = "ACTIVE"` unchanged
- [ ] Optional fields don't break deserialization
- [ ] No breaking changes to existing types

---

### 6. MEDIUM PRIORITY: `infrastructure/data.yaml`

**What Changed:** New sparse GSI

**Review Checklist:**
- [ ] Attributes added: `DeletionExpiryMarker` (String), `deletionExpiresAt` (String)
- [ ] GSI name: `DeletionPendingHouseholdsIndex`
- [ ] Hash key: `DeletionExpiryMarker`
- [ ] Range key: `deletionExpiresAt`
- [ ] Projection: `KEYS_ONLY` (minimal size)
- [ ] No provisioned throughput (on-demand table)
- [ ] Template syntax valid (YAML)

**Infrastructure Review:**
- [ ] Non-disruptive update (table remains available during update)
- [ ] Sparse behavior assumption correct (AWS DynamoDB docs)
- [ ] No impact to existing queries or indexes

---

### 7. MEDIUM PRIORITY: `infrastructure/api.yaml`

**What Changed:** Cleanup Lambda + EventBridge + IAM + DLQ

**Review Checklist:**

**Lambda Function:**
- [ ] Runtime: nodejs26.x (matches project)
- [ ] Handler: `dist/cleanup.handler` (correct path)
- [ ] Memory: 512MB (adequate for cleanup)
- [ ] Timeout: 900 seconds (15 minutes, timeout-safe)
- [ ] Environment variables: `DYNAMODB_TABLE_NAME`, `DOCUMENTS_BUCKET_NAME`

**EventBridge Rule:**
- [ ] Schedule: `rate(1 hour)` (hourly trigger)
- [ ] Target: CleanupFunction
- [ ] Retry: 2 attempts, max age 1 hour
- [ ] DeadLetterQueue: CleanupDLQ (failure handling)

**IAM Role (CleanupExecutionRole):**
- [ ] No wildcards in resource ARNs (except logs)
- [ ] DynamoDB permissions: Query, GetItem, BatchGetItem, UpdateItem (table + all indexes)
- [ ] S3 permissions: ListBucket (prefix condition), GetObject, DeleteObject
- [ ] CloudWatch Logs: CreateLogStream, PutLogEvents
- [ ] Principle of least privilege observed

**Security Review:**
- [ ] S3 prefix condition restricts to `documents/*` only
- [ ] No cross-table DynamoDB access
- [ ] No credential exposure in environment variables

---

### 8. LOW PRIORITY: `api/src/validation.ts`

**What Changed:** New `parseConfirmation()` function

**Review Checklist:**
- [ ] Function signature: `(value: unknown): boolean`
- [ ] Strict check: `if (value !== true)` (rejects strings, numbers, null, false)
- [ ] Error response: HTTP 400 with field error
- [ ] Error message: "You must acknowledge this action to continue."
- [ ] Pattern matches existing validation helpers (consistent)

**Testing:** Needs unit tests (currently 0 tests)

---

### 9. LOW PRIORITY: `api/src/repository.ts`

**What Changed:** New interface method `markHouseholdDeletionPending()`

**Review Checklist:**
- [ ] JSDoc complete: parameters, return, throws documented
- [ ] Signature: `(principal, householdId, now): Promise<void>`
- [ ] Throws documented: HTTP 409 on conflict

---

### 10. LOW PRIORITY: `api/test/memoryRepository.ts`

**What Changed:** Added test stub for `markHouseholdDeletionPending()`

**Review Checklist:**
- [ ] Stub method added (supports test suite)
- [ ] Implements interface contract

**Testing:** Method not tested (no deletion tests exist)

---

## Testing Review

### CRITICAL GAP: Zero Deletion Test Coverage

**Current Status:** No tests added for deletion functionality

**Missing Test Files (Items 11-13 from plan, not implemented):**

1. **`api/test/validation.test.ts`**
   - [ ] `parseConfirmation(true)` → true
   - [ ] `parseConfirmation("true")` → HTTP 400
   - [ ] `parseConfirmation(1)` → HTTP 400
   - [ ] `parseConfirmation(false)` → HTTP 400
   - [ ] `parseConfirmation(null)` → HTTP 400
   - [ ] `parseConfirmation(undefined)` → HTTP 400

2. **`api/test/householdService.test.ts`**
   - [ ] Non-owner DELETE → HTTP 403
   - [ ] DELETE ACTIVE household → succeeds
   - [ ] DELETE DELETION_PENDING household → HTTP 404
   - [ ] Name mismatch → HTTP 400
   - [ ] Exact name match (case-sensitive) → succeeds
   - [ ] Service delegates to repository

3. **`api/test/household-deletion.integration.test.ts`**
   - [ ] End-to-end: DELETE → HTTP 202 → GET returns 404
   - [ ] Cleanup simulation: GSI query → batch delete → verify DELETED
   - [ ] Household isolation: Household A deletion doesn't affect B
   - [ ] Idempotency: cleanup rerun produces same result
   - [ ] Cleanup phases: each phase skipped on retry

**Recommendation:** Implement these tests before merging to main branch.

### Pre-existing Test Issue

**File:** `api/test/http.integration.test.ts`  
**Issue:** Binary encoding error prevents test execution  
**Impact:** `npm test` doesn't complete  
**Resolution:** Regenerate or re-encode file (outside scope of deletion implementation)

---

## Security Review Checklist

- [ ] No production data modified (Test/Cousins households untouched)
- [ ] Household isolation enforced (all queries scoped to householdId)
- [ ] No cross-household data access possible
- [ ] Authorization checks in place (OWNER required)
- [ ] Sparse GSI prevents full table scans
- [ ] Batch limits prevent Lambda timeout
- [ ] IAM role principle of least privilege
- [ ] No credentials in environment variables
- [ ] Error messages don't leak household state
- [ ] Transactional marking prevents inconsistency

---

## Production Readiness Checklist

- [ ] All deletion tests written and passing (MISSING)
- [ ] Code review complete (PENDING)
- [ ] HTTP 202 response body fixed (MISSING)
- [ ] Service return type fixed (MISSING)
- [ ] Pre-existing test encoding issue resolved
- [ ] Integration test with real households (TO DO)
- [ ] Cleanup Lambda manual test (TO DO)
- [ ] CloudWatch monitoring verified (TO DO)
- [ ] Cost implications approved (estimated ~$0.25/month)
- [ ] Deployment runbook written

---

## Decision Points for Reviewer

**MUST FIX before merge:**
1. HTTP 202 response body — currently empty, design requires metadata
2. Service return type — currently void, design requires deletion object

**SHOULD FIX before merge:**
3. Add deletion test coverage (Items 11-13 from plan)
4. Resolve pre-existing test encoding issue

**CAN DEFER to future work:**
5. Recovery endpoint (design complete, implementation deferred)
6. Manual cleanup Lambda testing (can test in dev before production)

---

**Review Status:** Awaiting code review  
**Branch:** `feat/household-deletion-backend` (commit `8dbe4b4`)  
**No AWS changes deployed** ✅
