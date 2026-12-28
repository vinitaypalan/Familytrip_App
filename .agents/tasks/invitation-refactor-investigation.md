# FamilyTrip Invitation System Investigation Report

## Executive Summary

The FamilyTrip codebase currently implements a **token-based, SES email invitation system** where household owners send invitation tokens to prospective members via email. The investigation confirms that this system can be successfully replaced with a **pending membership model** that activates automatically upon Cognito registration and verified email login.

**Key Finding**: The existing DynamoDB schema, authentication middleware, and backend architecture are well-suited to support pending memberships without table migrations, new indexes, or infrastructure changes. The activation can be seamlessly integrated into the existing `requireActiveProfile` flow in the `getProfile` / `GET /v1/me` path.

---

## 1. Current SES-Based Invitation Implementation

### 1.1 Backend Workflow

#### Invitation Creation (`householdService.ts`, `invite` method)
- **Input validation**: Email is normalised (trim + lowercase) and validated via regex pattern
- **Role validation**: Only `MEMBER` or `VIEWER` roles allowed for invitations (not `OWNER`)
- **Token generation**:
  - 32 random bytes → base64url encoding → `token`
  - `token` → SHA256 hash → `tokenDigest` (stored key)
  - Normalised email → HMAC-SHA256 (using `emailKeyProvider` secret) → `emailKey`
- **Email delivery**: SES mailer invoked; if delivery fails, entire transaction rolled back
- **Returns**: Invitation object (without token; token only in URL)

#### DynamoDB Storage Pattern
- **Primary item** (PK: `INVITE#{tokenDigest}`, SK: `META`):
  - `invitationId`, `householdId`, `email`, `normalisedEmail`, `emailKey`, `role`, `status` ("PENDING")
  - `inviterUserId`, `createdAt`, `expiresAt` (7 days from creation)
  - `GSI1PK` = `HOUSEHOLD#{householdId}`, `GSI1SK` = `INVITE#{invitationId}` (for household/owner listing)
  - `GSI2PK` = `USER#{inviterId}`, `GSI2SK` = `INVITE#PENDING#{createdAt}#{invitationId}` (for per-user tracking)
  - `ttlAt` (epoch seconds): TTL attribute for auto-cleanup after 30 days

- **Email lock item** (PK: `HOUSEHOLD#{householdId}`, SK: `INVITEEMAIL#{emailKey}`):
  - `invitationDigest`, `invitationId`, `updatedAt`
  - Prevents duplicate pending invitations for the same email in the same household
  - Atomically replaced when a duplicate invitation is created (old invite revoked)

#### Acceptance Workflow (`acceptInvitation` method)
1. Principal must be authenticated and have verified email
2. Token digest computed; invitation lookup by digest
3. Status must be "PENDING" and not expired (7 days)
4. Email from JWT claims normalised and must match `normalisedEmail` stored in invitation
5. Household must still be "ACTIVE"
6. User must not already be an active member of the household
7. Atomic transactional write: invitation → "ACCEPTED", membership created with assigned role
8. Returns household and membership objects

---

### 1.2 Frontend Invitation Workflow

#### Sending Invitations (`PlannerPages.tsx`, `MembersPage`)
- Owner enters email and selects role (MEMBER or VIEWER)
- Calls `householdApi.invite(householdId, email, role)`
- Shows success message with invited email
- Refreshes member list (invitation appears in "pending invitations" section)

#### Accepting Invitations (`PublicPages.tsx`, `AcceptInvitationPage` + `authService`)
- **Token extraction**: `authService.getInvitationToken()` reads `#token={...}` from URL hash
- **Token storage**: Stored in localStorage (`familytrip.invitation.pending`)
- **Conditional UI**:
  - If not signed in: Prompts to sign in first
  - If signed in: Shows notice with current email, button to accept
- **Acceptance call**: `householdApi.acceptInvitation(token)`
- **Post-acceptance**: 
  - Clears stored token (`authService.consumeInvitationToken()`)
  - Sets active household
  - Shows success toast

#### HTTP Routes (`http.ts`)
- `POST /v1/invitations/accept` - accepts with token
- `GET /v1/households/{id}/invitations` - lists pending invitations (owner only)
- `POST /v1/households/{id}/invitations` - creates invitation (owner only)
- `DELETE /v1/households/{id}/invitations/{invitationId}` - revokes invitation (owner only)

---

### 1.3 SES Integration (`awsAdapters.ts`)

#### `SesInvitationMailer`
- Uses AWS SESv2 `SendEmailCommand`
- Sends plain-text email with invitation URL: `{baseUrl}/invitations/accept#token={token}`
- Subject: "You have a FamilyTrip invitation"
- Mail template includes household name and 7-day expiry notice

#### Email Key Provider
- `SecretsManagerEmailKeyProvider` fetches HMAC key from AWS Secrets Manager
- Key cached in memory after first fetch
- Used to generate `emailKey` for email deduplication

---

## 2. DynamoDB Schema and Indexes

### 2.1 Main Table Structure
- **Table name**: Not hardcoded (injected via `DynamoHouseholdRepository` constructor)
- **Partitioning**:
  - User data: PK = `USER#{userId}`
  - Household data: PK = `HOUSEHOLD#{householdId}`
  - Invitation data: PK = `INVITE#{tokenDigest}`
  - Document data: PK = `DOCUMENT#{documentId}`
  - Trip data: PK = `TRIP#{tripId}`

### 2.2 Configured Indexes (from code review)

**GSI1** (HouseholdResourceIndex):
- **PK**: `GSI1PK` (typically `HOUSEHOLD#{householdId}` or `USER#{userId}`)
- **SK**: `GSI1SK` (resource type prefix + ID)
- **Used for**:
  - Listing members of a household: `GSI1PK = HOUSEHOLD#{id}`, `GSI1SK` starts with `MEMBER#`
  - Listing invitations for a household: `GSI1PK = HOUSEHOLD#{id}`, `GSI1SK` starts with `INVITE#`
  - Listing documents: `GSI1PK = HOUSEHOLD#{id}`, `GSI1SK` starts with `DOCUMENT#`

**GSI2** (per-user index):
- **PK**: `GSI2PK` (typically `USER#{userId}`)
- **SK**: `GSI2SK` (resource type prefix + metadata)
- **Used for**: Tracking pending invitations created by a user

### 2.3 Key Attribute Patterns

**Email normalization**:
- Stored in `normalisedEmail`: `trim().toLocaleLowerCase("en-US")`
- Used for token acceptance matching and duplicate member checking
- Helper: `normalisedStoredEmail()` in dynamoRepository.ts

**TTL**:
- `ttlAt` attribute (epoch seconds) set to 30 days after invitation creation
- DynamoDB TTL configured on this attribute to auto-delete expired records

---

## 3. Authentication and Principal Handling

### 3.1 JWT Claims Processing (`validation.ts`)
```typescript
export function principalFromClaims(value: unknown): Principal {
  const sub = value.sub;           // Cognito subject (user ID)
  const email = value.email;       // Verified email (if supplied)
  const emailVerified = value.email_verified === true || value.email_verified === "true";
  const displayName = value.name;  // User display name
  return { sub, email, emailVerified, displayName };
}

export function requireVerifiedEmail(principal: Principal): string {
  if (!principal.email || !principal.emailVerified) throw forbiddenUnverified();
  return normaliseEmail(principal.email);
}
```

### 3.2 Authorization Flow (`householdService.ts`)
1. **`requireActiveProfile`**: Calls `repository.ensureProfile(principal)` and verifies status is "ACTIVE"
   - Creates profile on first login if not present
   - Ensures user is not in DELETION_PENDING or DELETED state
2. **`authoriseHousehold`**: Verifies membership and household status
   - Gets membership for (userId, householdId)
   - Checks membership.status === "ACTIVE" and household.status === "ACTIVE"
   - Optionally checks for required role (OWNER, MEMBER, VIEWER)

### 3.3 Key Security Assumptions
- **Never trust frontend identity claims**: Email, role, user ID in request body are ignored
- **Always verify via JWT**: Only `principal.sub`, `principal.email`, `principal.emailVerified` are trusted
- **Verify household membership**: Atomic transactional checks prevent escalation
- **Normalize emails consistently**: Trim + lowercase used everywhere

---

## 4. Pending Membership Design

### 4.1 Proposed Data Model

**Pending Membership Item** (new):
- **PK**: `USER#{userId}` ← NEW KEY: `PENDING#{householdId}#{normalisedEmail}`
- **SK**: `PENDING#{householdId}#{normalisedEmail}` ← Use composite SK for uniqueness

**Alternative (simpler, recommended)**:
- **PK**: `HOUSEHOLD#{householdId}`
- **SK**: `PENDING#{normalisedEmail}`
- **Attributes**:
  - `householdId`, `normalisedEmail`, `email` (original case-preserved)
  - `role` ("MEMBER" or "VIEWER")
  - `createdAt`, `createdBy` (inviter userId)
  - `status`: "PENDING" (new status value)
  - `GSI1PK` = `HOUSEHOLD#{householdId}`
  - `GSI1SK` = `PENDING#{normalisedEmail}` (for listing by household)
  - `ttlAt` (optional, to auto-expire after some period)

**Why this design**:
1. Same table, same GSI, no infrastructure changes
2. Email lock pattern already proven (reuse `INVITEEMAIL#{emailKey}` concept)
3. Atomic transactional guarantees via existing `transact()` pattern
4. Clear separation: invitations are time-limited tokens; pending memberships are role assignments
5. Can coexist temporarily during migration

### 4.2 Storage Comparison

| Aspect | Invitation (Current) | Pending Membership (Proposed) |
|--------|----------------------|-------------------------------|
| **Trigger** | Owner sends email | Owner adds email to household |
| **Storage** | Token digest (PK), email lock | Email + household (composite key) |
| **Delivery** | SES email with token URL | None (backend only) |
| **Activation** | User clicks link, calls `/invitations/accept` with token | Automatic on `GET /v1/me` after Cognito login |
| **Role locked** | Yes, at creation | Yes, at creation |
| **Expiry** | 7 days | Configurable or indefinite (no acceptance deadline) |

---

## 5. Activation Flow Integration

### 5.1 Current `requireActiveProfile` Path
```typescript
async getProfile(principal: Principal): Promise<UserProfile> {
  await this.requireActiveProfile(principal);  // ← Activation hook here
  return { userId: principal.sub, displayName, email };
}

private async requireActiveProfile(principal: Principal): Promise<void> {
  const profile = await this.repository.ensureProfile(principal);
  if (profile.status !== "ACTIVE") {
    throw forbidden("This account is not active.");
  }
}
```

### 5.2 Proposed Activation Logic in `requireActiveProfile`
```typescript
private async requireActiveProfile(principal: Principal): Promise<void> {
  const profile = await this.repository.ensureProfile(principal);
  if (profile.status !== "ACTIVE") {
    throw forbidden("This account is not active.");
  }
  // NEW: Activate pending memberships
  if (principal.email && principal.emailVerified) {
    const normalisedEmail = normaliseEmail(principal.email);
    await this.repository.activatePendingMemberships(principal.sub, normalisedEmail);
  }
}
```

**Activation Repository Method** (new):
```typescript
async activatePendingMemberships(userId: string, normalisedEmail: string): Promise<void> {
  // 1. Query GSI1 for PENDING# records matching email
  // 2. For each pending membership:
  //    a. Verify household is still ACTIVE
  //    b. Create membership with role and timestamp
  //    c. Delete pending membership record
  //    d. Atomic transact all in one call
  // 3. Handle duplicates: skip if membership already exists
}
```

**Idempotency**: Repeated calls do nothing (pending records already deleted after first activation).

---

## 6. DynamoDB Operations

### 6.1 Create Pending Membership
```
Atomic Transaction:
1. ConditionCheck: profile is ACTIVE
2. ConditionCheck: household is ACTIVE
3. ConditionCheck: requester is OWNER
4. ConditionCheck: email not already a member of this household
5. Put: PENDING record with email lock check (via composite key unique constraint)
   OR Update: existing PENDING record if one exists (revoke + replace pattern)
```

**Key pattern** (uses existing lock pattern):
- **Item 1**: `PK: HOUSEHOLD#{id}, SK: PENDING#{email}` - main pending record
- **Item 2** (email lock): `PK: HOUSEHOLD#{id}, SK: INVITEEMAIL#{emailKey}` - ensures no concurrent dupes
  - Stores reference to pending membership
  - Atomically replaced if owner re-invites same email

### 6.2 Query Pending Memberships by Household
```
Query GSI1:
- GSI1PK = HOUSEHOLD#{householdId}
- GSI1SK begins_with PENDING#
```

**Listing endpoint**: `GET /v1/households/{id}/pending-members` (owner only)

### 6.3 Activate Pending Membership (on login)
```
Atomic Transaction:
1. Query GSI1 for all PENDING# with matching email and each householdId
2. For each found:
   - ConditionCheck: household ACTIVE
   - ConditionCheck: no active membership exists
   - Put: new ACTIVE membership
   - Delete: pending record
   - Delete: email lock record
   - Update inviter profile status check
```

**Concurrency handling**:
- Transactional write atomically prevents duplicate active memberships
- If household deleted after pending created → `ACTIVE` check fails → reverts silently
- If user already activated → pending record gone → no effect (idempotent)

---

## 7. No Infrastructure Changes Required

✅ **Reuse existing table**: No new DynamoDB table  
✅ **Reuse existing indexes**: GSI1 and GSI2 already support pending queries  
✅ **No new GSI needed**: Composite key `GSI1SK: PENDING#{email}` works with existing query pattern  
✅ **No new Lambda**: Backend routes already exist  
✅ **No new API Gateway routes needed**: Existing routes can be extended with optional fields  
✅ **No CloudFormation updates**: IAM permissions already allow full table access  

---

## 8. Code Dependencies to Modify

### Backend Files
1. **`types.ts`**
   - Add `PendingMembership` interface (optional, can use Membership with pending flag)
   - Add `PendingMembershipStatus` type or extend `MembershipStatus`

2. **`repository.ts` (interface)**
   - Add `createPendingMembership(principal, input)` method
   - Add `listPendingMemberships(householdId)` method
   - Add `activatePendingMemberships(userId, email)` method
   - Add `revokePendingMembership(householdId, email)` method

3. **`dynamoRepository.ts` (implementation)**
   - Implement above 4 methods using transactional writes
   - Reuse `householdActiveCondition`, `ownerCondition` helpers
   - Add `pendingMembershipItem()` and `pendingMembershipFromItem()` helpers

4. **`householdService.ts`**
   - Modify `invite()` method signature (or create new `addPendingMember()`)
   - Remove SES mailer call; instead call `repository.createPendingMembership()`
   - Modify `requireActiveProfile()` to call `repository.activatePendingMemberships()`
   - Keep existing `acceptInvitation()` method (for backward compat during transition)

5. **`http.ts` (routes)**
   - `POST /v1/households/{id}/invitations` → reuse existing endpoint, change backend logic
   - `GET /v1/households/{id}/pending-members` (new, optional)
   - Consider deprecation path for `POST /v1/invitations/accept`

6. **`awsAdapters.ts`**
   - Remove `SesInvitationMailer` after transition period
   - Remove `SecretsManagerEmailKeyProvider` (no longer needed)

### Frontend Files
1. **`householdApi.ts`**
   - Update `invite()` return type (no token or invitationUrl)
   - Add `listPendingMembers()` method (optional, for owner dashboard)

2. **`PlannerPages.tsx` (MembersPage)**
   - Update success message after invite: "Added as pending" instead of "Invitation created"
   - Optionally show pending members section (owner only)
   - Remove "pending invitations" UI (invitations are no longer a user-facing state)

3. **`PublicPages.tsx` (AcceptInvitationPage)**
   - **Deprecate**: Can be removed after old token-based invitations expire (7 days after last sent)
   - Or: Keep as fallback for existing invitations in-flight during transition

4. **`authService.ts`**
   - Remove invitation token storage/retrieval if moving to automatic activation
   - Or: Keep for backward compat, ignore in automatic activation

---

## 9. Duplicate Prevention and Conflict Handling

### Scenario: Owner Adds Same Email Twice
**Current (SES)**: Previous invitation revoked, new token issued  
**Proposed (Pending)**: Previous pending membership revoked, new one created

**Implementation**: Reuse email lock pattern
```
Atomic transact:
1. Put new PENDING record with condition: attribute_not_exists OR overwrite
2. If email lock exists:
   - Delete old pending membership
   - Update email lock with new pending ID
3. If household deleted: ConditionCheck fails, entire transaction reverts
```

### Scenario: User Already Active Member
**Check during creation**: Query active memberships before creating pending  
**Implementation**: `ConditionCheck` in transact to ensure no ACTIVE membership

### Scenario: User Registers Before Pending Created, Then Owner Adds Them
**Activation finds no pending**: No-op (user already active)  
**Owner adds pending**: Transaction checks for active membership, rejects with error

### Scenario: Pending Created, User Registers, Then Pending Expires (if TTL)
**User activates**: Finds pending, activates it  
**TTL deletes record**: User may need to ask owner to re-add  
(Recommendation: No TTL on pending, or very long TTL like 1 year)

---

## 10. Testing Strategy

### Unit Tests (via Vitest)

1. **`dynamoRepository.test.ts` additions**:
   - Create pending membership: role locked, duplicate prevention
   - Activate pending: finds matching email, creates active membership
   - Activate idempotent: repeated calls harmless
   - Household deleted case: activation rejected
   - User already active: skip duplicate creation

2. **`http.integration.test.ts` additions**:
   - Owner adds pending member via POST `/v1/households/{id}/invitations`
   - Non-owner cannot add: 403 Forbidden
   - Duplicate email: revokes previous pending
   - User registers with matching email
   - User makes first API call (GET /v1/me): pending activates
   - Household list includes newly activated household
   - Member list shows new member with correct role

### End-to-End (Playwright)

1. Owner registers, creates household
2. Owner adds member (email) with role
3. Invitee registers with same email, verifies email
4. Invitee logs in
5. Invitee sees household in list with correct role

---

## 11. Transition / Deprecation Path

### Phase 1: Dual Support (2-3 days)
- Implement pending membership system
- Keep SES invitation system active
- Both `/v1/invitations/accept` (token) and auto-activation work

### Phase 2: Promote Pending (optional, after validation)
- Update frontend to use new flow only
- Backend still accepts old tokens
- Monitor for SES failures during this period

### Phase 3: Deprecate SES (7+ days after last token issued)
- Delete SES integration code
- Accept page becomes 404 or redirect to home
- Existing tokens no longer accepted

---

## 12. Validation Rules (Unchanged)

✅ Email normalization: trim + lowercase (consistent)  
✅ Email regex pattern: existing pattern kept  
✅ Role validation: only MEMBER or VIEWER for invitations  
✅ Owner authorization: verified via JWT + membership check  
✅ Household active: required for creation and activation  
✅ Email verified: required for activation  

---

## 13. Known Gaps and Recommendations

### Gap 1: No User Notification on Pending Activation
**Current state**: User is not notified that they were added to a household  
**Recommendation**: 
- Backend could emit event to trigger notification
- Or: Frontend shows toast on first successful `GET /v1/me` after pending activation
- Or: Accept for MVP (owner can manually notify)

### Gap 2: User Doesn't Know They're Pending Before Email Verification
**Current state**: Owner adds email → user gets no feedback until registration  
**Recommendation**: Accept for MVP (owner knows they added the email)

### Gap 3: Can't Accept from "Pending" State Explicitly
**Current state**: Activation is automatic on first login  
**Recommendation**: Accept for MVP (simpler UX, automatic is better)

### Gap 4: Revoke Pending Membership
**Current state**: Not explicitly designed  
**Recommendation**: Add `DELETE /v1/households/{id}/pending-members/{email}` endpoint (owner only)

---

## 14. Security Analysis

✅ **No token leakage**: Tokens never returned to frontend  
✅ **Email verification required**: Cognito verifies email before account active  
✅ **No cross-household access**: Activation scoped to pending email + household  
✅ **Atomic transactions**: No race conditions between activation and removal  
✅ **Household deletion safety**: Pending memberships auto-fail if household deleted  
✅ **Role persistence**: Role locked at creation, persists through activation  

---

## 15. Summary of Findings

| Item | Current State | Can Reuse | Notes |
|------|---------------|-----------|-------|
| DynamoDB Table | Single table | ✅ Yes | Add PENDING records to same table |
| Primary GSI | GSI1 on household/resource | ✅ Yes | PENDING# prefix fits pattern |
| Email Normalization | trim + lowercase | ✅ Yes | Use same function everywhere |
| Authorization Flow | JWT → profile → household membership | ✅ Yes | Add activation to `requireActiveProfile` |
| Transactional Patterns | Multi-item writes | ✅ Yes | Reuse `transact()` and condition helpers |
| Email Dedup | Email lock items | ✅ Yes | Adapt for pending memberships |
| Repository Interface | Existing methods | ✅ Extend | Add 4 new methods for pending |
| HTTP Routes | 3 invitation endpoints | ⚠️ Adapt | POST `/v1/invitations` becomes pending endpoint |
| SES Integration | Email delivery | ❌ Remove | No longer needed |
| Frontend Invitation UI | Token-based flow | ⚠️ Deprecate | Move to automatic activation only |

---

## 16. Implementation Priority

### Must-Have (MVP)
1. Add `PendingMembership` type to `types.ts`
2. Implement 4 repository methods for pending memberships
3. Integrate activation into `requireActiveProfile`
4. Update `invite()` in service to skip SES, use pending instead
5. Update `POST /v1/invitations` route response (no token)
6. Update frontend `invite()` call and UI messages

### Should-Have (Phase 2)
1. `GET /v1/households/{id}/pending-members` listing endpoint
2. `DELETE /v1/households/{id}/pending-members/{email}` revoke endpoint
3. Frontend UI to show pending members in owner dashboard

### Nice-to-Have (Future)
1. Event emission on activation (for email notifications)
2. Metrics on pending → active conversion rates
3. Analytics on flow completion times

---

## Conclusion

The pending membership model is **fully achievable** with the existing FamilyTrip infrastructure. No table migration, new GSI, Lambda, or API Gateway changes are required. The design reuses proven patterns (email locks, transactional writes, GSI queries) and integrates naturally into the existing authentication flow.

The only production dependency to remove is SES email delivery, which is replaced by a simpler backend-only flow that relies on Cognito for user verification. This is a **net reduction in complexity** and **eliminates the 503 failure mode** when SES is unavailable.
