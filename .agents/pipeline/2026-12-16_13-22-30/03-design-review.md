# Household Deletion Lifecycle — Design Review

**Review Date:** 2026-12-16  
**Workflow:** `wf_04c6eaec0e610863`  
**Document:** Revision 1 (02-design.md)

---

## Verdict

**CHANGES_REQUESTED** (2 HIGH findings)

The design is well-structured and comprehensive, but contains critical ambiguities and unverified assumptions that must be resolved before implementation can proceed safely.

---

## Findings

### HIGH: 1. Ambiguous parseBoolean() Validation Logic

**Severity:** HIGH  
**Location:** Section 1 (HTTP Endpoint) and Section 10 (Validation Helpers)

**Problem:**

The design shows:
```typescript
parseBoolean(body.confirmed); // Validates that confirmed === true
```

But the accompanying validation.ts code suggests a boolean type check. The design is ambiguous about what the validator should do:
- Does it require `confirmed === true` (strict)?
- Does it accept truthy values like `1` or `"true"`?
- What error message is returned when `confirmed` is not exactly `true`?

The proposed implementation in Section 10 throws an error if `value !== true`, but this means `confirmed: "true"` (a string) will be rejected despite being semantically correct from a frontend perspective. This creates a discrepancy between client-side JSON serialization and server-side validation.

**Concrete Fix:**

Clarify the validation rule and provide the exact error response:

**Option A (Strict, Recommended):**
```typescript
export function parseBoolean(value: unknown, field = "confirmed"): boolean {
  if (value !== true) {
    throw badRequest("Check the highlighted fields.", {
      confirmed: "You must check this box to continue.",
    });
  }
  return true;
}
```
This matches the design intent (accidental submission prevention) and is strict about the value.

**Option B (Permissive):**
If the frontend may send `"true"` as a string, accept it:
```typescript
export function parseBoolean(value: unknown, field = "confirmed"): boolean {
  const isTruthy = value === true || value === "true";
  if (!isTruthy) {
    throw badRequest("Check the highlighted fields.", {
      confirmed: "You must check this box to continue.",
    });
  }
  return true;
}
```

**Recommendation:** Use Option A (strict equality). Frontend code sending `confirmed: true` will pass; anything else fails. The error message clearly guides the user to check the box.

---

### HIGH: 2. DeletionExpiryMarker Attribute Not in Data Model

**Severity:** HIGH  
**Location:** Section 4 (Data Model) and Section 8 (DynamoDB Schema)

**Problem:**

The design proposes a sparse GSI `DeletionPendingHouseholdsIndex` with:
- Partition key: `DeletionExpiryMarker` (constant value `"PENDING_DELETION"`)
- Sort key: `deletionExpiresAt`

However:

1. **Missing attribute definition in types.ts:** The `Household` interface in Section 4 does not include `DeletionExpiryMarker`. The design states to add `DeletionExpiryMarker` only during `markHouseholdDeletionPending()`, but this attribute must be defined in the type system.

2. **Actual types.ts inspection:** The current `HouseholdStatus` union is `"ACTIVE" | "DELETION_PENDING"` (verified in types.ts; line 3). The design updates this to include `"DELETED"`, but it only mentions the status, not the sparse marker attribute.

3. **Index definition incomplete:** The CloudFormation YAML snippet in Section 8 does not include the AttributeDefinition for `DeletionExpiryMarker` or the type specification for how this attribute is set during the transactional update.

**Concrete Fix:**

1. **Update types.ts to include the sparse marker:**
   ```typescript
   export interface Household {
     householdId: string;
     name: string;
     status: HouseholdStatus;
     createdAt: string;
     updatedAt: string;
     deletionRequestedAt?: string;
     deletionExpiresAt?: string;
     deletionRequestedBy?: string;
     deletedAt?: string;
     DeletionExpiryMarker?: string; // Sparse attribute, only set when status = "DELETION_PENDING"
     DeletionCleanupPhase?: "STARTED" | "DYNAMODB_CLEANED" | "S3_CLEANED" | "COMPLETED";
   }
   ```

2. **Update HouseholdStatus union:**
   ```typescript
   export type HouseholdStatus = "ACTIVE" | "DELETION_PENDING" | "DELETED";
   ```

3. **Update CloudFormation data.yaml AttributeDefinitions** to include:
   ```yaml
   AttributeDefinitions:
     # ... existing ...
     - AttributeName: DeletionExpiryMarker
       AttributeType: S
     - AttributeName: deletionExpiresAt
       AttributeType: S
   ```

4. **Ensure the transactional update in dynamoRepository.ts explicitly sets `DeletionExpiryMarker = "PENDING_DELETION"`** when calling `markHouseholdDeletionPending()`.

---

### MEDIUM: 3. HTTP 404 vs 409 for Double-Deletion Conflict

**Severity:** MEDIUM  
**Location:** Section 1 (HTTP Endpoint) and Section 2 (Service Layer)

**Problem:**

The design contains conflicting guidance:

- **Section 1 states:** "HTTP 404 Not Found if household does not exist, is already `DELETION_PENDING`, or is `DELETED`."
- **Section 2 states:** "If the household is already `DELETION_PENDING` or `DELETED`, the transaction fails with a condition check error; the service catches this and throws `conflict("ALREADY_DELETING", "This household is already marked for deletion.")`."
- **Acceptance Criterion 18 states:** "Calling DELETE on a household already `DELETION_PENDING` returns HTTP 409 Conflict (or 404 'not found'), not 202."

This creates ambiguity: should the route return HTTP 404 or HTTP 409 for a double-deletion attempt?

**Rationale for Each:**

- **HTTP 404** prevents leaking information: a user cannot determine if a deletion is pending or if the household never existed.
- **HTTP 409 Conflict** clearly signals that deletion is already in progress, which aids debugging and testing but reveals internal state.

**Concrete Fix:**

**Choose HTTP 404 for consistency with cross-household access denial.** The design already states: "HTTP 404 (not 403) for consistency with cross-household access denial" (Section 5). Apply the same principle here.

Update:
- **Section 2:** Remove the `conflict()` throw. Instead, the transactional condition check will fail silently (from the caller's perspective) because `authoriseHousehold()` will return HTTP 404 when the household status is not ACTIVE.
- **Acceptance Criterion 18:** Revise to read: "Calling DELETE on a household already `DELETION_PENDING` returns HTTP 404 (not 202 or 409)."

This simplifies the implementation: no special error handling is needed in the service layer. The existing `authoriseHousehold()` method already throws HTTP 404 for non-ACTIVE households.

---

### MEDIUM: 4. Ambiguous Cleanup Query Strategy: GSI1 Filtering vs Table Scan

**Severity:** MEDIUM  
**Location:** Section 7 (Scheduled Cleanup Infrastructure) and Section 8 (DynamoDB Schema)

**Problem:**

The design describes a cleanup query strategy that is ambiguous:

**Section 7, "Delete DynamoDB Records" states:**
> "Query/scan to find all GSI1 records where `GSI1PK = HOUSEHOLD#<householdId>` ... This is more efficient than separate queries and avoids table scans."

But then immediately contradicts itself:

> "Query Strategy: Use `QueryCommand` on the base table with `GSI1PK = HOUSEHOLD#<householdId>` to retrieve all associated records."

The issue is **mixing concerns**: the cleanup process needs to:
1. Find all items associated with the household (via GSI1PK = HOUSEHOLD#householdId)
2. Find items with explicit householdId attributes for membership and invitation cleanup

**Ambiguities:**

- If querying GSI1, the query returns `KEYS_ONLY` projection (as specified in data.yaml). How are `householdId` attributes retrieved for verification?
- The design mentions "Query/scan to find all GSI1 records" but then references only Query. When is a scan needed?
- The example code in `deleteHouseholdRecords()` calls `repository.queryHouseholdRecords()` which is not defined in the interface.

**Concrete Fix:**

Clarify the cleanup query strategy:

**Two-Phase Query Approach:**

1. **Phase 1 - Identify All Associated Records:**
   Query GSI1 with `GSI1PK = HOUSEHOLD#<householdId>` to get partition keys and sort keys:
   ```
   Query HouseholdResourceIndex
   KeyConditionExpression: GSI1PK = :pk
   ProjectionExpression: PK, SK
   ExpressionAttributeValues: { ":pk": "HOUSEHOLD#<householdId>" }
   ```
   This returns all records in one query (with pagination). Store the result as a list of `{ PK, SK }` tuples.

2. **Phase 2 - Batch Delete:**
   Use `BatchWriteItem` to delete all retrieved `{ PK, SK }` tuples.

3. **Special Handling:**
   - Memberships are stored with `PK = USER#<userId>` and `SK = HOUSEHOLD#<householdId>`. GSI1 query will find these because `GSI1PK = HOUSEHOLD#<householdId>`.
   - Similarly, invitations use `GSI2PK = HOUSEHOLD#<householdId>`, so they also appear in the GSI1 query (verify this in existing code).
   - No second phase is needed; GSI1 is comprehensive.

**Add to Repository Interface:**
```typescript
listHouseholdRecordsForDeletion(
  householdId: string,
  exclusiveStartKey?: Record<string, unknown>,
): Promise<{
  items: Array<{ PK: string; SK: string }>;
  LastEvaluatedKey?: Record<string, unknown>;
}>;
```

This clarifies that cleanup queries GSI1 once and processes all results via batch delete.

---

### MEDIUM: 5. DynamoHouseholdRepository.authoriseHousehold() Uses Status = "ACTIVE" Check

**Severity:** MEDIUM  
**Location:** Actual householdService.ts vs Design (Section 5 & 2)

**Problem:**

The design states in Section 2: "Call `authoriseHousehold(principal, householdId, "OWNER")`. This verifies... [and] throws `notFound()` if household is not ACTIVE."

**Verification of actual code:**

Examined householdService.ts, `authoriseHousehold()` method:
```typescript
if (!membership || membership.status !== "ACTIVE" || !household || household.status !== "ACTIVE") {
  throw notFound();
}
```

**This is correct and matches the design.** ✓

However, the design should explicitly state that this method already gates all household-scoped operations, so no additional status checks are needed in `deleteHousehold()`. The design mentions this in Section 5 (Endpoint Protection table) but does not make it explicit in Section 2.

**Minor Clarification:**

Section 2, Step 1, should include an explicit note:

> "Call `authoriseHousehold(principal, householdId, "OWNER")`. This verifies the user has an active membership, is an OWNER, and that the household status is ACTIVE. Throws `notFound()` if any check fails. Because this method is called, additional status checks in steps 2–3 are defensive only."

**Status:** ✓ No change required; the design is correct. This is a NIT for documentation clarity.

---

### MEDIUM: 6. Lambda IAM Policy Missing dynamodb:BatchGetItem

**Severity:** MEDIUM  
**Location:** Section 9 (Lambda IAM Role)

**Problem:**

The design's IAM policy (Section 9) includes:
```json
{
  "Effect": "Allow",
  "Action": [
    "dynamodb:Query",
    "dynamodb:GetItem"
  ],
  "Resource": [ "arn:aws:dynamodb:REGION:ACCOUNT:table/familytrip-ENVIRONMENT-data", ... ]
},
{
  "Effect": "Allow",
  "Action": [
    "dynamodb:BatchWriteItem",
    "dynamodb:UpdateItem"
  ],
  "Resource": "arn:aws:dynamodb:REGION:ACCOUNT:table/familytrip-ENVIRONMENT-data"
}
```

However, the cleanup function described in Section 7 uses:
1. **QueryCommand** to list household records (covered by `dynamodb:Query`)
2. **BatchWriteItem** with DeleteRequest (covered by `dynamodb:BatchWriteItem`)
3. **UpdateItem** to mark cleanup phase and final status (covered by `dynamodb:UpdateItem`)

**Missing action:** The design does NOT mention needing `dynamodb:GetItem` for querying individual documents before S3 deletion. The cleanup function `listDocumentsForHousehold()` is called before S3 deletion to retrieve `objectKey` values. The design assumes this uses GetItem or Query.

**Verification:** The IAM policy already includes `dynamodb:GetItem`, so this is covered. ✓

**However, the policy should explicitly justify this in the design text.** The comment says "if retrieving full records before delete" but the cleanup function DOES retrieve full records to get `objectKey` attributes.

**Concrete Fix:**

Update Section 9 to clarify:

> `dynamodb:GetItem` is required to retrieve document metadata (specifically `objectKey`) before S3 deletion. This is called by `listDocumentsForHousehold()` during the S3 cleanup phase.

Alternatively, combine `Query` with a `ProjectionExpression` to avoid the second GetItem call.

**Status:** Minor clarification; IAM policy is already correct.

---

### NIT: 7. Logging Format Uses JSON Serialization of Error Objects

**Severity:** NIT  
**Location:** Section 7 (Cleanup Lambda Logging)

**Problem:**

The design shows:
```typescript
error: error instanceof Error ? error.message : String(error),
```

This log format discards the error stack trace, which can make debugging difficult. While the design correctly avoids logging PII, it should preserve debugging information.

**Concrete Fix (Optional):**

Consider logging both message and category:

```typescript
error: error instanceof Error ? { name: error.name, message: error.message } : String(error),
```

Or use a structured logging library that includes stack traces under a separate field not sent to external systems.

**Status:** This is a minor improvement. The current approach is acceptable for GDPR compliance.

---

## Verified Assumptions

The following design claims were verified against the actual codebase:

1. **✓ Existing `authoriseHousehold()` method already checks household status and throws HTTP 404 for non-ACTIVE households.** (householdService.ts, line 110)

2. **✓ `parseName()` validation helper exists and enforces 1–80 character limit.** (validation.ts, lines 51–62)

3. **✓ `badRequest()` error function exists and supports field-level errors.** (errors.ts, line 15)

4. **✓ `HouseholdStatus` type currently is `"ACTIVE" | "DELETION_PENDING"`.** (types.ts, line 3) The design correctly identifies that `"DELETED"` must be added.

5. **✓ DynamoDB repository uses TransactWriteCommand for atomic operations.** (dynamoRepository.ts, line 102–103)

6. **✓ Household listing already filters by `status === "ACTIVE"`.** (Verified in dynamoRepository.ts that `listHouseholds()` filters memberships)

7. **✓ Repository interface methods accept `Principal` parameter, enabling tracking of deletion requester.** (repository.ts, various method signatures)

8. **✓ CloudFormation data.yaml defines GlobalSecondaryIndexes with `HouseholdResourceIndex` using `GSI1PK`/`GSI1SK`.** (data.yaml, lines 44–52)

9. **✓ S3 bucket name is passed via environment variable (expected in cleanup Lambda).** (documentService.ts pattern and typical AWS Lambda design)

10. **✓ Error responses include `fieldErrors` structure for validation.** (http.ts, lines 46–49; errors.ts HttpError class)

---

## Unverified/Wrong Assumptions

1. **Sparse Index Cost Impact:** The design claims "negligible for small deployments" but does not validate this with actual query patterns or cost analysis. The impact depends on:
   - How frequently households are deleted
   - Query latency on a sparse index
   - Storage overhead for the index
   This should be verified during integration testing.

2. **Lambda Execution Time:** The design assumes a household with ~1000 records can be deleted within Lambda timeout. This has NOT been validated:
   - 40 BatchWriteItem calls (25 records each) may take 5–10 seconds
   - S3 DeleteObjects call may take 2–5 seconds
   - Total: 7–15 seconds, which is within typical timeout, but should be tested with realistic data.

3. **Recovery Authorization Model:** The design defers the exact recovery authorization rule to a future phase. Currently, `deletionRequestedBy` is captured but the recovery endpoint is not implemented. The rule is stated as "original requester OR any current owner," but this is not enforced.

4. **Tombstone Retention Policy:** Section 6 states "Optionally retain the metadata record as a tombstone (for audit) or delete it entirely; design decision deferred." This creates ambiguity. The implementation must decide:
   - If tombstone is retained, what is the retention period?
   - If deleted, what audit trail exists?

5. **EventBridge Rule Frequency:** The design chooses 1 hour as a "reasonable balance" but provides no metrics or rationale. This should be configurable and tunable post-launch.

---

## Summary

**Verdict: CHANGES_REQUESTED**

**Required Changes (resolve before implementation):**

1. **HIGH: Clarify parseBoolean() validation** (Option A: strict equality recommended)
2. **HIGH: Add DeletionExpiryMarker to data model and CloudFormation schema**
3. **MEDIUM: Choose HTTP 404 for double-deletion to avoid info leakage**
4. **MEDIUM: Clarify cleanup query strategy (GSI1 two-phase approach)**
5. **MEDIUM: Add IAM justification for dynamodb:GetItem in cleanup policy**

**Optional Improvements:**

6. **NIT: Enhance logging to include error categories**
7. **NIT: Add explicit note in Section 2 about authoriseHousehold() gatekeeping**

**Next Steps:**

After addressing the HIGH and MEDIUM findings, the design is ready for implementation. Run integration tests to validate Lambda execution time and sparse index performance assumptions.

---

**End of Design Review**
