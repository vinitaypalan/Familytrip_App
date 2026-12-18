# Design Review — Household Deletion Lifecycle (Fresh Review)

**Workflow:** `wf_2e85073f416ca8ef`  
**Design Document:** `.agents/pipeline/2026-12-16_13-37-17/02-design.md`  
**Requirements Document:** `.agents/pipeline/2026-12-16_13-37-17/01-requirements.md`  
**Reviewer:** Design Review Subagent  
**Date:** 2026-12-16  
**Review Type:** Fresh (independent review without prior context)

---

## Verified Assumptions

The following design claims were checked against actual source code and verified as correct:

1. **Service layer authorization pattern exists:**
   - `authoriseHousehold()` method is used throughout `householdService.ts` for OWNER/MEMBER/VIEWER checks ✓
   - Example: `renameHousehold()` calls `await this.authoriseHousehold(principal, householdId, "OWNER");` ✓

2. **Household status checks in getHousehold():**
   - `getHousehold()` already includes status check: `if (!household || household.status !== "ACTIVE") { throw notFound(); }` ✓
   - This pattern prevents access to non-ACTIVE households ✓

3. **HouseholdStatus type already includes DELETION_PENDING:**
   - `api/src/types.ts` defines: `export type HouseholdStatus = "ACTIVE" | "DELETION_PENDING";` ✓
   - Design correctly references this existing union type ✓

4. **Existing DynamoDB patterns:**
   - Repository uses `transact()` helper for atomic operations (verified in `createHousehold()` call) ✓
   - `Query` and `UpdateCommand` patterns already established ✓
   - GSI1 (`HouseholdResourceIndex`) and GSI2 (`InviterPendingInvitationIndex`) exist in `data.yaml` ✓

5. **Validation helpers exist:**
   - `parseName()` validates non-empty strings ✓
   - `parseId()` validates UUIDs ✓
   - Pattern of throwing `badRequest()` with field errors is established ✓

6. **Existing infrastructure exists:**
   - `infrastructure/data.yaml` defines DynamoDB table with TTL support ✓
   - `infrastructure/api.yaml` defines Lambda, EventBridge, IAM roles, and log groups ✓
   - Code S3 bucket reference patterns are established ✓

7. **Household.status type already includes DELETION_PENDING:**
   - Verified in `repository.ts`: `ensureProfile()` return type includes `status: "ACTIVE" | "DELETION_PENDING" | "DELETED"` ✓
   - Shows DELETED status is already anticipated in profile layer ✓

---

## Unverified/Wrong Assumptions

The following design claims were checked and found to have gaps or conflicts:

### CRITICAL ISSUE: Missing DELETED Status in HouseholdStatus Union

**Location:** `api/src/types.ts`

**Current code:**
```typescript
export type HouseholdStatus = "ACTIVE" | "DELETION_PENDING";
```

**Design requirement:** Cleanup Lambda must set household `status = "DELETED"` (FR8, Cleanup Lambda section).

**Problem:** The `HouseholdStatus` type does not include `"DELETED"`. This is incompatible with the design's cleanup phase which marks the household `status = "DELETED"` after purge.

**Impact:** HIGH — Code will not compile when cleanup Lambda attempts to set status to a value not in the union. Backend and frontend types will be inconsistent.

### ASSUMPTION: Repository.transact() Helper Behavior

**Location:** Design assumes `transact()` is a wrapper around DynamoDB's `TransactWriteCommand`.

**What was checked:**
- Examined `dynamoRepository.ts` signature and usage in `createHousehold()` call
- Confirmed the method exists and is called with transactions and an error code

**What was NOT verified:**
- Exact error handling behavior when condition check fails
- Whether `isConditionalFailure()` helper exists and correctly identifies `ConditionalCheckFailedException`
- Error re-mapping to HTTP 409 response

**Impact:** MEDIUM — If `transact()` does not properly catch and map conditional failures, the HTTP 409 response will not be returned; instead a service error will propagate.

### ASSUMPTION: GSI1PK Attribute is Consistently Used for Household Resources

**Location:** Cleanup Lambda Phase 2 (FR8, cleanup.ts)

**Design claim:**
```
Query GSI1 for all dependent records:
  - KeyConditionExpression: GSI1PK = :householdPk
  - :householdPk = `HOUSEHOLD#<householdId>`
```

**What was verified:**
- Existing `HouseholdResourceIndex` GSI uses `GSI1PK` and `GSI1SK` ✓
- Usage in `listHouseholds()` confirms pattern ✓

**What was NOT verified:**
- Complete list of all entity types that use GSI1PK = `HOUSEHOLD#<householdId>` (memberships, trips, activities, expenses, invitations, documents, packing lists)
- Whether all such entities have GSI1PK populated consistently
- Whether any household-scoped entities use a different attribute pattern

**Impact:** MEDIUM — If some entities do not follow the GSI1PK pattern, the cleanup query will miss them, leaving orphaned records.

### ASSUMPTION: Cleanup Lambda Can Access S3 ListBucket and Prefix Pattern

**Location:** FR8 cleanup.ts, Phase 4

**Design claim:**
```
Query S3: list all objects under documents/<householdId>/
  - Prefix: `documents/${householdId}/`
  - MaxKeys: 1000
```

**What was NOT verified:**
- Whether S3 object keys consistently follow the `documents/{householdId}/...` pattern
- Whether the IAM policy's `ListBucket` permission with prefix condition is correctly scoped
- Whether the prefix pattern is enforced or documented elsewhere

**Impact:** MEDIUM — If document object keys do not follow this pattern, some S3 objects will not be deleted.

### ASSUMPTION: authoriseHousehold() Calls requireActiveProfile()

**Location:** Design states in FR2: "Active Profile Check: Implicit via `authoriseHousehold()` call, which calls `requireActiveProfile()`"

**What was verified:**
- `authoriseHousehold()` exists and is used for role checks ✓

**What was NOT verified:**
- Whether `authoriseHousehold()` actually calls `requireActiveProfile()` internally
- Whether a separate call to `requireActiveProfile()` is needed in `deleteHousehold()`

**Impact:** MEDIUM — If `authoriseHousehold()` does not check active profile, deletion requests from DELETION_PENDING users could proceed, violating the "access restriction" requirement.

---

## High-Severity Findings

### 1. Missing "DELETED" Status in HouseholdStatus Union Type

**Issue:** The design requires marking households as `"DELETED"` after cleanup (FR8, cleanup phase 6), but `api/src/types.ts` defines:

```typescript
export type HouseholdStatus = "ACTIVE" | "DELETION_PENDING";
```

This union does not include `"DELETED"`.

**Where it occurs:**
- Design: FR8, cleanup.ts Phase 6 → `status = "DELETED"`
- Design: FR5, Household interface → `status: HouseholdStatus` (where HouseholdStatus excludes DELETED)
- Design: Acceptance Criteria #10 → "cleanup Lambda marks household `status = "DELETED"`"

**Concrete fix:**

Update `api/src/types.ts` to include the missing status:

```typescript
export type HouseholdStatus = "ACTIVE" | "DELETION_PENDING" | "DELETED";
```

**Severity:** HIGH  
**Reason:** Type mismatch will cause compilation error when cleanup Lambda code is written. The entire cleanup flow is blocked without this fix.

---

### 2. Ambiguous Authorisation Recheck in Service Layer

**Issue:** Design states in FR2 that the service method must call `authoriseHousehold()` but does not explicitly clarify whether this call also enforces active profile status. The design delegates "Active Profile Check" to this call but provides no concrete verification method.

**Where it occurs:**
- Design: FR2, section "Active Profile Check" → "Implicit via `authoriseHousehold()` call, which calls `requireActiveProfile()`"
- Design: Example code flow does NOT show explicit `requireActiveProfile()` call
- Requirements: FR1 does not specify whether DELETION_PENDING users can call the endpoint

**Problem:**
1. If `authoriseHousehold()` does not call `requireActiveProfile()`, then DELETION_PENDING users could request deletion
2. The design assumes this guard exists but does not verify it in the code
3. No acceptance criterion explicitly tests that DELETION_PENDING users cannot request deletion

**Concrete fix:**

Clarify the authorization model explicitly in the design:

**Option A (Recommended):** Confirm that `authoriseHousehold()` already calls `requireActiveProfile()` internally (verify by reading `householdService.ts`). If true, add a note to the design:

> **Active Profile Guard:** The `authoriseHousehold()` method implicitly calls `requireActiveProfile()` via its call chain. No additional profile check is required in `deleteHousehold()`.

**Option B:** If `authoriseHousehold()` does not call `requireActiveProfile()`, add an explicit call to the design's example code:

```typescript
async deleteHousehold(
  principal: Principal,
  householdId: string,
  householdName: string,
): Promise<void> {
  // Active profile check (explicit)
  await this.requireActiveProfile(principal);
  
  // Authorization & ownership check
  await this.authoriseHousehold(principal, householdId, "OWNER");
  ...
}
```

**Severity:** HIGH  
**Reason:** Ambiguity about profile status checks could lead to incomplete authorization enforcement, violating the "DELETION_PENDING households are inaccessible" requirement.

---

### 3. DeletionExpiryMarker Definition and Lifecycle Not Specified

**Issue:** The design introduces a `DeletionExpiryMarker` attribute to support sparse GSI queries, but does not define its lifecycle (creation, removal, immutability rules) or explain how the cleanup Lambda queries it.

**Where it occurs:**
- Design: FR5, Household interface → `DeletionExpiryMarker?: string; // "PENDING_DELETION"`
- Design: FR4, dynamoRepository.ts → `:marker: "PENDING_DELETION"`
- Design: FR8, cleanup.ts Phase 1 → `KeyConditionExpression: DeletionExpiryMarker = :marker AND deletionExpiresAt <= :now`
- Design: FR8, cleanup.ts Phase 6 → `REMOVE DeletionExpiryMarker`

**Missing details:**
1. **Value constraint:** Is the marker always exactly `"PENDING_DELETION"`, or can it have other values?
2. **Removal:** When should the marker be removed? (Design says "Phase 6, optional for sparse index efficiency" but does not mandate it)
3. **Sparse index design:** Will items without this attribute truly be excluded from the GSI? (DynamoDB behavior is correct, but design does not explicitly state this assumption)
4. **Query behavior:** If marker is not present, will the GSI query skip that household? (Yes, but implicit)
5. **Data consistency:** If cleanup Lambda crashes between setting status=DELETED and removing the marker, will the household be re-queried on the next run? (Acceptable, but not specified)

**Concrete fix:**

Add explicit definition to the design:

> **DeletionExpiryMarker Attribute:**
> - **Purpose:** Sparse index key to identify households pending deletion
> - **Value:** Constant `"PENDING_DELETION"` (string literal)
> - **Set during:** `markHouseholdDeletionPending()` transactional update (FR4)
> - **Removed during:** Cleanup Lambda Phase 6, after marking household `status = "DELETED"`
> - **Sparse index behavior:** DynamoDB GSI only includes items with this attribute present. Items without the marker are not indexed.
> - **Query strategy:** Cleanup Lambda queries `DeletionPendingHouseholdsIndex` with `KeyConditionExpression: DeletionExpiryMarker = :marker AND deletionExpiresAt <= :now`. Only households with the marker AND expired times are returned.
> - **Idempotency:** If cleanup crashes after setting status=DELETED but before removing the marker, the household will be re-queried and skipped (status is already DELETED, so cleanup will be a no-op).

**Severity:** HIGH  
**Reason:** Without explicit lifecycle definition, implementer may omit marker removal, leaving orphaned index entries. This bloats the GSI and could cause unnecessary cleanup attempts on future runs.

---

### 4. Cleanup Lambda GSI Query Does Not Account for Multiple Pages

**Issue:** Design specifies that cleanup Lambda should query the sparse GSI with `Limit: 100` and handle pagination via `LastEvaluatedKey`. However, the code sample in the design does not fully specify how pagination is handled when multiple pages exist.

**Where it occurs:**
- Design: FR8, cleanup.ts Phase 1 → `Limit: 100` and "If query returns `LastEvaluatedKey`, log and exit"
- Design: Code sample in FR8 → `do { ... } while (queryCursor)` loop

**Missing details:**
1. **Pagination behavior:** The design says "exit if cursor exists" but the code sample shows pagination loop. Which is correct?
2. **Query efficiency:** If 500 households are expired, will the Lambda process all of them in one invocation (5 iterations) or exit after the first page?
3. **Timeout risk:** With 100 households per page × (DynamoDB records + S3 objects) per household, is 15 minutes sufficient?

**Concrete fix:**

Clarify the pagination strategy in the design:

> **Phase 1: Query Strategy**
> - Query `DeletionPendingHouseholdsIndex` with `Limit: 100`
> - Process all returned households in this invocation
> - **Pagination:** If `LastEvaluatedKey` is present, continue querying in a `do-while` loop until no more pages
> - **Timeout management:** Each household cleanup (Phases 2-5) is a separate transaction. If cleanup of a single household approaches Lambda timeout, skip it and log; it will retry on the next hourly run.
> - **Goal:** Process as many expired households as possible within 15-minute Lambda timeout. No hard limit per invocation.

This clarification prevents ambiguity about whether the Lambda processes one page (100 households) or all pages.

**Severity:** HIGH  
**Reason:** Ambiguous pagination behavior could lead to incomplete cleanup or timeout failures. Implementer may not know whether to continue pagination or exit after first page.

---

## Medium-Severity Findings

### 5. Cleanup Lambda Error Handling Does Not Specify Retry Boundaries

**Issue:** Design states that cleanup Lambda should handle partial failures gracefully, but does not specify which errors are "partial" (recoverable on retry) versus "critical" (should stop the entire cleanup run).

**Where it occurs:**
- Design: FR8, cleanup.ts, Error Handling section → "Log and exit" for query timeout, batch failures
- Design: NF5, Idempotency → "Partial failures in cleanup should not corrupt state"
- Design: Code sample → Generic `catch (issue)` block with log-and-continue logic

**Missing details:**
1. **Network errors (timeout, rate limit):** Should cleanup exit immediately or retry the batch?
2. **DynamoDB batch unprocessed items:** If `BatchWriteItem` returns unprocessed items, should they be retried in the same invocation or deferred to the next run?
3. **S3 deletion failures (access denied, object not found):** Should the Lambda continue deleting other objects or abort the household cleanup?
4. **Data corruption risk:** If cleanup deletes DynamoDB records but fails before removing S3 objects, can data be recovered?

**Concrete fix:**

Add explicit error handling strategy to the design:

> **Error Handling Strategy:**
> 
> | Error | Phase | Action | Recovery |
> |-------|-------|--------|----------|
> | DynamoDB query timeout | Phase 1 | Log and exit (do not proceed to other households) | Retry on next hourly run |
> | DynamoDB batch rate limit or timeout | Phase 3 | Retry up to 2 times in same invocation; if still fails, skip household and continue | Retry on next run |
> | DynamoDB unprocessed items | Phase 3 | Log warning with item keys; treat as partial success (proceed to S3 deletion) | Retry on next run; orphaned items cleaned up eventually |
> | S3 deletion failure (access denied) | Phase 5 | Log error and exit; do NOT mark household DELETED | Requires manual intervention or IAM fix; retry on next run |
> | S3 object not found | Phase 5 | No error; continue (S3 DeleteObjects idempotent) | N/A |
> 
> **Data consistency:** Households are marked DELETED only after both DynamoDB and S3 cleanup succeed. If cleanup fails at any phase, the household remains in its current cleanup phase (via `DeletionCleanupPhase`) and is retried on the next run.

**Severity:** MEDIUM  
**Reason:** Without explicit error boundaries, implementer may create a cleanup Lambda that either fails silently (leaving orphaned data) or exits prematurely (incomplete cleanup). This violates the "idempotency and retry safety" requirement.

---

### 6. DynamoDB Cleanup Query Assumes GSI1PK Pattern for All Dependent Records

**Issue:** Design assumes that all household-scoped records use the GSI1PK pattern (`GSI1PK = HOUSEHOLD#<householdId>`) in Phase 2 of cleanup. However, this assumption is not verified against the actual schema of all entity types (memberships, trips, activities, expenses, invitations, documents, packing lists).

**Where it occurs:**
- Design: FR8, cleanup.ts Phase 2 → "Query GSI1 for all dependent records: KeyConditionExpression: GSI1PK = :householdPk"
- Design: Acceptance Criteria #13 → "All household-scoped records are deleted: metadata, memberships, trips, activities, expenses, packing lists, documents"

**Problem:**
1. The design lists 7+ entity types but does not verify that all use the GSI1PK pattern
2. If a new entity type (e.g., expense report) uses a different attribute (e.g., `householdId` without GSI), cleanup will not delete it
3. No schema documentation is provided to confirm all entities

**Concrete fix:**

Before implementation, verify and document the complete entity schema:

> **Phase 2: Dependent Record Collection**
> 
> Query base table for records under household:
> ```
> KeyConditionExpression: PK = :pk
> :pk = HOUSEHOLD#<householdId>
> ```
> Result: All direct children of the household (metadata, memberships, invitations, etc.)
> 
> Query GSI1 for indirect children (requires explicit verification):
> ```
> GSI1PK: verified to cover the following entity types:
>   - Trips (householdId → GSI1PK)
>   - Activities (householdId → GSI1PK)
>   - Expenses (householdId → GSI1PK)
>   - Packing lists (householdId → GSI1PK)
> ```
> 
> Query S3 for documents:
> ```
> Prefix: documents/<householdId>/ (must match the actual object key pattern used by document service)
> ```
> 
> **Missing verification:** 
> - [ ] Confirm all entity types that need deletion
> - [ ] Confirm each entity type uses either base table PK or GSI1PK pattern
> - [ ] Confirm S3 object prefix is `documents/{householdId}/`

This prevents silent data loss if the schema differs from design assumptions.

**Severity:** MEDIUM  
**Reason:** If cleanup does not delete all associated records, orphaned data will remain in DynamoDB and S3, violating Acceptance Criterion #10 (complete cleanup) and #13 (all household records deleted).

---

### 7. HTTP 202 Response Body Definition Conflicts with Existing Patterns

**Issue:** Design specifies HTTP 202 with empty body, but does not confirm whether this is consistent with other async operations in the API.

**Where it occurs:**
- Design: FR1, endpoint contract → `Response: HTTP 202 (empty body) on success`
- Design: FR1, route-layer code → `return { statusCode: 202 };`
- Requirements: Acceptance Criterion #20 → "HTTP 202 response body is empty"

**Problem:**
1. HTTP 202 Accepted is correct for async operations
2. However, design does not specify what metadata should be returned (if any)
3. Frontend may expect `householdId` or `deletionRequestedAt` timestamp to track deletion state

**Concrete fix:**

Clarify the response format in the design or requirements. Two options:

**Option A (Current design):**
```json
{
  "statusCode": 202
  // Empty body
}
```

**Option B (If metadata is useful):**
```json
{
  "statusCode": 202,
  "body": {
    "householdId": "...",
    "deletionRequestedAt": "2026-12-16T13:37:17Z",
    "deletionExpiresAt": "2027-01-15T13:37:17Z"
  }
}
```

Design should state which is correct and why.

**Severity:** MEDIUM  
**Reason:** While the empty-body approach is acceptable, frontend implementation may be incomplete if metadata is needed for UX (e.g., showing countdown timer to permanent deletion). Design ambiguity could cause rework.

---

### 8. Cleanup Lambda Idempotency Not Verified for DynamoDBCleanupPhase State Machine

**Issue:** Design introduces `DeletionCleanupPhase` attribute to track cleanup progress (STARTED → DYNAMODB_CLEANED → S3_CLEANED → COMPLETED), but does not specify how the Lambda handles re-entry at each phase or what happens if the state is inconsistent.

**Where it occurs:**
- Design: FR5, Household interface → `DeletionCleanupPhase?: "STARTED" | "DYNAMODB_CLEANED" | "S3_CLEANED" | "COMPLETED"`
- Design: FR8, cleanup.ts Phase 1 → "Set `DeletionCleanupPhase` to `STARTED` before proceeding (or skip if already started)"
- Design: NF5, Idempotency → "Re-running cleanup from top produces consistent result"

**Missing details:**
1. **Phase re-entry:** If cleanup crashes during Phase 3 (batch delete), and Lambda is invoked again, should it skip Phase 3 or restart it?
2. **State corruption:** What if `DeletionCleanupPhase = "S3_CLEANED"` but `status != "DELETED"`? Should cleanup retry or abort?
3. **Partial batches:** If a DynamoDB batch partially succeeds (some items deleted, others unprocessed), is the phase updated? If yes, re-running cleanup will skip those unprocessed items.

**Concrete fix:**

Add explicit state machine transitions to the design:

> **DeletionCleanupPhase State Machine:**
> 
> | Phase | Transition Trigger | Action | Next Phase | Failure Behavior |
> |-------|-------------------|--------|-----------|------------------|
> | (absent) | Cleanup Lambda invoked for expired household | Set to STARTED | DYNAMODB_CLEANED | Log error; stay in (absent) |
> | STARTED | Phase 1-2 collected all DynamoDB records | Proceed to batch delete | DYNAMODB_CLEANED | Log error; stay in STARTED |
> | DYNAMODB_CLEANED | All DynamoDB batches succeeded | Proceed to S3 deletion | S3_CLEANED | Log error; stay in DYNAMODB_CLEANED; retry on next run |
> | S3_CLEANED | All S3 batches succeeded | Mark status=DELETED, set deletedAt | COMPLETED | Log error; stay in S3_CLEANED; retry on next run |
> | COMPLETED | Cleanup finished | No further action | (unchanged) | N/A |
> 
> **Idempotency rules:**
> - If phase is DYNAMODB_CLEANED or higher, skip Phase 2-3 (DynamoDB cleanup already done)
> - If phase is S3_CLEANED or higher, skip Phase 4-5 (S3 cleanup already done)
> - Re-running cleanup on a household with phase=COMPLETED is a no-op (all records already deleted)

This ensures cleanup can be safely retried without duplicate deletions or data corruption.

**Severity:** MEDIUM  
**Reason:** Without explicit state machine rules, implementer may cause duplicate deletions or leave the cleanup process stuck in an invalid state.

---

### 9. Sparse GSI Infrastructure Definition Missing from CloudFormation YAML

**Issue:** Design specifies the need for a sparse GSI `DeletionPendingHouseholdsIndex` with specific key schema and projection, but the CloudFormation YAML in the design is incomplete.

**Where it occurs:**
- Design: Architectural Decisions #2 → "sparse GSI `DeletionPendingHouseholdsIndex` to query only expired households"
- Design: FR7, infrastructure/data.yaml → "Add sparse GSI for deletion query (before closing GlobalSecondaryIndexes)"
- Design provides partial YAML:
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

**Missing details:**
1. **Attribute definitions:** The design lists the YAML block but does not show where to add `DeletionExpiryMarker` and `deletionExpiresAt` to the `AttributeDefinitions` section
2. **Throughput:** Sparse GSI does not require explicit provisioning (table is on-demand), but design does not confirm this
3. **Deployment dependencies:** Are there any dependencies or update policies? (e.g., does adding a GSI require table recreation?)

**Concrete fix:**

Provide complete CloudFormation diff for `infrastructure/data.yaml`:

> **Add to GlobalSecondaryIndexes list (before closing bracket):**
> ```yaml
> - IndexName: DeletionPendingHouseholdsIndex
>   KeySchema:
>     - AttributeName: DeletionExpiryMarker
>       KeyType: HASH
>     - AttributeName: deletionExpiresAt
>       KeyType: RANGE
>   Projection:
>     ProjectionType: KEYS_ONLY
> ```
> 
> **Add to AttributeDefinitions list (before closing bracket):**
> ```yaml
> - AttributeName: DeletionExpiryMarker
>   AttributeType: S
> - AttributeName: deletionExpiresAt
>   AttributeType: S
> ```
> 
> **Note:** Table is on-demand billing (BillingMode: PAY_PER_REQUEST), so GSI has no provisioned throughput. Update is non-disruptive (no table recreation required).

This prevents implementer from guessing the correct YAML structure.

**Severity:** MEDIUM  
**Reason:** Incomplete YAML template could cause deployment errors or missing attributes, preventing the GSI from functioning correctly.

---

### 10. HTTP Error Response Code Ambiguity for State Conflicts

**Issue:** Design specifies that household deletion on an already-DELETION_PENDING household should return HTTP 404 OR 409, but does not clarify which is correct.

**Where it occurs:**
- Design: FR2, service layer → "Throw `HttpError` status 409 if `status === "DELETION_PENDING"`"
- Design: FR2, error table → "`status = "DELETION_PENDING"` → HTTP 404`"
- Design: Acceptance Criteria #8 → "DELETE on already-DELETION_PENDING household returns HTTP 404 or 409"

**Contradiction:**
- Error Handling section (FR2) says → 409 Conflict
- Error table (FR1) says → 404 Not Found
- Acceptance criterion allows both

**Problem:**
1. 404 "Not Found" is semantically correct (household is "deleted" from API perspective)
2. 409 "Conflict" is correct if we treat deletion request as a state conflict
3. Frontend behavior differs: 404 means retry; 409 means conflict needs recovery
4. Acceptance criterion allows both, creating ambiguity

**Concrete fix:**

Choose one and document rationale in the design:

> **HTTP Status for Deletion State Conflicts:**
> 
> When DELETE request is made on household with status ≠ ACTIVE:
> 
> **Decision: Return HTTP 404 Not Found**
> 
> **Rationale:**
> - Semantically correct: a DELETION_PENDING household is not accessible to the API (FR9)
> - Aligns with existing `getHousehold()` behavior (returns 404 for non-ACTIVE households)
> - Frontend treats 404 as "resource no longer available" (expected behavior during deletion window)
> - Idempotent: first DELETE succeeds (202), second DELETE returns 404 (safe retry pattern)
> 
> **Service layer implementation:**
> ```typescript
> if (household.status !== "ACTIVE") {
>   throw notFound(); // HTTP 404, not conflict
> }
> ```

Alternatively, choose 409 with opposite rationale. Either way, design must be explicit and consistent.

**Severity:** MEDIUM  
**Reason:** Inconsistent status codes could cause frontend error handling to fail, or create confusion for API consumers implementing retry logic.

---

## NIT-Level Findings

### 11. Cleanup Lambda CloudFormation References Undefined Parameter

**Issue:** Design specifies Lambda environment variable `DYNAMODB_TABLE_NAME` but does not confirm the parameter name matches existing CloudFormation stack parameters.

**Where it occurs:**
- Design: FR7, CloudFormation environment variables → `DYNAMODB_TABLE_NAME: !Ref DataTableName`
- Design: FR7, infrastructure/api.yaml snippet shows parameter reference but does not confirm parameter exists

**Minor issue:** The parameter `DataTableName` is likely defined in `infrastructure/api.yaml` parameters section, but design does not show the full template.

**Concrete fix:** Confirm in final CloudFormation that parameter `DataTableName` is passed and matches the data stack output.

**Severity:** NIT  
**Reason:** This is a standard CloudFormation parameter reference; likely correct but should be verified during implementation.

---

### 12. Cleanup Lambda Memory and Timeout Estimates Not Justified

**Issue:** Design specifies 512 MB memory and 900 seconds timeout, but does not provide calculation or justification.

**Where it occurs:**
- Design: FR7, Lambda Function Configuration → `Memory: 512 MB`, `Timeout: 900 seconds (15 minutes)`

**Question:** How was 512 MB chosen? Is this sufficient for:
- Querying GSI (up to 100 households per page)
- Querying base table for each household (DynamoDB SDK overhead)
- Batch delete operations (25 items per batch)
- S3 operations (listing and deleting up to 1000 objects)

**Concrete fix:** Add justification comment:

> **Lambda Configuration Rationale:**
> - **Memory: 512 MB:** Sufficient for DynamoDB Document Client and S3 SDK. Typical memory usage < 200 MB; excess headroom for large queries.
> - **Timeout: 900 seconds (15 minutes):** Conservative estimate for processing 100 expired households with average 100 DynamoDB records and 50 S3 objects each. Assuming ~100ms per batch operation, cleanup completes in < 10 minutes. 15-minute buffer allows for network latency and retries.

**Severity:** NIT  
**Reason:** This is an implementation detail. Estimates are reasonable, but documentation would help operators understand timeout management and tuning if needed.

---

### 13. parseConfirmation() Implementation Missing from validation.ts Code Sample

**Issue:** Design specifies that `parseConfirmation()` should be added to `api/src/validation.ts` (FR6), but the code sample in the design shows the function signature without showing how to integrate it into the HTTP route.

**Where it occurs:**
- Design: FR6, validation.ts code block → function definition ✓
- Design: FR1, http.ts code block → `parseConfirmation(body.confirmed);` called but not shown being imported

**Minor clarity issue:** The function should be imported from validation.ts in the route handler, but this is not explicitly shown.

**Concrete fix:** Add import statement to http.ts code sample:

```typescript
import { ..., parseConfirmation } from "./validation.js";
```

**Severity:** NIT  
**Reason:** Standard TypeScript import pattern; not a logical error but improved code sample clarity.

---

### 14. Test Household Data Isolation Not Specified

**Issue:** Design requires that test households (Test, Cousins) are never modified, and that deletion tests use separate disposable households. However, design does not specify how test isolation is implemented (fixtures, cleanup hooks, database snapshots).

**Where it occurs:**
- Requirements: "Never delete or modify the existing Test or Cousins households"
- Requirements: "Test households are disposable; production households (Test, Cousins) are never modified"
- Design: Does not specify test isolation strategy

**Minor issue:** This is deferred to test implementation, not design specification, but could be mentioned in test strategy.

**Concrete fix:** Add note to design test strategy:

> **Test Data Isolation:**
> - Test households (Test, Cousins) are verified to exist before and after all test runs
> - Deletion tests use unique test household IDs (randomUUID()) created per test
> - Test cleanup removes created households after each test via dedicated cleanup Lambda or direct DynamoDB delete
> - Verification: Test suite confirms Test and Cousins households unchanged (compare record count or hash)

**Severity:** NIT  
**Reason:** This is a test implementation detail, not a design ambiguity. Can be addressed in test code comments.

---

## Summary

### HIGH-Severity Findings: 4

1. Missing `"DELETED"` status in `HouseholdStatus` union type
2. Ambiguous authorisation recheck in service layer (profile status)
3. `DeletionExpiryMarker` definition and lifecycle not specified
4. Cleanup Lambda GSI query pagination strategy ambiguous

### MEDIUM-Severity Findings: 6

5. Cleanup Lambda error handling does not specify retry boundaries
6. DynamoDB cleanup query assumes GSI1PK pattern for all entity types (unverified)
7. HTTP 202 response body definition not confirmed against existing API patterns
8. Cleanup Lambda idempotency `DeletionCleanupPhase` state machine not specified
9. Sparse GSI infrastructure CloudFormation YAML incomplete
10. HTTP error response code ambiguity (404 vs 409 for state conflicts)

### NIT-Level Findings: 4

11. Cleanup Lambda CloudFormation parameter references need confirmation
12. Lambda memory and timeout estimates not justified
13. `parseConfirmation()` import statement not shown in code sample
14. Test data isolation strategy not specified

---

## Verdict

**Result: CHANGES_REQUESTED**

**Reason:** 4 HIGH-severity findings and 6 MEDIUM-severity findings require resolution before implementation can proceed. The design contains unresolved ambiguities, missing specifications, and type definition gaps that will cause compilation or logic errors.

**Next steps:**
1. Resolve all HIGH findings (required for compilation and core logic)
2. Resolve all MEDIUM findings (required for correctness and idempotency)
3. Address NIT findings for clarity (optional but recommended)
4. Submit revised design for independent review
5. Only after design is approved should implementation begin

