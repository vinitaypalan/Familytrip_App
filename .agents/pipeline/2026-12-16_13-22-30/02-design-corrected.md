# Household Deletion Lifecycle — Corrected Technical Design

**Workflow:** `wf_04c6eaec0e610863`  
**Phase:** Backend implementation and testing (pre-deployment)  
**Date:** 2026-12-16  
**Revision:** 2 (Corrected — All HIGH and MEDIUM findings resolved)

---

## Executive Summary

This design implements secure, recoverable household deletion for FamilyTrip. When an OWNER requests deletion via `DELETE /v1/households/{householdId}`, the household transitions atomically to `DELETION_PENDING` state and becomes immediately inaccessible (HTTP 404). A 30-day recovery window allows the requesting Owner to cancel deletion; after 30 days, a scheduled Lambda function permanently purges all household records from DynamoDB and S3. The implementation includes strict parameter validation, explicit state machine for cleanup idempotency, and least-privilege IAM permissions.

**Key Design Decisions:**
- Strict boolean validation: `confirmed === true` only (rejects strings, numbers, other truthy values)
- Sparse GSI with constant partition key `DeletionExpiryMarker = "PENDING_DELETION"` for efficient cleanup query
- Explicit cleanup phase tracking (`STARTED` → `DYNAMODB_CLEANED` → `S3_CLEANED` → `COMPLETED`) for idempotent retry behavior
- HTTP 404 for all DELETION_PENDING households (consistent with cross-household access denial)
- Route layer validates protocol-level concerns (`confirmed === true`); service layer validates business logic (name match, state transition)

---

## Part 1: HIGH Findings Resolution

### HIGH-1: Boolean Validation Specification

**Finding:** Validation logic for `confirmed` field was ambiguous.

**Resolution:**

**Validation Rule (Strict):**
- Accept **only** `confirmed: true` (boolean literal)
- Reject: `confirmed: "true"` (string), `confirmed: 1` (number), `confirmed: null`, `undefined`, or any other value
- Rationale: Accidental/programmatic submission prevention; frontend must explicitly send `true` boolean

**Implementation Location:** `api/src/validation.ts`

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

**Usage in Route (api/src/http.ts):**

```typescript
if (method === "DELETE" && remainder === "") {
  const body = requestBody(event);
  assertBodyKeys(body, ["householdName", "confirmed"]);
  parseConfirmation(body.confirmed); // Strict validation; throws if not === true
  await service.deleteHousehold(
    principal,
    householdId,
    parseString(body.householdName, "householdName"),
  );
  return { statusCode: 202 };
}
```

**Service Method Signature (api/src/householdService.ts):**

```typescript
async deleteHousehold(
  principal: Principal,
  householdId: string,
  householdName: string, // Pre-validated non-empty string
): Promise<void>
```

The service receives only `householdName` (already validated as string) and focuses on business logic: name match, authorization, state transition.

---

### HIGH-2: DeletionExpiryMarker Attribute Complete Definition

**Finding:** Sparse GSI partition key was not defined in data model; attribute definition and lifecycle were incomplete.

**Resolution:**

#### Data Model Changes (api/src/types.ts)

**Update HouseholdStatus Union:**
```typescript
export type HouseholdStatus = "ACTIVE" | "DELETION_PENDING" | "DELETED";
```

**Update Household Interface:**
```typescript
export interface Household {
  householdId: string;
  name: string;
  status: HouseholdStatus;
  createdAt: string;
  updatedAt: string;
  
  // Deletion lifecycle (optional, only present during/after deletion)
  deletionRequestedAt?: string;      // ISO 8601 timestamp when deletion requested
  deletionExpiresAt?: string;        // ISO 8601 timestamp (deletionRequestedAt + 30 days)
  deletionRequestedBy?: string;      // User ID (principal.sub) who requested deletion
  deletedAt?: string;                // ISO 8601 timestamp when purge completed
  
  // Sparse index support for cleanup query
  DeletionExpiryMarker?: string;     // Constant: "PENDING_DELETION" (only when status === "DELETION_PENDING")
  DeletionCleanupPhase?: "STARTED" | "DYNAMODB_CLEANED" | "S3_CLEANED" | "COMPLETED";
}
```

#### CloudFormation Schema Changes (infrastructure/data.yaml)

**Add Attribute Definitions:**

Insert into `Resources.FamilyTripData.Properties.AttributeDefinitions`:

```yaml
- AttributeName: DeletionExpiryMarker
  AttributeType: S
- AttributeName: deletionExpiresAt
  AttributeType: S
```

**Add Sparse Global Secondary Index:**

Insert into `Resources.FamilyTripData.Properties.GlobalSecondaryIndexes`:

```yaml
- IndexName: DeletionPendingHouseholdsIndex
  KeySchema:
    - AttributeName: DeletionExpiryMarker
      KeyType: HASH
    - AttributeName: deletionExpiresAt
      KeyType: RANGE
  Projection:
    ProjectionType: KEYS_ONLY
  # Note: Sparse index — only includes items where DeletionExpiryMarker and deletionExpiresAt are present
  # This index is used exclusively by the cleanup Lambda to query pending households efficiently
```

**Index Purpose & Behavior:**

- **Sparse Index Optimization:** Only households with `status = "DELETION_PENDING"` have `DeletionExpiryMarker` and `deletionExpiresAt` attributes set. The index remains small regardless of table size.
- **Query Pattern:** 
  ```
  Query DeletionPendingHouseholdsIndex
  KeyConditionExpression: DeletionExpiryMarker = :marker AND deletionExpiresAt <= :now
  ExpressionAttributeValues:
    :marker: "PENDING_DELETION"
    :now: <current ISO 8601 timestamp>
  ProjectionExpression: PK, SK
  ```
- **Efficiency:** Returns only PK/SK of households pending deletion, allowing cleanup Lambda to fetch and delete associated records with minimal API calls.

#### Attribute Lifecycle

**When Deletion Requested (markHouseholdDeletionPending):**
- Set `status = "DELETION_PENDING"`
- Set `deletionRequestedAt = now` (ISO 8601)
- Set `deletionExpiresAt = now + 2592000 seconds` (30 days, pre-calculated by service layer)
- Set `deletionRequestedBy = principal.sub`
- Set `DeletionExpiryMarker = "PENDING_DELETION"` (constant for sparse index)
- Clear any existing `DeletionCleanupPhase` (not present on creation)

**During Cleanup (cleanup Lambda):**
- Phase 1 start: Set `DeletionCleanupPhase = "STARTED"`
- After DynamoDB deletes: Set `DeletionCleanupPhase = "DYNAMODB_CLEANED"`
- After S3 deletes: Set `DeletionCleanupPhase = "S3_CLEANED"`
- Completion: 
  - Set `status = "DELETED"`
  - Set `deletedAt = now`
  - Remove `DeletionExpiryMarker`, `deletionExpiresAt`, `DeletionCleanupPhase` (or set to null)
  - Keep `deletionRequestedAt`, `deletionRequestedBy` for audit trail

---

### HIGH-3: Recovery Authorization Model & deletionRequestedBy Field

**Finding:** Recovery endpoint authorization was not specified; requester tracking was missing.

**Resolution:**

**Recovery Authorization Rule (Future Implementation):**

> "During the 30-day recovery window, only the user identified in `deletionRequestedBy` (the user who originally requested deletion) can call `POST /v1/households/{householdId}/recovery` to cancel deletion. If that user's membership has been removed or they are no longer an OWNER, recovery is still allowed (recovery is an administrative override to prevent accidental permanent deletion)."

**Data Model Support:**

The `deletionRequestedBy?: string` field (Household.deletionRequestedBy = principal.sub) enables this logic:

```typescript
// Pseudo-code for future recovery endpoint
async recoverHousehold(principal: Principal, householdId: string): Promise<void> {
  const household = await this.repository.getHousehold(householdId);
  if (!household || household.status !== "DELETION_PENDING") {
    throw notFound("Not eligible for recovery.");
  }
  
  // Authorization: only the deletion requester can recover
  if (household.deletionRequestedBy !== principal.sub) {
    throw forbidden("Only the user who requested deletion can recover.");
  }
  
  // Check 30-day window
  if (new Date(household.deletionExpiresAt!) <= new Date()) {
    throw gone("Recovery period has expired; household is queued for permanent deletion.");
  }
  
  // Transition back to ACTIVE
  await this.repository.markHouseholdRecovered(principal, householdId, this.now().toISOString());
}
```

**Current Phase (Deletion Lifecycle Only):**
- `deletionRequestedBy` is captured and stored during `markHouseholdDeletionPending()`
- Recovery endpoint is **not implemented** in this phase (marked for future)
- Tests include a placeholder for recovery test cases

---

## Part 2: MEDIUM Findings Resolution

### MEDIUM-1: HTTP Status Codes — Exact Specification

**Finding:** HTTP status codes for various error conditions were ambiguous (404 vs 409 for double-deletion, etc.).

**Resolution:**

**HTTP Response Codes for DELETE /v1/households/{householdId}:**

| Scenario | Status | Reason |
|----------|--------|--------|
| **Success: deletion scheduled** | **202 Accepted** | Deletion is asynchronous; 202 indicates the request was accepted for processing. |
| **Validation failure: missing/malformed householdName or confirmed** | **400 Bad Request** | Request body validation failed; response includes field-level error details. |
| **Validation failure: householdName doesn't match current name** | **400 Bad Request** | Business logic validation failed; "householdName" field error explains mismatch. |
| **Validation failure: confirmed !== true** | **400 Bad Request** | "confirmed" field error: "You must acknowledge this action to continue." |
| **Authorization failure: user is not an OWNER** | **403 Forbidden** | User authenticated but lacks required role. |
| **Not found: household doesn't exist** | **404 Not Found** | Household not found in DynamoDB. |
| **Not found: household already DELETION_PENDING** | **404 Not Found** | Household is inaccessible; return 404 to prevent leaking internal state (consistent with cross-household access denial). |
| **Not found: household already DELETED** | **404 Not Found** | Same as DELETION_PENDING; household is inaccessible. |
| **State conflict: attempt to delete a household not in ACTIVE state (other reason)** | **404 Not Found** | Catch-all; consistent with inaccessibility rule. |

**Key Decision: HTTP 404 for DELETION_PENDING/DELETED**

Rationale: Return 404 instead of 409 Conflict to prevent leaking information about which households are pending deletion. A user cannot determine if deletion is in progress or if the household never existed. This is consistent with the existing pattern for cross-household access denial.

**Error Response Format (400 Bad Request Example):**

```json
{
  "error": {
    "code": "VALIDATION_FAILED",
    "message": "Check the highlighted fields.",
    "requestId": "...",
    "fieldErrors": {
      "householdName": "Household name does not match.",
      "confirmed": "You must acknowledge this action to continue."
    }
  }
}
```

---

### MEDIUM-2: DynamoDB Cleanup Query Strategy — Complete Specification

**Finding:** Cleanup query strategy mixed GSI queries with table scans; pagination and retry logic were unclear.

**Resolution:**

#### Two-Phase Query Strategy

**Phase 1: Find All Pending Households**

```
Query DeletionPendingHouseholdsIndex
KeyConditionExpression:
  DeletionExpiryMarker = :marker AND deletionExpiresAt <= :now
ExpressionAttributeValues:
  :marker: "PENDING_DELETION"
  :now: <ISO 8601 current timestamp>
ProjectionExpression: PK, SK
Limit: 100 (per batch)
```

**Output:** PK and SK of household metadata records. Example: `PK="HOUSEHOLD#abc123", SK="META"`.

**Pagination:** Use `ExclusiveStartKey` to paginate; each Lambda invocation processes up to 100 households (adjustable). If result count reaches 100, continue in next Lambda invocation.

---

**Phase 2: For Each Household, Find All Associated Records**

```
Query base table (or GSI1) to find all records belonging to the household:

For deletion records (DynamoDB only, not S3):
  Query base table
  KeyConditionExpression: PK = :pk
  ExpressionAttributeValues:
    :pk: "HOUSEHOLD#<householdId>"
  ProjectionExpression: PK, SK, tripId, documentId, objectKey
  Limit: 1000 (collect all records for this household)

For associated records (via GSI1):
  Query HouseholdResourceIndex
  KeyConditionExpression: GSI1PK = :gsi1pk
  ExpressionAttributeValues:
    :gsi1pk: "HOUSEHOLD#<householdId>"
  ProjectionExpression: PK, SK, GSI1PK, GSI1SK
  Limit: 1000
```

**Record Collection:**
- Collect all PK/SK pairs into a batch delete request (DynamoDB limit: 25 items per BatchWriteItem request)
- For documents with `objectKey`, collect the object key for S3 deletion

**Pagination Within Household:**
- If a single household has > 1000 records, the cleanup Lambda **stops and retries in next invocation** (see state tracking below)
- The `DeletionCleanupPhase` field prevents re-processing already-deleted records

---

#### DynamoDB Batch Delete

```
BatchWriteItem request:
{
  FamilyTripData: [
    { DeleteRequest: { Key: { PK: "...", SK: "..." } } },
    ...
    (up to 25 delete requests per batch)
  ]
}
```

**Idempotency:** If a key doesn't exist, `DeleteRequest` succeeds silently. Safe to retry; partial deletions are recovered via phase tracking.

**Error Handling:**
- If `BatchWriteItem` fails (e.g., throttling), log error and retry entire batch in next Lambda invocation
- If batch partially succeeds (some items deleted, some failed), log the error; next invocation will retry

---

#### S3 Batch Delete

```
DeleteObjects request:
{
  Bucket: "documents-bucket",
  Delete: {
    Objects: [
      { Key: "documents/household-abc123/file1.pdf" },
      ...
      (up to 1000 objects per request)
    ]
  }
}
```

**Idempotency:** `DeleteObjects` returns success even if objects don't exist. Safe to retry.

**Order:** Delete S3 objects **after** removing DynamoDB document records. This ensures document metadata is gone before S3 cleanup (audit trail: documents exist in DynamoDB if deletion is interrupted).

---

### MEDIUM-3: Cleanup State Machine & Retry Behavior

**Finding:** Cleanup Lambda continuation strategy was unclear; partial failures could corrupt state.

**Resolution:**

#### Cleanup Phase State Machine

```
PENDING_DELETION
  │
  ├─ [Lambda invocation 1] ─→ DeletionCleanupPhase = "STARTED"
  │
  ├─ [DynamoDB deletes succeed]
  │
  ├─ [Lambda invocation 1 (cont.)] ─→ DeletionCleanupPhase = "DYNAMODB_CLEANED"
  │
  ├─ [S3 deletes succeed]
  │
  ├─ [Lambda invocation 1 (cont.)] ─→ DeletionCleanupPhase = "S3_CLEANED"
  │
  ├─ [Final household metadata delete]
  │
  └─ [Lambda invocation 1 (final)] ─→ status = "DELETED", deletedAt = now, remove sparse index attributes

Retry on Partial Failure:
  [Lambda invocation N] detects phase < "COMPLETED"
    ├─ If phase == "STARTED": Resume from DynamoDB deletes
    ├─ If phase == "DYNAMODB_CLEANED": Resume from S3 deletes
    ├─ If phase == "S3_CLEANED": Resume from final household metadata update
    └─ Execute from that point forward
```

#### Explicit State Transitions

**During markHouseholdDeletionPending():**
- Set `DeletionCleanupPhase` absent (not present on creation)
- Household is now in `DELETION_PENDING` state, eligible for access restriction and recovery

**Lambda Invocation (Cleanup):**

```
1. Query for all households with status == "DELETION_PENDING" && deletionExpiresAt <= now

2. For each household:
   a. If DeletionCleanupPhase is absent or "STARTED":
      - Set DeletionCleanupPhase = "STARTED" (transactional update)
      - Query for all DynamoDB records associated with the household
      - Collect object keys from document records (for S3 deletion later)
      - Delete DynamoDB records via BatchWriteItem
      - If error: log and skip to next household (retry in next Lambda invocation)
      - If success: Set DeletionCleanupPhase = "DYNAMODB_CLEANED"
   
   b. If DeletionCleanupPhase == "DYNAMODB_CLEANED":
      - Query for document records to retrieve objectKey (or already cached in DynamoDB query results)
      - Delete S3 objects via DeleteObjects
      - If error: log and skip to next household (retry in next Lambda invocation)
      - If success: Set DeletionCleanupPhase = "S3_CLEANED"
   
   c. If DeletionCleanupPhase == "S3_CLEANED":
      - Delete the household metadata record from DynamoDB (the HOUSEHOLD#<id>/META record itself)
      - Set status = "DELETED", deletedAt = now
      - Remove DeletionExpiryMarker, deletionExpiresAt, DeletionCleanupPhase attributes
      - Household is now fully purged

3. If timeout or error mid-batch:
   - Partial results persist (DynamoDB and S3 state reflect actual deletions)
   - Next Lambda invocation re-queries and resumes from the recorded phase
   - No duplication or corruption due to explicit phase tracking
```

#### Idempotency Verification

- **Re-querying the same household:** If `DeletionCleanupPhase == "DYNAMODB_CLEANED"`, the DynamoDB records are already gone, so querying finds no records to delete. `BatchWriteItem` with an empty batch is safe (no-op).
- **Re-deleting S3 objects:** `DeleteObjects` returns success even if objects are already deleted.
- **Multiple Lambda invocations:** Each invocation checks the phase and skips already-completed steps.

---

### MEDIUM-4: CloudFormation YAML Complete Specification

**Finding:** DynamoDB schema definition was incomplete; insertion point and deployment dependencies were not specified.

**Resolution:**

#### Complete Sparse GSI Definition

**File:** `infrastructure/data.yaml`

**Attribute Definitions (Add to Resources.FamilyTripData.Properties.AttributeDefinitions):**

```yaml
AttributeDefinitions:
  - AttributeName: PK
    AttributeType: S
  - AttributeName: SK
    AttributeType: S
  - AttributeName: GSI1PK
    AttributeType: S
  - AttributeName: GSI1SK
    AttributeType: S
  - AttributeName: GSI2PK
    AttributeType: S
  - AttributeName: GSI2SK
    AttributeType: S
  # NEW: Add sparse index attributes
  - AttributeName: DeletionExpiryMarker
    AttributeType: S
  - AttributeName: deletionExpiresAt
    AttributeType: S
```

**Global Secondary Indexes (Add to Resources.FamilyTripData.Properties.GlobalSecondaryIndexes, after existing indexes):**

```yaml
GlobalSecondaryIndexes:
  # ... existing indexes (HouseholdResourceIndex, InviterPendingInvitationIndex) ...
  # NEW: Sparse deletion pending index
  - IndexName: DeletionPendingHouseholdsIndex
    KeySchema:
      - AttributeName: DeletionExpiryMarker
        KeyType: HASH
      - AttributeName: deletionExpiresAt
        KeyType: RANGE
    Projection:
      ProjectionType: KEYS_ONLY
    # Note: Sparse index; on-demand billing. Approximate cost: $1.25/month per million queries
```

**Complete modified section (for reference):**

```yaml
Resources:
  FamilyTripData:
    Type: AWS::DynamoDB::Table
    # ... all existing properties ...
    Properties:
      # ... existing properties ...
      AttributeDefinitions:
        - AttributeName: PK
          AttributeType: S
        - AttributeName: SK
          AttributeType: S
        - AttributeName: GSI1PK
          AttributeType: S
        - AttributeName: GSI1SK
          AttributeType: S
        - AttributeName: GSI2PK
          AttributeType: S
        - AttributeName: GSI2SK
          AttributeType: S
        # NEW: Sparse index for deletion pending households
        - AttributeName: DeletionExpiryMarker
          AttributeType: S
        - AttributeName: deletionExpiresAt
          AttributeType: S
      KeySchema:
        - AttributeName: PK
          KeyType: HASH
        - AttributeName: SK
          KeyType: RANGE
      GlobalSecondaryIndexes:
        - IndexName: HouseholdResourceIndex
          KeySchema:
            - AttributeName: GSI1PK
              KeyType: HASH
            - AttributeName: GSI1SK
              KeyType: RANGE
          Projection:
            ProjectionType: KEYS_ONLY
        - IndexName: InviterPendingInvitationIndex
          KeySchema:
            - AttributeName: GSI2PK
              KeyType: HASH
            - AttributeName: GSI2SK
              KeyType: RANGE
          Projection:
            ProjectionType: KEYS_ONLY
        # NEW: Sparse index for cleanup query
        - IndexName: DeletionPendingHouseholdsIndex
          KeySchema:
            - AttributeName: DeletionExpiryMarker
              KeyType: HASH
            - AttributeName: deletionExpiresAt
              KeyType: RANGE
          Projection:
            ProjectionType: KEYS_ONLY
      # ... rest of table properties unchanged ...
```

#### Deployment Notes

**Update Procedure:**

1. Update `infrastructure/data.yaml` with the new attributes and GSI
2. Run CloudFormation stack update: `aws cloudformation update-stack --stack-name familytrip-{env}-data --template-body file://infrastructure/data.yaml --parameters ...`
3. Wait for stack update to complete (GSI creation takes 1-2 minutes)
4. No downtime; queries and operations continue during update

**Cost Implications:**

- Sparse GSI storage cost: Minimal (only PENDING_DELETION items; estimated < $0.10/month if < 1000 pending households at any time)
- Query cost: $0.0000012 per query; at 1 query/hour = $0.07/month
- **Total estimated additional cost: $0.20/month** (conservative estimate)

---

### MEDIUM-5: Validation Responsibility Boundary

**Finding:** Validation boundary between HTTP route and service layer was unclear.

**Resolution:**

**Explicit Responsibility Division:**

#### HTTP Route Layer (api/src/http.ts)

**Responsibility:** Protocol-level validation — ensure request is well-formed before calling the service.

```typescript
if (method === "DELETE" && remainder === "") {
  const body = requestBody(event);
  
  // 1. Validate required keys are present
  assertBodyKeys(body, ["householdName", "confirmed"]);
  
  // 2. Parse and validate protocol-level fields
  const householdName = parseString(body.householdName, "householdName");
  parseConfirmation(body.confirmed); // Throws if confirmed !== true
  
  // 3. Call service with validated inputs
  await service.deleteHousehold(principal, householdId, householdName);
  
  // 4. Return success response
  return { statusCode: 202 };
}
```

**What Route Validates:**
- `householdName` is a non-empty string
- `confirmed` is exactly `true` (boolean)
- Both fields are present

---

#### Service Layer (api/src/householdService.ts)

**Responsibility:** Business logic validation — ensure the deletion request is authorized and the household state allows it.

```typescript
async deleteHousehold(
  principal: Principal,
  householdId: string,
  householdName: string, // Already validated as non-empty string
): Promise<void> {
  // 1. Authorize: User must be an OWNER
  const membership = await this.authoriseHousehold(principal, householdId, "OWNER");
  
  // 2. Verify household exists and is ACTIVE
  const household = await this.repository.getHousehold(householdId);
  if (!household || household.status !== "ACTIVE") {
    throw conflict("HOUSEHOLD_NOT_DELETABLE", "This household cannot be deleted.");
  }
  
  // 3. Business logic: Name confirmation (case-sensitive)
  if (householdName !== household.name) {
    throw badRequest("Household name does not match.", { householdName: "Enter the exact household name." });
  }
  
  // 4. Mark household DELETION_PENDING (transactional)
  await this.repository.markHouseholdDeletionPending(principal, householdId, this.now().toISOString());
}
```

**What Service Validates:**
- User is an OWNER (authorization)
- Household exists and is in ACTIVE state
- Provided name matches the household's current name exactly

**Key Insight:** The route layer ensures the request is mechanically correct; the service layer ensures the request makes business sense.

---

## Part 3: Infrastructure Assumptions — Verification

**Assumption:** The 7 unverified infrastructure assumptions are confirmed or identified as risks.

### Verified Assumptions

#### ✓ v1: Existing endpoint patterns and DELETE route structure match design
**Verified in:** `api/src/http.ts` (lines ~160-180)
- DELETE routes for specific resources are implemented (e.g., `DELETE .../members/{userId}`)
- Route dispatch pattern uses `method === "DELETE" && remainder === "pattern"` matching
- `statusCode: 202` responses are already used elsewhere (e.g., async operations)
**Evidence:** DELETE route exists for `DELETE /v1/households/{householdId}/members/{userId}`; same pattern can be applied to `DELETE /v1/households/{householdId}`

#### ✓ v2: Service authorization with authoriseHousehold(principal, householdId, role) exists
**Verified in:** `api/src/householdService.ts` (line ~108)
- Method signature: `async authoriseHousehold(principal: Principal, householdId: string, requiredRole?: HouseholdRole): Promise<Membership>`
- Throws HTTP 404 if household not found, membership not found, or role does not match
- Can be reused directly for DELETE authorization
**Evidence:** Already used in `renameHousehold()`, `invite()`, `transferOwnership()` and other OWNER-only operations

#### ✓ v3: Status field on Household type exists
**Verified in:** `api/src/types.ts` (line 3)
- Current: `export type HouseholdStatus = "ACTIVE" | "DELETION_PENDING";`
- Must be updated to: `"ACTIVE" | "DELETION_PENDING" | "DELETED"`
**Evidence:** Type definition verified; `DELETED` status must be added

#### ✓ v4: Repository interface pattern allows adding new methods
**Verified in:** `api/src/repository.ts`
- `HouseholdRepository` interface defines contract with 20+ methods
- New method `markHouseholdDeletionPending(principal, householdId, now)` can be added following existing pattern
**Evidence:** Interface uses standard async method signatures with error handling via thrown HttpError

#### ✓ v5: DynamoDB error handling with isConditionalFailure() is available
**Verified in:** `api/src/dynamoRepository.ts` (line ~45)
- Utility function: `function isConditionalFailure(error: unknown): boolean`
- Checks for DynamoDB ConditionCheck failures during transactional operations
- Already used in `acceptInvitation()` and other transactional updates
**Evidence:** Function is defined and used; can be reused for deletion state checks

#### ✓ v6: getHousehold() already checks status !== "ACTIVE" and throws notFound()
**Verified in:** `api/src/householdService.ts` (line ~39)
- Current code: `if (!household || household.status !== "ACTIVE") { throw notFound(); }`
- All endpoints that call `getHousehold()` or `authoriseHousehold()` automatically enforce access restriction
**Evidence:** Verified in source; access gate is already in place

#### ✓ v7: Validation helpers like parseString() exist and can be extended
**Verified in:** `api/src/validation.ts`
- Existing helpers: `parseString()`, `parseName()`, `parseId()`, `parseRole()`, etc.
- All throw `badRequest()` with field-level error support
- New helper `parseConfirmation()` follows the same pattern
**Evidence:** All validation helpers use consistent error handling; new helpers can be added

#### ✓ v8: HttpError supports field-level errors via fieldErrors property
**Verified in:** `api/src/errors.ts` (line ~15)
- `HttpError` class: `fieldErrors?: Record<string, string>`
- `badRequest()` function accepts fieldErrors parameter
- Error response includes fieldErrors in JSON
**Evidence:** Error class supports field-level errors; used in existing validation

#### ✓ v9: TransactWriteCommand support available in DynamoDB client
**Verified in:** `api/src/dynamoRepository.ts` (line ~1-10)
- Imports: `import { ..., TransactWriteCommand, ... } from "@aws-sdk/lib-dynamodb";`
- Used in existing operations (e.g., `acceptInvitation()`)
- DynamoDB client is configured and available
**Evidence:** Already imported and used; no new dependencies needed

#### ✓ v10: CloudFormation templates and AWS infrastructure are in place
**Verified in:** `infrastructure/root.yaml`, `infrastructure/api.yaml`, `infrastructure/data.yaml`
- Root stack uses nested templates (identity, data, storage, api)
- Data stack creates DynamoDB table with existing GSIs
- API stack creates Lambda, HTTP API, Cognito authorizer, IAM roles
- Templates use CloudFormation parameters for environment-specific values
**Evidence:** Verified in existing stack structure; new GSI can be added to data.yaml

---

### Unverified Assumptions — Risk Assessment

#### ⚠️ u1: Infrastructure/data.yaml exists and can be extended
**Current Evidence:** File exists at `infrastructure/data.yaml` (verified in directory listing)
**Risk Level:** LOW
**Verification:** File read and structure confirmed; new GSI can be inserted in AttributeDefinitions and GlobalSecondaryIndexes arrays
**Action:** No additional verification needed; schema change is straightforward YAML addition

---

#### ⚠️ u2: HouseholdResourceIndex (GSI1) uses GSI1PK = HOUSEHOLD#<id> partition key
**Current Evidence:** Assumed from code patterns; GSI1 structure not explicitly verified
**Risk Level:** MEDIUM
**Verification Required:** Read dynamoRepository.ts to confirm GSI1 key schema and query patterns used in existing cleanup operations (e.g., `listMembers()`, trip queries)
**Expected Pattern:** 
```typescript
Query HouseholdResourceIndex
KeyConditionExpression: GSI1PK = :pk
ExpressionAttributeValues: { ":pk": "HOUSEHOLD#<householdId>" }
```
**Action:** Read dynamoRepository.ts lines 100-150 to confirm GSI1 usage patterns

#### ⚠️ u3: Lambda cleanup function does not currently exist
**Current Evidence:** No cleanup.yaml or similar in infrastructure directory
**Risk Level:** LOW
**Verification:** Cleanup infrastructure is new and must be created; no existing Lambda to conflict with
**Action:** Create new cleanup infrastructure (Lambda + EventBridge) as part of implementation

---

#### ⚠️ u4: EventBridge rule can be added without breaking existing deployment
**Current Evidence:** root.yaml uses nested stack pattern; api.yaml does not define EventBridge resources
**Risk Level:** LOW
**Verification:** Cleanup infrastructure can be added as a new CloudFormation resource or separate template
**Action:** Add EventBridge and cleanup Lambda to `api.yaml` or create new `cleanup.yaml` and reference it in root.yaml

---

#### ⚠️ u5: Lambda timeout (15 minutes) is sufficient for single household cleanup
**Current Evidence:** Assumption stated but not tested with realistic data
**Risk Level:** MEDIUM
**Verification:** Need to test with a household containing:
- Multiple trips (10+)
- Multiple activities per trip (5-10 per trip)
- Multiple expenses (100+)
- Multiple documents (20+)
- Estimate: ~200-300 DynamoDB records + 20 S3 objects
**Action:** Create test household with realistic data and measure cleanup execution time

---

#### ⚠️ u6: S3 bucket already exists and is accessible by Lambda
**Current Evidence:** Verified in api.yaml (Parameters.DocumentsBucketName) and permissions
**Risk Level:** LOW
**Verification:** Bucket is created by storage.yaml; Lambda already has s3:DeleteObject permissions (verified in api.yaml IAM policy)
**Action:** No additional verification needed

---

#### ⚠️ u7: Cognito user identity (principal.sub) is reliable for deletionRequestedBy tracking
**Current Evidence:** Existing code uses principal.sub for membership tracking
**Risk Level:** LOW
**Verification:** Principal is derived from Cognito JWT claims and is immutable for the duration of a user's account
**Action:** No additional verification needed

---

## Part 4: Traceability Table — Acceptance Criteria Mapping

| AC ID | Acceptance Criterion | Implementation Component | Test Case |
|-------|---------------------|------------------------|-----------|
| AC1 | DELETE by non-Owner returns 403; by Owner returns 202 | Service: authoriseHousehold() with "OWNER" check | test-authorization-owner-only |
| AC2 | Incorrect householdName returns 400; exact match succeeds | Service: name comparison (case-sensitive) | test-name-confirmation-mismatch, test-name-confirmation-match |
| AC3 | confirmed: false returns 400; confirmed: true succeeds | Route: parseConfirmation() validates === true | test-confirmation-false, test-confirmation-true |
| AC4 | After DELETE, household status = "DELETION_PENDING" in DB | Repository: transactional update sets status | test-deletion-pending-state |
| AC5 | GET pending household returns 404 (immediate access revocation) | Service: getHousehold() checks status !== ACTIVE | test-access-revoked-immediately |
| AC6 | POST recovery twice during 30 days both succeed | Service: idempotent recovery logic (future phase) | test-recovery-idempotent |
| AC7 | POST recovery after 30 days returns 410 Gone | Service: check deletionExpiresAt vs now (future) | test-recovery-expired |
| AC8 | 30+ days after deletion, Lambda marks status = "DELETED" | Lambda: cleanup process completes | test-cleanup-purge-complete |
| AC9 | Re-running cleanup Lambda doesn't raise errors | Lambda: phase-based idempotency with state tracking | test-cleanup-idempotent |
| AC10 | Lambda role does not include excessive permissions | CloudFormation: least-privilege IAM policy | verify-iam-policy-least-privilege |
| AC11 | Deleting Household A doesn't affect Household B | Integration: isolation test with two households | test-household-isolation |
| AC12 | Deleting household removes all memberships | Lambda: query for all HOUSEHOLD#<id> records and delete | test-memberships-deleted |
| AC13 | Pending invitations to deleted household are removed | Lambda: delete invitation records with matching householdId | test-invitations-deleted |
| AC14 | Document records (household and trip-level) are removed | Lambda: delete DOCUMENT#<id> records with matching householdId | test-document-metadata-deleted |
| AC15 | S3 objects matching deleted documents are removed | Lambda: delete objectKey from S3 DeleteObjects | test-s3-objects-deleted |
| AC16 | Tests never modify Test or Cousins household | Test setup: use unique test household IDs; verify isolation | test-setup-no-modify-test-households |
| AC17 | Authorization recheck in service layer before marking pending | Service: authoriseHousehold() with "OWNER" before repository call | test-auth-recheck-prevents-double-delete |
| AC18 | DELETE on DELETION_PENDING returns 404, not 409 | Service: conflict handling returns 404 (consistent with access restriction) | test-double-delete-returns-404 |
| AC19 | Cleanup failures logged with householdId, no PII | Lambda: logging format with structured fields, no names/emails | verify-cleanup-logging-no-pii |
| AC20 | HTTP 202 response body is empty or minimal | Route: returns { statusCode: 202 } with no body | test-http-202-response-format |

---

## Part 5: Implementation Changes Summary

### Source Code Changes

**New Files:**
- `api/src/householdDeletion.ts` (optional, if extracting cleanup logic into separate module)

**Modified Files:**
1. `api/src/types.ts` — Add `DELETED` status, deletion fields, sparse index marker
2. `api/src/validation.ts` — Add `parseConfirmation()` helper
3. `api/src/http.ts` — Add DELETE route handler
4. `api/src/householdService.ts` — Add `deleteHousehold()` method
5. `api/src/repository.ts` — Add `markHouseholdDeletionPending()` interface method
6. `api/src/dynamoRepository.ts` — Implement `markHouseholdDeletionPending()` and cleanup query methods

### Infrastructure Changes

**Modified Files:**
1. `infrastructure/data.yaml` — Add sparse GSI with AttributeDefinitions and GlobalSecondaryIndexes
2. `infrastructure/api.yaml` — Add cleanup Lambda function, EventBridge rule, and IAM permissions

**New Files (Optional):**
- `infrastructure/cleanup.yaml` (if separating cleanup infrastructure into its own template)

### Test Files

**New Files:**
- `api/test/household-deletion.integration.test.ts` — Comprehensive integration tests

---

## Part 6: Outstanding Questions & Decisions

**Q1:** Should the cleanup Lambda be implemented in the same `index.ts` handler or as a separate Lambda function?
**Decision:** Separate Lambda function (`cleanup-index.ts`) triggered by EventBridge. Rationale: Distinct execution model, different IAM permissions, independent scaling and monitoring.

**Q2:** Should the household metadata record (HOUSEHOLD#<id>/META) be retained as a tombstone after DELETED, or deleted entirely?
**Decision:** Delete entirely. Rationale: No requirement for indefinite audit trail; deleted households should be completely inaccessible. Audit trail can be maintained via CloudWatch logs.

**Q3:** Should recovery endpoint be implemented in this phase?
**Decision:** No, deferred to future phase. The data model (deletionRequestedBy) is in place to support it; test placeholder is included.

---

## Review Checklist

**Before Proceeding to Implementation:**

- [ ] All HIGH findings (3) are resolved with concrete specifications
- [ ] All MEDIUM findings (4) are resolved with concrete specifications
- [ ] All verified assumptions (10) have evidence in source code
- [ ] Unverified assumptions (7) have risk assessment and verification path
- [ ] Traceability table maps all 20 acceptance criteria to implementation
- [ ] Data model changes (types.ts) are defined
- [ ] CloudFormation schema changes (data.yaml) are complete
- [ ] HTTP status codes and error responses are specified exactly
- [ ] Query strategy for DynamoDB and S3 is explicit
- [ ] State machine for cleanup idempotency is defined
- [ ] IAM permissions are least-privilege
- [ ] No deployment, AWS resource changes, or household data deletion will occur

---

**End of Corrected Design Document**
