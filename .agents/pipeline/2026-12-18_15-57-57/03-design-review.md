# Design Review: Replace SES Invitations with Pending Household Memberships

**Review Status:** DESIGN REQUIRES CHANGES

---

## Findings

### HIGH Severity

1. **Ambiguous activation trigger and idempotency rules**
   - **Location:** Section 2, "Activation Through the Existing Profile Flow"
   - **Problem:** The design states activation happens "in `ensureProfile()` ... after ensuring the profile record exists," but this is imprecise. The design does not specify whether activation occurs during every call to `ensureProfile()` or only on first activation. If every call queries for and activates pending memberships, the query cost may be significant for users with many households. If only first activation, the design must define state to track completion and prevent repeated queries.
   - **Concrete Fix:** Clarify the activation strategy:
     - Option A: Query and activate on every `ensureProfile()` call. This is stateless and idempotent but incurs a query cost per authenticated request until all pending memberships are activated. Document the expected query cost and lifetime (e.g., "each pending membership triggers one query per request until activated, expected to clear within hours or days after user registration").
     - Option B: Activate only on first profile creation (new user path). Store a flag on the user profile record (e.g., `pendingMembershipsProcessed: true`) to skip subsequent queries. This is more efficient but adds state management complexity.
     - Choose and document the strategy clearly in the final design.

2. **Missing concrete definition of "idempotent success" for concurrent activation**
   - **Location:** Section 6, "Idempotency and Concurrent Activation"
   - **Problem:** The design states "If the condition fails (user already has an active membership), catch the conditional failure and return success (idempotent)." However, it does not specify what error code the conditional write throws, how the code distinguishes this from other failures, or what "success" looks like to the caller. If two concurrent requests arrive and one loses the conditional race, the loser must silently treat the conditional failure as success, but the design does not show the try-catch or error classification logic.
   - **Concrete Fix:** Add pseudocode or explicit error handling:
     ```
     try {
       create active membership with ConditionExpression: "attribute_not_exists(PK where PK = USER#{userId}, SK = HOUSEHOLD#{householdId})"
     } catch (ConditionalCheckFailedException) {
       // User is already an active member; this is idempotent success
       return success response
     }
     ```
     Explicitly name the exception type DynamoDB throws and confirm the implementation catches and classifies it correctly.

3. **Email normalisation is not verified as already implemented in the codebase**
   - **Location:** Section 8, "Email Normalisation Consistency" and throughout design
   - **Problem:** The design repeatedly states "uses `normaliseEmail()` from `validation.ts`: trim whitespace and lowercase" and assumes this function already exists and is used consistently. The actual `validation.ts` file contains a `normaliseEmail()` function, but the existing `householdService.invite()` does not call it; instead, it stores the raw email in `Invitation` after normalising only for the HMAC key. The existing `acceptInvitation()` uses `requireVerifiedEmail()` which calls `normaliseEmail()`. The design must verify that the new pending membership flow uses `normaliseEmail()` consistently at both creation and activation, and that the existing invitation flow's handling does not conflict.
   - **Concrete Fix:** Verify the actual normalisation steps:
     1. In `householdService.invite()` before calling `repository.createInvitation()`, call `const normalisedEmail = normaliseEmail(rawEmail)` and pass that to the repository.
     2. In `repository.createPendingMembership()`, store both `email` (original) and `normalisedEmail` (normalised) in the DynamoDB item.
     3. In `ensureProfile()` during activation, call `const normalisedEmailFromCognito = normaliseEmail(principal.email)` and match against `normalisedEmail` stored in the pending membership.
     4. Document that `normaliseEmail()` is the single source of truth and add a test that verifies case-insensitive and whitespace-insensitive matching.

4. **Missing specification of ensureProfile() query and return contract**
   - **Location:** Section 2, "Activation Through the Existing Profile Flow"
   - **Problem:** The design states ensureProfile() will query for pending memberships with `PK = HOUSEHOLD#{householdId}` and `SK begins_with PENDING#EMAIL#`. However, `ensureProfile()` currently takes a `Principal` parameter and operates on the user level (PK: `USER#{userId}`). The design does not explain how `ensureProfile()` knows which households to query for. If it queries all households for a user (by scanning user-scoped pending memberships), the query pattern and performance characteristics are not specified. If it queries household-scoped pending memberships, it would require a different access pattern or index.
   - **Concrete Fix:** Clarify the query strategy:
     - Option A: Store pending memberships with a composite key allowing reverse lookup by user (e.g., a GSI with `PK: USER#{userId}` and `SK: PENDING#HOUSEHOLD#{householdId}#EMAIL#{emailKey}`). This requires a new GSI.
     - Option B: Store pending memberships only with household scope (`PK: HOUSEHOLD#{householdId}`, `SK: PENDING#EMAIL#{emailKey}`) and have `ensureProfile()` query a list of pending households from a separate "pending invitations by user" record (e.g., `PK: USER#{userId}`, `SK: PENDING_HOUSEHOLDS`). This requires maintaining a separate record.
     - Option C: During activation, have the caller (e.g., `householdService.getProfile()`) explicitly query pending memberships for each known household. This is simpler but requires business logic changes.
     - Choose and document the access pattern. If a GSI is required, this is an infrastructure change and must be approved separately.

5. **Unclear what prevents duplicate active membership creation during concurrent activation**
   - **Location:** Section 6, "Idempotency and Concurrent Activation"
   - **Problem:** The design states "use a conditional DynamoDB write to create the active membership only if the user is not already a member" with example ConditionExpression `"attribute_not_exists(PK) where PK = USER#{userId}, SK = HOUSEHOLD#{householdId}"`. However, DynamoDB ConditionExpression syntax does not support `where` clauses; the correct syntax is simply a condition on the key being written. The design must clarify the exact ConditionExpression, explain what item already exists (the active membership), and verify that the conditional write logic correctly prevents duplicates.
   - **Concrete Fix:** Specify the exact DynamoDB PutItem conditional write:
     ```
     PutItem(
       Key: { PK: "USER#{userId}", SK: "HOUSEHOLD#{householdId}" },
       ConditionExpression: "attribute_not_exists(PK)",
       Item: { ... membership fields ... }
     )
     ```
     This will fail only if the item already exists. Add a note that if the item exists, the second concurrent request catches the ConditionalCheckFailedException and returns success (idempotent).

### MEDIUM Severity

6. **Frontend API response design conflicts with stated backward compatibility**
   - **Location:** Section 4, "Frontend API Response"
   - **Problem:** The design states "The `InvitationResponse` type will no longer include `token` and `invitationUrl` fields (they remain optional in the type definition for backward compatibility, but will not be populated)." However, the type definition in `types.ts` shows:
     ```typescript
     export interface InvitationResponse extends Invitation {
       token?: string;
       invitationUrl?: string;
     }
     ```
     If the backend stops populating these fields, the frontend type definitions must remain unchanged, but the caller code that expects these fields may break. The design does not explain how the frontend will handle receiving an Invitation without `token` and `invitationUrl`, or whether the UI code that currently uses these fields will be updated.
   - **Concrete Fix:** Clarify the backward compatibility story:
     - Option A: Keep the type unchanged (fields optional). Frontend code that checks for `token` before using it will continue to work. Explicitly document that UI code should check `if (response.invitationUrl) { showInvitationLink(...) }` and gracefully handle undefined URLs.
     - Option B: Deprecate the fields in a new response type (e.g., `PendingMembershipResponse`) and update frontend to handle both old and new response shapes. This requires separate endpoints or response type negotiation.
     - Choose one and document the frontend update requirements clearly.

7. **Design does not specify how `createPendingMembership` repository method signature differs from or relates to existing `createInvitation`**
   - **Location:** Section 3, "Modified Files and Integration Points"
   - **Problem:** The design introduces a new repository method `createPendingMembership()` but does not specify whether it replaces or supplements `createInvitation()`. The design also states that `householdService.invite()` will call `createPendingMembership()` instead of the old token-based flow, but the repository interface still includes both. If both methods coexist, the design must clarify their responsibilities and prevent the old token-based path from being accidentally invoked.
   - **Concrete Fix:** Clarify the migration strategy:
     - Option A: Replace `createInvitation()` with `createPendingMembership()`. Remove the old method from the interface. Update all callers. Document that this is a breaking change.
     - Option B: Keep both methods for now. `createInvitation()` continues to handle token-based invitations (deprecated). Add `createPendingMembership()` as new. Document which callers use which method and add a comment warning developers not to mix them.
     - Option C: Have `householdService.invite()` check a feature flag or configuration to decide which method to call. This requires feature flag infrastructure.
     - Choose and implement clearly.

8. **Activation skips pending membership for deleted household, but state is left inconsistent**
   - **Location:** Section 7, "Household Deletion Compatibility"
   - **Problem:** The design states "When a household is marked for deletion ... pending memberships must not be activated. The activation flow checks the household status before creating the active membership." However, it does not specify what happens to the pending membership record itself. If a pending membership exists, the user registers, and the household is deleted before the user's first request, the pending membership remains in DynamoDB with status "PENDING" and is never activated or cleaned up. This creates orphaned records. The design should specify whether these records are:
     1. Left as-is (orphaned, never cleaned up)
     2. Automatically marked for deletion when household deletion completes
     3. Returned to the user in a "pending but not activatable" state
   - **Concrete Fix:** Add a note:
     "When a household transitions to DELETED status, pending memberships associated with that household will not activate. The pending membership records remain in DynamoDB but will never be promoted to active. Future phases may implement cleanup of orphaned pending memberships. For the MVP, this is acceptable behavior: the user will not see the household in their list, and the pending membership record will be inert."

9. **Missing revoke endpoint and UI specification**
   - **Location:** Section 5, "Frontend UI Changes"
   - **Problem:** The design mentions "Owner can revoke pending memberships (button to call DELETE `/v1/households/{householdId}/pending-memberships/{pendingMembershipId}` or similar)" but does not add this endpoint to the HTTP routes in Section 3. The design does not specify whether this endpoint is implemented in this phase or deferred. If implemented, the HTTP handler, service method, and repository method must be designed. If deferred, the design should explicitly state so.
   - **Concrete Fix:** Add to Section 3:
     - Either: "Implementation of the revoke pending membership endpoint is deferred to a future phase. For now, only the display of pending members is required."
     - Or: Add the HTTP route to the `http.ts` dispatch handler:
       ```
       if (method === "DELETE" && remainder.startsWith("pending-memberships/")) {
         const pendingMembershipId = parseId(...);
         await service.revokePendingMembership(principal, householdId, pendingMembershipId);
         return { statusCode: 204 };
       }
       ```
       Add the service method and repository method signatures.

10. **Email key lookup pattern uses HMAC but design does not clarify retention or rotation**
    - **Location:** Section 1, "PendingMembership Type and Data Model"
    - **Problem:** The design states "emailKey is derived using the existing `EmailKeyProvider` HMAC pattern to avoid storing plaintext email lookups in partition keys." However, the design does not specify how `EmailKeyProvider` is used, whether the secret is rotated, or whether pending membership records will become inaccessible if the secret is rotated (similar to how existing invitation tokens would be invalidated). The design should clarify this risk.
    - **Concrete Fix:** Add a note:
      "The HMAC email key is derived using the same `EmailKeyProvider` and secret as existing invitations. If the email key secret is rotated, pending membership records with old email keys will become inaccessible via HMAC lookup but will remain in DynamoDB. Future activation attempts will use the current secret and may not find old pending memberships. This is acceptable for MVP; consider implementing email key rotation with a grace period in future phases if necessary."

---

## Verified Assumptions

1. **Email normalisation function exists:** `normaliseEmail()` is implemented in `validation.ts` and trims whitespace and lowercases input using `toLocaleLowerCase("en-US")`. ✓

2. **Existing authentication middleware extracts Principal from JWT:** The HTTP layer calls `principalFromClaims()` to parse JWT claims into a `Principal` object with `sub`, `email`, `emailVerified`, and `displayName`. ✓

3. **DynamoDB repository pattern uses composite keys:** Existing code uses `PK` and `SK` with patterns like `USER#{userId}` and `HOUSEHOLD#{householdId}`, and uses `queryIndex()` to support `begins_with()` queries. ✓

4. **Existing `ensureProfile()` creates or retrieves user profile:** The method checks for and creates a user profile record with status "ACTIVE". ✓

5. **Invitation acceptance validates verified email:** The `acceptInvitation()` method checks `principal.emailVerified === true` and matches the invitation's normalised email against the principal's verified email. ✓

6. **Household deletion is tracked with status field:** Households have a `status` field that can be "ACTIVE", "DELETION_PENDING", or "DELETED". ✓

7. **Repository uses conditional writes for atomic operations:** The code extensively uses DynamoDB `ConditionExpression` and `TransactWrite` to ensure atomicity (e.g., in `createInvitation()`, `acceptInvitation()`). ✓

8. **Role types are consistent:** `InvitationRole` is `Exclude<HouseholdRole, "OWNER">`, so it can only be "MEMBER" or "VIEWER". ✓

---

## Unverified / Wrong Assumptions

1. **Design assumes `emailKey` can be reused for pending membership lookups without collision.**
   - **Status:** UNVERIFIED
   - **Issue:** The design assumes the HMAC-derived `emailKey` from the existing `EmailKeyProvider` can be reused as a sort key component for pending memberships (`SK: PENDING#EMAIL#{emailKey}`). However, the existing invitation flow uses `emailKey` to create a lock record at `SK: INVITEEMAIL#{emailKey}` and uses this to enforce one-pending-invitation-per-email per household. If the new pending membership flow also uses `emailKey`, there could be contention or collision. The design must verify that the existing lock pattern and the new pending membership pattern coexist without conflict.
   - **Fix Required:** Confirm that:
     - Existing invitations use `SK: INVITEEMAIL#{emailKey}` for the lock record.
     - New pending memberships will use `SK: PENDING#EMAIL#{emailKey}` for the data record.
     - These are distinct and do not conflict.
     - Or, choose a different key structure for pending memberships (e.g., `SK: PENDING#MEMBERSHIP#{id}`) and store the email key separately for lookups.

2. **Design assumes no new GSI is required for pending membership queries.**
   - **Status:** UNVERIFIED (likely WRONG)
   - **Issue:** The design states "requires no new GSI; existing query patterns support this," but the query pattern for activation is unclear (see Finding 4). If `ensureProfile()` must query pending memberships by user, the current DynamoDB schema (with user-scoped PK and household-scoped SK) does not support this without a GSI or separate index. The design must verify the actual query pattern against the schema or accept that a GSI is required.
   - **Fix Required:** Confirm the activation query strategy (see Finding 4 fixes). If a GSI is needed, update the design and obtain approval for the infrastructure change.

3. **Design assumes `householdService.requireActiveProfile()` can be extended to handle activation.**
   - **Status:** WRONG
   - **Issue:** The design refers to extending `ensureProfile()` to activate pending memberships. However, the actual code has two separate methods:
     - `householdService.requireActiveProfile()` (private method) calls `repository.ensureProfile()` and throws if profile is not ACTIVE.
     - `householdService.getProfile()` (public method) calls `requireActiveProfile()` and returns the profile.
     The design must specify which method (service or repository level) performs activation and ensure the change is made at the correct layer.
   - **Fix Required:** Specify that activation occurs in `repository.ensureProfile()` before returning the profile, so that all callers (including `requireActiveProfile()` and `getProfile()`) benefit from automatic activation on first request.

---

## Summary

The design is **not ready for implementation** due to multiple unresolved ambiguities and unverified assumptions:

- **Activation mechanism is underspecified** (Finding 1): Does it happen on every request or only first request? Query cost implications are not addressed.
- **Idempotency error handling is not concrete** (Finding 2): The design does not show how to catch conditional failures and treat them as success.
- **Email normalisation consistency is not verified in context** (Finding 3): The existing code path and new code path may not align.
- **Query pattern for pending membership activation is unclear** (Finding 4): The design may require a new GSI, which is an infrastructure change not mentioned.
- **Duplicate prevention logic syntax is incorrect** (Finding 5): The ConditionExpression example is not valid DynamoDB syntax.
- **Frontend type compatibility is ambiguous** (Finding 6): The design does not explain how the frontend handles optional fields.
- **Repository method migration strategy is unclear** (Finding 7): It is not specified whether the old `createInvitation()` method is replaced or coexists.
- **Deleted household pending membership state is inconsistent** (Finding 8): Orphaned records are not addressed.
- **Revoke pending membership endpoint is unspecified** (Finding 9): It is mentioned in UI but not in backend design.
- **HMAC key collision risk is not addressed** (Unverified 1): The reuse of `emailKey` for a different purpose may conflict.
- **No GSI requirement is stated but likely incorrect** (Unverified 2): The activation query pattern likely requires a GSI.
- **Activation layer (service vs. repository) is ambiguous** (Unverified 3): The design refers to `ensureProfile()` but the actual code structure differs.

**Recommendation:** The designer should address Findings 1, 2, 3, 4, 5, 7 and Unverified issues 1 and 2 before resubmission. Findings 6, 8, 9 are lower priority but should also be clarified.

