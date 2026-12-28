# FamilyTrip: Replace SES Invitations with Pending Household Memberships

## Summary

Replace the SES-based email invitation workflow with a simplified pending membership system. Household owners will add email addresses and assign roles directly. The backend will create pending memberships with normalised email addresses. When invitees register with Cognito and make their first authenticated API request, pending memberships will automatically activate if the verified Cognito email matches. This eliminates SES dependency, invitation tokens, acceptance links, and email delivery failures, while maintaining security through JWT-verified Cognito claims.

## Functional Requirements

1. **Pending Membership Type (Backend)**
   - Add `PendingMembership` interface to `api/src/types.ts` with: householdId, normalised email, assigned role (MEMBER or VIEWER), creation timestamp, status (PENDING or ACTIVATED)
   - Use existing DynamoDB table; no new infrastructure or GSI required

2. **Household Owner Invitation Creation**
   - Household OWNER calls existing `invite()` endpoint with email and role (MEMBER or VIEWER)
   - Backend validates email format and normalises it (trim, lowercase)
   - Backend creates pending membership in DynamoDB instead of generating SES invitation
   - Response indicates success: "Person added as a pending member" (no token or URL returned)
   - Prevent creation of pending or active membership for already-active members
   - No SES email sent, no invitation token generated, no acceptance URL created

3. **Automatic Activation on First Authenticated Request**
   - When user signs in and makes first authenticated API request (GET /v1/me), backend checks Cognito JWT claims
   - Extract email and email_verified flag from trusted JWT claims only (never trust frontend-supplied values)
   - If email is verified and matches normalised pending membership email, activate membership:
     - Create active membership record with user ID and originally assigned role
     - Preserve the MEMBER or VIEWER role assigned by the household owner
     - Use atomic/conditional DynamoDB operation to prevent race conditions
     - Ensure activation is idempotent (repeated requests do not create duplicates)
   - Only activate if household is still ACTIVE
   - Skip activation if user is already an active member of the household

4. **Frontend API Type Updates**
   - `ApiInvitation` response from `invite()` endpoint no longer includes `token` or `invitationUrl` fields
   - Response type unchanged otherwise (invitationId, householdId, email, role, status, expiresAt remain)

5. **Frontend UI for Members and Pending Members**
   - MembersPage displays active members and pending members separately with distinct sections
   - Pending members section shows: email, assigned role, "Pending activation" status
   - Pending members are read-only in UI (no immediate role changes until activated)
   - Clear messaging: "Waiting for them to sign up" or "Pending activation"
   - Active members section unchanged
   - Owner can still revoke pending memberships

6. **Removal of SES-Based Invitation Workflow**
   - Remove all calls to `mailer.sendInvitation()` from active code paths
   - Remove bearer token generation, token digest creation, and invitation URLs from `householdService.invite()`
   - Remove `acceptInvitation()` endpoint dependency from frontend (no more token-based acceptance flow)
   - Clean up unused invitation-token configuration and mailer dependencies where they are no longer referenced
   - Keep existing repository and service interfaces clean and maintainable

## Non-Functional Requirements

- **Security**: Activation must use only JWT claims from Cognito; never trust email or user identity from browser
- **Data Integrity**: Use conditional writes or transactions to prevent duplicate active memberships and concurrent activation errors
- **Idempotency**: Repeated authenticated requests must not corrupt existing membership records or create duplicates
- **Backward Compatibility**: Do not break existing household creation, member management, role changes, deletion, or any other working features
- **Performance**: No additional DynamoDB indexes or infrastructure required; reuse existing access patterns
- **Testability**: All pending membership creation, activation, role preservation, idempotency, and concurrent request scenarios must be unit tested
- **Email Normalisation**: All email handling must normalise consistently (trim whitespace, lowercase) throughout the codebase

## Acceptance Criteria

1. **Pending membership type added to types.ts** – Type definition present and exported; not breaking existing types
2. **Backend creates pending membership on invite** – householdService.invite() calls repository method to create pending membership with normalised email; no SES call or token generation occurs
3. **Activation on first request** – ensureProfile() or getProfile() detects verified Cognito email, finds matching pending membership, creates active membership with correct role; activation is atomic and idempotent
4. **Role preservation** – Pending membership stores original role (MEMBER or VIEWER); activated membership uses that role
5. **Household still ACTIVE** – Activation skipped if household.status is not ACTIVE; user cannot access deleted household
6. **No duplicate active memberships** – Conditional write prevents second activation or existing active member from being overwritten by pending membership
7. **Frontend API types updated** – invite() response no longer includes token or invitationUrl fields; API client type definitions reflect new response shape
8. **MembersPage UI updated** – Page displays pending members separately from active members with clear status; pending members show email and "Pending activation" indicator
9. **SES mailer removed from active flow** – householdService.invite() does not call mailer; no email dependency or failure path
10. **Existing tests pass** – All existing repository, service, and component tests continue to pass; no regressions
11. **Pending membership creation test** – Verify pending membership created with correct householdId, normalised email, role, and timestamp
12. **Concurrent request test** – Verify two simultaneous activation requests do not create duplicate memberships; second request succeeds idempotently or fails cleanly
13. **Verified email required test** – Verify activation skipped if Cognito email_verified flag is false
14. **Role changes do not affect pending members** – UI does not expose role-change actions for pending members until activation
15. **Household deletion unaffected** – Existing household deletion flow and tests continue to work without modification

## Out of Scope

- Cognito registration or email verification flow (unchanged; not part of this feature)
- Invitation token expiry, revocation, or any token-based logic (deprecated; removed entirely)
- Changes to API Gateway routing or deployment configuration
- Changes to CloudFormation infrastructure, DynamoDB table schema, or additional indexes
- Changes to household creation, member deletion, role transfer, or leave-household flows
- SES mailer implementation or email delivery (mailer interface removed from active invite flow but implementations may remain for backward compatibility if still used elsewhere)
- Resending or re-triggering activations manually (activation is automatic and triggered by first authenticated request)
- Bulk invitation or CSV import workflows
- Invitation history or audit logs beyond what DynamoDB retention provides
- UI redesign beyond the MembersPage update to display pending members

## Assumptions

1. **Email normalisation is deterministic**: The same email address is always normalised to the same value (trim, lowercase) and uses the same approach as `normalisedStoredEmail()` throughout
2. **Cognito JWT claims are trusted**: Backend derives identity and email verification status only from trusted JWT decoded by existing authentication middleware
3. **Existing authentication middleware is in place**: API routes already have middleware that extracts Principal from JWT and validates it
4. **DynamoDB table already supports pending membership queries**: Existing table structure and GSI allow queries by householdId and email; no new index needed
5. **Invitation mailer is not used elsewhere**: SES mailer can be removed from the invite flow without affecting other features (if still used elsewhere, interface remains but invite() stops calling it)
6. **Active/PENDING membership statuses are distinct**: An active member cannot be "pending" and vice versa; a person moves from PENDING to ACTIVE on first verified request
7. **Email address is unique within a household**: The same email cannot create multiple pending memberships for the same household
8. **Household is never re-activated after DELETION_PENDING**: Once marked for deletion, it remains inaccessible; pending memberships are not activated for deleted households
