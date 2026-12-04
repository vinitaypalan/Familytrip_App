# FamilyTrip Product Requirements

**Status:** Proposed MVP requirements for product-owner review  
**Scope:** MVP only. These documents describe product behaviour, not approval to
build or deploy infrastructure.

## 1. Product summary

FamilyTrip helps a household plan holidays and day trips together. A public
landing page is available to everyone; trip, household, budget and document
content is private to the household's accepted members. A person can belong to
multiple households and can have a different role in each.

The MVP supports account registration and sign-in, household collaboration,
trip planning, daily itineraries, budgets and expenses, packing lists, and
private booking documents.

## 2. MVP boundaries

### Included

- Public landing page and accessible, responsive application pages.
- Sign-up, sign-in, sign-out, verified email and account deletion.
- Household creation, membership, invitations and household-specific roles.
- Ownership transfer and safeguards against leaving a household without an Owner.
- Trips, daily itinerary entries, budgets and expenses, packing lists.
- Private booking-document upload, listing, download and deletion.
- Household and personal data export, deletion and retention workflows.
- Clear validation, authorisation, conflict, unavailable-service and empty states.

### Excluded

- AI, paid map APIs, live travel prices, payment processing, EC2 and NAT Gateway.
- Children's dates of birth, passport numbers, identity documents, or other
  identity-document collection.
- Public sharing of household/trip data, social feeds, and anonymous editing.
- Currency conversion, booking or payment transactions, and real-time travel data.

## 3. Users, membership and permissions

Authentication identifies a person; an accepted membership grants access to one
household. Roles are stored on each household membership and are never global.
Creating a household creates an Owner membership for the authenticated creator.

| Capability | Owner | Member | Viewer |
|---|---:|---:|---:|
| View household, trips, itinerary, budget, expenses, packing lists and booking documents | Yes | Yes | Yes |
| Create, edit and delete trips and their planning content | Yes | Yes | No |
| Upload, download and delete booking documents | Yes | Yes | No |
| Invite people as Member or Viewer; revoke pending invitations | Yes | No | No |
| Change a Member/Viewer role; promote an accepted member to Owner | Yes | No | No |
| Remove another member | Yes | No | No |
| Leave household | Yes, subject to last-Owner rule | Yes | Yes |
| Transfer ownership or delete household | Yes | No | No |
| Export household data | Yes | Yes | Yes |

Viewers can export because they can read the same household content. The
household export includes booking documents; the user must be told this before
starting the export.

An Owner can appoint another accepted member as Owner. During an ownership
transfer, the initiating Owner chooses whether to remain an Owner or become a
Member. Removing, demoting or allowing an Owner to leave must be rejected if it
would leave zero Owners. These membership changes must be atomic with the
last-Owner check.

## 4. Functional requirements and acceptance criteria

### 4.1 Public landing and account access

- The landing page explains the product and offers sign-up and sign-in actions.
- Registration collects only a verified email address and authentication
  credentials managed by the identity provider. A display name is optional.
- Passwords and authentication tokens are never stored in application records
  or logged. Sign-out invalidates the local session.
- A signed-in person sees only their own household list until they open a
  household for which they have an active membership.

**Acceptance criteria**

1. A visitor can reach the landing page without an account and sees no household
   information.
2. An unverified account cannot create or accept a household membership.
3. Sign-in, sign-out, verification failure and expired-session states provide
   accessible, actionable feedback without exposing secrets.

### 4.2 Household and membership

- A verified user can create a household with a required name. The creator
  becomes its first Owner.
- A user can belong to multiple households, with one role per membership.
- A household member can view the member list and their own role.
- Only an Owner can change membership roles, invite people, revoke invitations,
  remove other members, transfer ownership or delete a household.
- Every operation against household data must verify the authenticated
  principal's current membership and required role for the requested household.

**Acceptance criteria**

1. Creating a household produces exactly one initial Owner membership.
2. A user with no membership cannot read or mutate household content, even if
   they guess a valid household or record identifier.
3. A role in household A grants no authority in household B.
4. A Viewer cannot mutate content through either the interface or direct API calls.
5. A rejected last-Owner removal, demotion, or leave attempt leaves membership
   unchanged.

### 4.3 Invitations

- Owners can invite a verified-email-bound recipient as Member or Viewer.
- An invitation has a cryptographically random, single-use token. Store only a
  verifier/hash of the token, never the raw token.
- Proposed expiry is seven days from issue. Expiry is enforced by the API, not
  just background cleanup.
- Acceptance requires an authenticated, verified account whose normalised
  email matches the invitation email. Normalisation trims surrounding
  whitespace and compares case-insensitively; it does not remove email aliases
  or rewrite provider-specific addresses.
- Acceptance is atomic: concurrent/repeated requests can create at most one
  membership. A used, revoked, expired, malformed or email-mismatched invite
  cannot be accepted.
- Owners can revoke pending invitations. Re-inviting an address issues a new
  token; the old token stays unusable.

**Acceptance criteria**

1. A recipient with a different verified email receives no membership and no
   household details.
2. The first successful acceptance consumes the invitation; every subsequent
   attempt fails safely.
3. The acceptance response does not disclose household data before matching
   account authentication and invitation validation.
4. Expired and revoked invitations cannot be redeemed even if cleanup has not
   yet removed their records.

### 4.4 Trips, itineraries, budgets and expenses

- A trip has a name, optional text destination, start and end dates, and a
  household-defined status (planning, confirmed, completed, or archived).
- A trip's budget is an optional planned total in one selected ISO 4217
  currency. There is no conversion or live price lookup.
- Expenses record amount, currency (the trip currency), date, short description,
  optional category, and the authenticated creator. No card/bank details or
  payment action is collected.
- A trip contains dated itinerary entries with title, optional start/end time,
  optional text location, and notes. Entries are ordered by date/time.
- Household members with edit permission can add, edit and delete these
  records. A deleted trip and its child content are removed from normal views.

**Acceptance criteria**

1. Invalid date ranges, negative/non-numeric amounts and currencies outside the
   supported ISO 4217 format are rejected with field-level feedback.
2. Expenses cannot silently change currency relative to their trip.
3. A record identifier from another household cannot be used to view or change
   a trip, itinerary item, budget or expense.
4. Empty trips show a useful prompt to add the first itinerary item or expense.

### 4.5 Packing lists

- Each trip can have one or more named lists with items.
- An item has a required short label, optional quantity/note, and a packed
  state. Optional assignment to a current household member is a proposed
  feature; see unresolved decisions.
- Members can add, edit, mark packed/unpacked and remove items. Viewers can read.

**Acceptance criteria**

1. Packed state is visible and keyboard-operable without relying on colour alone.
2. Edits by a Viewer are rejected by the backend.
3. Empty lists and completed lists remain distinguishable and accessible.

### 4.6 Private booking documents

- Members with edit permission can attach booking documents to a household or
  trip. Viewers can list and download; only Owners/Members can upload or delete.
- Accepted formats, maximum file size and any malware-scanning requirement must
  be confirmed before implementation.
- Files are private at rest. The application authorises each upload/download
  request and issues a short-lived, object-specific URL only after checking
  membership and role. A URL is a temporary bearer capability and must not be
  logged or placed in analytics.
- Document names/metadata are household-private. Do not collect passport
  numbers, identity documents or children's dates of birth. Remind users not
  to upload these.

**Acceptance criteria**

1. Unauthenticated users and non-members cannot enumerate or download objects.
2. A URL for one authorised file cannot be used to access another file.
3. Expired URLs fail; deleting a document makes it unavailable through the app.
4. File names, metadata and access URLs are not written to application logs.

### 4.7 Export, account deletion, household deletion and retention

**Proposed policy for review**

- An active household member can request an export containing that household's
  structured planning data and original booking documents. Export delivery is
  private, expires after 24 hours, and is not emailed as an attachment.
- An account holder can request a personal-data export containing their profile
  and own household membership IDs, roles and status. It excludes other
  members' personal data and household-shared planning content; the latter is
  obtained through a separately authorised household export.
- A signed-in user can request deletion of their account. They must first
  resolve memberships: transfer or delete each household they own, and leave
  other households. The final Owner cannot leave without an Owner replacement
  or household deletion. The application then revokes sessions/invitations,
  removes or anonymises account identifiers and deletes the Cognito identity.
- Removing a member or deleting their account does not erase shared planning
  content needed by the household. Creator attribution is changed to
  “Former member” where required; personal profile data is removed.
- An Owner can request household deletion after being shown the consequences
  and offered an export. The household becomes inaccessible immediately.
- Proposed deletion grace period is 30 days for household/account deletion,
  after which structured data, private files and backups subject to the
  configured backup lifecycle are permanently purged. Reversibility during the
  grace period, backup purge timing and legal retention exceptions need
  approval before implementation.
- Pending invitations are invalidated immediately on household deletion.
  Expired invitation records may be purged after 30 days. Security audit events
  should contain no tokens or content and have a proposed 90-day retention.

**Acceptance criteria**

1. Export requests are authorised against the relevant household at request
   time and again when the export is retrieved.
2. An export download URL cannot be used after its 24-hour expiry.
3. Household deletion immediately blocks all member access, including file
   downloads, throughout the deletion grace period.
4. Account deletion cannot create an ownerless active household.
5. The user sees what is deleted, what remains shared, and when permanent
   deletion occurs before confirming.
6. A user can request and privately retrieve their personal profile and
   membership export without receiving another member's personal account data.

## 5. Error and empty states

| Situation | User-facing behaviour |
|---|---|
| Missing/invalid field | Identify the field and how to correct it; preserve safe form values. |
| Not signed in/session expired | Prompt sign-in; do not imply the resource exists. |
| Not a household member or insufficient role | Show a generic access-denied state; do not reveal private details. |
| Invitation expired/revoked/used/email mismatch | Explain that it cannot be accepted and offer to contact the inviter for a new one; do not expose household content. |
| Duplicate/conflicting update | Explain that data changed elsewhere and offer refresh/retry without overwriting silently. |
| Network/service unavailable | Preserve unsent edits where safe, show retry, and do not claim a save succeeded. |
| File rejected/URL expired | Explain file constraints or offer a fresh authorised download link. |
| Empty household/trip/list | Provide a contextual first-action prompt and a clear empty state. |
| Deletion/export processing | Show status and timing; prevent duplicate destructive submissions. |

## 6. Initial pages

1. Public landing page.
2. Sign-up, email verification, sign-in, forgot/reset password and sign-out.
3. Household chooser/dashboard.
4. Create household.
5. Household overview and member/invitation management (Owner actions only).
6. Invitation acceptance and invalid/expired invitation states.
7. Trip list and trip creation/edit.
8. Trip overview with itinerary, budget/expenses, packing lists and documents.
9. Account/profile, export requests and account deletion.
10. Household deletion/ownership transfer confirmation and status pages.

## 7. MVP backlog

Priorities are proposed; each slice must receive phase approval before work.

| Priority | Backlog item | Completion outcome |
|---|---|---|
| P0 | Product decisions and data/privacy review | Resolve launch-blocking items below; approve contracts and retention. |
| P1 | Public shell and authentication | Landing, registration, verification, sign-in/out, accessible session states. |
| P1 | Household and membership foundation | Create/list household, per-household roles, isolated access checks. |
| P1 | Invitation lifecycle | Secure invite, expiry, email matching, one-time atomic redemption and revocation. |
| P1 | Owner safety | Role changes, transfer, leave/remove guards and no-owner prevention. |
| P1 | Trip planning | Trip CRUD, dated itinerary, budget and expenses. |
| P1 | Packing lists | Lists/items and packed state. |
| P1 | Booking documents | Private storage, authorised uploads/downloads/deletion and limits. |
| P1 | Export and deletion | Household export, account/household deletion, retention lifecycle. |
| P1 | Quality and release readiness | Unit/API/UI tests, accessibility, responsive checks, privacy review and operational runbooks. |

## 8. Unresolved decisions

These are proposals, not approved decisions:

1. Confirm seven-day invitation expiry and whether invitations may be resent
   before expiry.
2. Confirm household and account deletion grace period, restore process, backup
   purge timing, and any legal-retention exceptions.
3. Confirm whether every member (including Viewer) can export a complete
   household archive, including booking documents.
4. Confirm accepted document formats, size limits, malware-scanning approach,
   and whether documents can be attached to a household as well as a trip.
5. Confirm whether a household can have multiple Owners and whether the
   ownership-transfer actor remains Owner by default.
6. Confirm whether packing items need assignee support.
7. Confirm trip timezone, expense date interpretation, currency selection and
   whether one currency per trip is acceptable.
8. Confirm household invite delivery mechanism and whether the MVP supports
   email sending or copyable invitation links.
9. Confirm minimum age/eligibility and the identity provider's account recovery
   and MFA policy.
10. Confirm the retention period for security audit events and export artefacts.

See [USER_JOURNEYS.md](./USER_JOURNEYS.md), [ARCHITECTURE.md](./ARCHITECTURE.md)
and [SECURITY_MODEL.md](./SECURITY_MODEL.md).
