# FamilyTrip: Pending Household Memberships — Technical Design

## Overview

This design replaces the SES-based invitation workflow with a simpler pending membership system. When a household owner adds an email address and role, the backend creates a pending membership record. When the invitee registers with Cognito and makes their first authenticated API request with a verified email matching the pending membership email, the backend atomically activates the membership and grants access. This eliminates SES dependency, invitation tokens, acceptance links, and email delivery failures, while preserving security through JWT-verified Cognito claims and conditional DynamoDB writes to prevent race conditions.

The implementation reuses the existing DynamoDB table, repository patterns, authentication middleware, and service architecture. No new infrastructure, indexes, or AWS services are required.

## Key Design Decisions

### 1. PendingMembership Type and Data Model

A new `PendingMembership` interface will be added to `api/src/types.ts`. Pending memberships are distinct from active memberships and invitations. The DynamoDB item structure reuses the existing table with a composite sort key strategy:

```
PK: HOUSEHOLD#{householdId}
SK: PENDING#EMAIL#{emailKey}
```

Where `emailKey` is derived using the existing `EmailKeyProvider` HMAC pattern to avoid storing plaintext email lookups in partition keys. Pending membership items include:
- `householdId`: household identifier
- `normalisedEmail`: trimmed, lowercased email (duplicated for verification during activation)
- `role`: "MEMBER" or "VIEWER" (preserved from owner's intent)
- `status`: "PENDING" or "ACTIVATED" (never "ACTIVE" to distinguish from full memberships)
- `createdAt`: timestamp
- `createdBy`: userId of household owner who invited them

Storing email normalisation consistently uses the same `normaliseEmail()` function from `api/src/validation.ts`: trim whitespace and lowercase. Activation requires exact match between the normalised pending email and the normalised verified Cognito email.

**Rationale**: Reusing the same table avoids infrastructure changes and aligns with existing household and membership schema. The composite sort key with HMAC-derived email key prevents enumeration of pending emails while enabling efficient household-scoped lookups. Status field distinguishes pending from active without requiring a separate table or GSI.

### 2. Activation Through the Existing Profile Flow

Activation is integrated into the existing `ensureProfile()` method in `DynamoHouseholdRepository`. When `householdService.getProfile(principal)` is called, the flow is:

1. Call `repository.ensureProfile(principal)` to verify the profile is active.
2. Within `ensureProfile()`, after ensuring the profile record exists:
   - Extract the verified Cognito email from the principal (already trusted by authentication middleware).
   - Normalise the email using `normaliseEmail()`.
   - Query the table for all pending memberships with `PK = HOUSEHOLD#{householdId}` and `SK begins_with PENDING#EMAIL#` (requires no new GSI; existing query patterns support this).
   - For each pending membership:
     - Verify the household is still ACTIVE.
     - Verify the user is not already an ACTIVE member of that household.
     - Create an ACTIVE membership record with the user's Cognito `sub` and the pending membership's preserved role.
     - Update the pending membership status to "ACTIVATED" atomically.
3. Use a conditional DynamoDB write to ensure idempotency and prevent concurrent activation races.

**Rationale**: Placing activation in `ensureProfile()` ensures it happens on every first authenticated request without requiring a separate endpoint or synchronous task. The method is already called by `requireActiveProfile()` in every protected operation, so it naturally triggers activation early in the request lifecycle. Conditional writes prevent duplicate active memberships when two concurrent requests race to activate.

### 3. Removal of SES and Token-Based Workflows

The invite workflow changes in `householdService.invite()`:

- Remove the `randomBytes(32).toString("base64url")` token generation.
- Remove the `createHash("sha256").update(token).digest("hex")` token digest calculation.
- Remove the HMAC email key generation (this is still used for pending membership lookups, but not exposed to the frontend).
- Remove the `invitationUrl` construction (`${baseUrl}/invitations/accept#token=...`).
- Remove the `await this.mailer.sendInvitation(...)` call and its error handling.
- Instead, call a new repository method `createPendingMembership()` with householdId, normalised email, role, userId, and timestamp.

The `acceptInvitation()` endpoint remains in the codebase for backward compatibility but will only handle legacy token-based invitations (old flow). New invitations will never create tokens, so the endpoint will never match pending memberships. No new code routes to it; it is not called from the frontend in the new flow.

The `/v1/invitations/accept` HTTP route handler remains unchanged to avoid breaking the HTTP layer, but it becomes obsolete after this change. The frontend no longer uses it.

**Rationale**: Removing SES dependency and token generation simplifies the flow and eliminates HTTP 503 failure modes. Keeping `acceptInvitation()` and its route for now preserves the HTTP handler structure and prevents accidental invocation of old code paths from other frontend code. The endpoint will naturally expire from use once the frontend is updated.

### 4. Frontend API Response

The `Invitation` type in `api/src/types.ts` currently defines:
```typescript
export interface Invitation {
  invitationId: string;
  householdId: string;
  email: string;
  role: InvitationRole;
  status: "PENDING";
  expiresAt: string;
}

export interface InvitationResponse extends Invitation {
  token?: string;
  invitationUrl?: string;
}
```

For pending memberships, the response will continue to use the same `Invitation` interface (or alias to it):
- `invitationId`: UUID of the pending membership record
- `householdId`: household identifier
- `email`: normalised email from the request
- `role`: "MEMBER" or "VIEWER" as assigned
- `status`: "PENDING"
- `expiresAt`: not relevant for pending memberships, but kept for API stability; set to null or omitted

The `InvitationResponse` type will no longer include `token` and `invitationUrl` fields (they remain optional in the type definition for backward compatibility, but will not be populated).

**Rationale**: Reusing the existing `Invitation` interface avoids breaking the API contract for other fields. The frontend already handles the response; we simply stop populating token and URL fields. Backward compatibility is preserved by keeping them optional.

### 5. Frontend UI Changes

`MembersPage` will display two distinct sections:

1. **Active Members**: Current implementation, showing all active memberships with role, member name, and actions (change role, remove).
2. **Pending Members**: New section showing pending memberships with:
   - Email address (normalised display)
   - Assigned role ("Member" or "Viewer")
   - Status badge: "Pending activation" or "Waiting for sign-up"
   - Owner can revoke pending memberships (button to call DELETE `/v1/households/{householdId}/pending-memberships/{pendingMembershipId}` or similar)

Pending memberships are read-only until activated. The UI does not expose role-change actions for pending members. Once activated (user completes Cognito registration and makes first authenticated request), the membership moves from pending to active and appears in the active members section.

The existing "Invite members" form remains unchanged: owner enters email and selects role, clicks submit, sees success message "Member invited" or "Pending activation created".

**Rationale**: Clear visual separation prevents confusion between pending and active members. Read-only pending state reflects the fact that the user has not yet joined. Role assignment is immutable until join; this simplifies the data model and reduces concurrent edit conflicts.

### 6. Idempotency and Concurrent Activation

Activation must be idempotent. If two concurrent requests arrive with the same verified email, only one should create an active membership; the second should succeed without error (idempotent success).

Implementation:
- When activating, use a conditional DynamoDB write to create the active membership only if the user is not already a member: `ConditionExpression: "attribute_not_exists(PK) where PK = USER#{userId}, SK = HOUSEHOLD#{householdId}"`.
- If the condition fails (user already has an active membership), catch the conditional failure and return success (idempotent).
- Similarly, update the pending membership status to "ACTIVATED" only if it is still "PENDING": `ConditionExpression: "status = :pending"`. If already "ACTIVATED", the update fails, but we still return success because the activation has already happened.

**Rationale**: Conditional writes prevent duplicate memberships and race conditions without requiring additional locking. Idempotent success ensures retries and concurrent requests don't corrupt state.

### 7. Household Deletion Compatibility

When a household is marked for deletion (status = "DELETION_PENDING" or "DELETED"), pending memberships must not be activated. The activation flow checks the household status before creating the active membership.

If a pending membership exists for a deleted household, `ensureProfile()` will find it, attempt activation, check the household status, and skip activation if the household is not ACTIVE. The pending membership record remains in DynamoDB but is never promoted to active.

**Rationale**: Prevents granting access to deleted households. Existing household deletion tests remain unaffected because they delete active memberships, not pending ones. Pending memberships are immutable after household deletion.

### 8. Email Normalisation Consistency

All email handling across the codebase uses `normaliseEmail()` from `validation.ts`: trim whitespace and lowercase. This includes:
- When creating pending memberships: `normaliseEmail(rawEmail)` before storing.
- When activating: `normaliseEmail(principal.email)` from the verified Cognito claim, then match against `normalisedEmail` stored in the pending membership.
- When checking for duplicates during invite: query existing active memberships with normalised email to prevent creation of pending membership if the email is already an active member.

**Rationale**: Prevents email mismatches during activation (e.g., "user@example.com" vs "user@EXAMPLE.COM") and ensures consistency across the system.

## Modified Files and Integration Points

### Backend Changes

#### `api/src/types.ts`
- Add `PendingMembership` interface:
  ```typescript
  export interface PendingMembership {
    pendingMembershipId: string;
    householdId: string;
    email: string;
    normalizedEmail: string; // internal
    role: InvitationRole;
    status: "PENDING" | "ACTIVATED";
    createdAt: string;
    createdBy: string;
  }
  ```

#### `api/src/repository.ts`
- Add method to `HouseholdRepository` interface:
  ```typescript
  createPendingMembership(
    principal: Principal,
    householdId: string,
    email: string,
    role: InvitationRole,
    now: string,
  ): Promise<PendingMembership>;
  ```
- Add method (optional for now, used if implementing revoke for pending memberships):
  ```typescript
  revokePendingMembership(
    principal: Principal,
    householdId: string,
    pendingMembershipId: string,
    now: string,
  ): Promise<void>;
  ```

#### `api/src/dynamoRepository.ts`
- Implement `createPendingMembership()`: Insert a DynamoDB item with the structure described above, using conditional writes to prevent duplicates.
- Update `ensureProfile()`: After ensuring the profile exists, query and activate pending memberships with verified email.
- Update `createInvitation()`: Remove token generation, mailer call, and URL construction. Call `createPendingMembership()` instead. Keep the method signature and return type to avoid breaking changes in `householdService.invite()` during the transition. (Or, simplify `invite()` to call `createPendingMembership()` and return a compatible `Invitation` response without token/URL.)

#### `api/src/householdService.ts`
- Update `invite()`: Remove token, digest, emailKey, and mailer logic. Call `repository.createPendingMembership()` instead. Return an `Invitation` response (without token and URL) indicating success.
- Keep `acceptInvitation()` for backward compatibility, but it will never be called by the frontend after the update.

#### `api/src/validation.ts`
- No changes needed; `normaliseEmail()` already exists and is used consistently.

### Frontend Changes

#### `src/pages/PlannerPages.tsx` or relevant component (MembersPage)
- Display active members in the existing "Members" section.
- Add a "Pending Members" section below, showing pending memberships with:
  - Email (normalised display)
  - Role (e.g., "Member" or "Viewer")
  - Status badge ("Pending activation")
  - Revoke button (if implemented)
- When submitting the invite form, the success message changes from "Invitation sent" to "Pending activation created" or "Member invited" (unchanged visible text, but internal implementation differs).

#### Frontend API client types (if separate from `types.ts`)
- Update type definitions to reflect that `token` and `invitationUrl` are absent from pending membership responses.

## Edge Cases and Error Handling

### Duplicate Pending Membership for Same Email and Household
- When creating a pending membership, check if one already exists for the same household and email (normalised).
- If yes, return a 409 conflict error: "PENDING_MEMBERSHIP_EXISTS".
- Use conditional writes to prevent race conditions during creation.

### User Already an Active Member
- When creating a pending membership, verify the email is not already an active member (existing check in `createInvitation()`).
- If yes, return a 409 conflict error: "ALREADY_A_MEMBER".

### Household Deleted or Not Active
- During activation, verify the household is still ACTIVE before creating the active membership.
- If not, skip activation silently (no error); the user will not see the household in their list.
- When creating a pending membership, verify the household is ACTIVE (existing check in `createInvitation()`).

### Cognito Email Not Verified
- During activation, check `principal.emailVerified === true` before proceeding.
- If false, skip activation; the user will not see the household.
- This ensures only verified email addresses trigger activation.

### Concurrent Activation Requests
- Use conditional writes: create the active membership only if the user is not already a member.
- If the condition fails, return success (idempotent).
- This prevents duplicate memberships and handles race conditions gracefully.

### Idempotency of Pending Membership Creation
- If the same email and household are submitted twice within the same request, the second call will conflict.
- Callers (frontend) should deduplicate on the client side (disable button after submit).
- Server-side deduplication is not required; 409 conflict is acceptable.

### Activation When Pending Membership Record is Missing
- If the user has a verified Cognito email but no pending membership exists, activation is a no-op.
- The user will not be granted access to any household by default.
- This is correct behavior; pending membership must exist first.

## Testing Strategy

### Unit Tests
1. **Pending membership creation**: Verify pending membership record is created with correct householdId, normalised email, role, and timestamp.
2. **Duplicate prevention**: Verify creation fails with 409 conflict if the same email and household already have a pending membership.
3. **Active member check**: Verify creation fails with 409 conflict if the email is already an active member.
4. **Household not active**: Verify pending membership creation fails if household is not ACTIVE.
5. **Activation on first request**: Verify pending membership is activated when user calls `ensureProfile()` with verified Cognito email.
6. **Email normalisation**: Verify activation uses normalised email matching (lowercase, trimmed).
7. **Idempotent activation**: Verify repeated activation requests do not create duplicate memberships.
8. **Verified email required**: Verify activation skipped if `emailVerified === false`.
9. **Role preservation**: Verify activated membership uses the role assigned in the pending membership.
10. **Concurrent activation**: Verify two simultaneous activation requests do not create duplicates.
11. **Household not active during activation**: Verify activation skipped if household status is not ACTIVE.
12. **Pending membership with verified email but deleted household**: Verify activation skipped.

### Integration Tests
- Test the full flow: owner invites email → invitee registers with Cognito → invitee calls `/v1/me` → membership activated → invitee sees household in list.
- Test activation with mismatched email (pending email is "user@example.com", verified email is "other@example.com") → activation skipped.
- Test that household deletion does not affect pending memberships (they remain pending, not activated).

## Backward Compatibility and Migration

- The existing `Invitation` and `InvitationResponse` types remain unchanged (fields are optional for token and URL).
- The existing `/v1/invitations/accept` endpoint remains in the HTTP handler but will never be called by the new frontend.
- Existing tests for the old invitation flow (with tokens) continue to pass or are deprecated as part of this feature.
- No data migration is required; pending memberships are created fresh, and old invitation tokens are not touched.

## Performance Considerations

- Pending membership lookups use the same DynamoDB query patterns as existing membership queries (no new GSI required).
- Activation happens during the `ensureProfile()` call, which is already called on every protected request, so overhead is minimal.
- Conditional writes are atomic and fast (single DynamoDB transaction).
- No additional API calls, indexes, or infrastructure are required.

## Security Considerations

- **Email verification**: Activation requires `principal.emailVerified === true`, ensuring email ownership before granting access.
- **Cognito JWT trust**: Email and verification status are derived only from the JWT claims, never from the frontend.
- **Household membership check**: Active membership is verified via conditional write, preventing unauthorized access to other households.
- **Household deletion**: Deleted households are skipped during activation, preventing access to removed resources.
- **Idempotency**: Conditional writes prevent race conditions and duplicate memberships.

## Deployment and Rollout

1. Deploy backend with pending membership support (new types, repository methods, activation logic).
2. Update frontend to reflect pending membership UI and use the new invite response format (without token/URL).
3. Existing tests pass; new tests for pending memberships pass.
4. No infrastructure changes required; no CloudFormation updates needed.
