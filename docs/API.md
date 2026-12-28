# FamilyTrip API Contract

**Status:** Authentication, household/membership/invitations and private document handling implemented; planning endpoints remain proposed  
**Base path:** `/v1`  
**Specification:** [openapi.yaml](./openapi.yaml)  
**Data model:** [DATA_MODEL.md](./DATA_MODEL.md)  
**Implementation:** `api/src/http.ts` implements the account profile,
household/membership/invitation and document endpoints listed below. Trip,
itinerary, budget, packing, export and deletion endpoints remain contract-only. The API
uses the DynamoDB adapter in `api/src/dynamoRepository.ts`; AWS resources have
not been deployed.

## 1. Identity and authorisation rules

- Implemented endpoints require a Cognito ID token validated by the API
  Gateway JWT authorizer for signature, issuer, audience and expiry. The Lambda
  derives actor identity from the authorizer's validated claims. Local
  integration tests supply synthetic authorizer claims and do not test Cognito
  cryptographic validation.
- Lambda derives the actor only from validated claims: stable `sub`, and
  `email`/`email_verified` where required. It never trusts a request body,
  header, query parameter or path value as the caller's identity or role.
- Protected operations require the caller's account state to be `ACTIVE`.
- A `userId` in a member-management path/body identifies a target only. The
  backend must verify that target's active membership in the path household.
  It does not identify the actor.
- Before any household operation, Lambda strongly reads the caller's active
  membership for that exact household, checks the required household role and
  requires the household lifecycle to be `ACTIVE`. JWT group/role claims and
  client-side UI state are not authority.
- Before any trip-child operation, Lambda verifies the trip/list/parent record
  by its server-generated base key and confirms the stored household and parent
  IDs match the request. Before any document operation, it verifies document
  metadata and its optional trip parent the same way. Household GSI results are
  for listings only and never authorise access.
- An inaccessible or nonexistent household/resource returns the same
  non-disclosing `404` response. Do not reveal whether another household or
  guessed identifier exists.
- Viewers are read-only. Only Owners manage membership, invitations, ownership
  and household deletion. Owners and Members edit planning content and may
  upload, download or delete documents. Viewers may list available-document
  metadata but cannot access document content. Upload form fields include the
  key only as part of the signed, short-lived S3 POST capability.

## 2. Common request and response conventions

- JSON request bodies use `Content-Type: application/json`. No request may
  provide authoritative `createdBy`, `ownerId`, caller `userId`, membership
  role or S3 object key.
- IDs are opaque server-generated identifiers. Path IDs select resources but
  do not prove access.
- List responses use `items` and an opaque `nextCursor` when more results are
  available. `limit` is an integer from 1 to 100; default 25. Cursor values are
  validated and scoped to the current query.
- Timestamps are RFC 3339 UTC. Civil dates use `YYYY-MM-DD`. Trip time zones are
  IANA names.
- Monetary values are integer minor units with an uppercase ISO 4217
  `currencyCode`. Floating-point amounts are rejected. An expense currency must
  equal the parent trip's currency.
- Household and trip names are trimmed, non-empty and length-limited. Free text
  is treated as untrusted text and is never rendered as HTML.
- Invitation email comparison trims and case-folds only. The account must have
  `email_verified=true`; no provider-specific alias rewriting is applied.
- Browser authentication uses Cognito SignUp/ConfirmSignUp/ForgotPassword
  actions and OAuth Authorization Code with PKCE for sign-in. The ID token used
  for API requests remains in memory so validated `email` and `email_verified`
  claims are available to Lambda; the refresh token and temporary PKCE
  state/verifier are in `sessionStorage`. Registration and recovery email
  addresses are also held there temporarily and removed after completion, not
  put in URL query strings. No client secret is used. This
  browser storage choice remains subject to XSS review before production.

## 3. Shared error envelope

Errors have this shape; messages are safe for users and do not contain claims,
tokens, personal data, storage keys or stack traces:

```json
{
  "error": {
    "code": "VALIDATION_FAILED",
    "message": "Check the highlighted fields.",
    "requestId": "opaque-correlation-id",
    "fieldErrors": {
      "startDate": "Must be on or before endDate."
    }
  }
}
```

| HTTP status | Meaning |
|---|---|
| `400` | Malformed JSON, invalid field/format/range, invalid cursor or unsupported query |
| `401` | Missing, invalid, expired or untrusted JWT |
| `403` | Authenticated but insufficient role; verified email does not match invitation |
| `404` | Resource absent or inaccessible; response does not disclose existence |
| `409` | State conflict, duplicate membership, stale update, currency conflict or last-Owner guard |
| `410` | A supplied invitation/export capability is expired, consumed or revoked where safe to distinguish |
| `413` | Upload/request exceeds configured byte limit |
| `415` | Unsupported content type or document format |
| `422` | A well-formed value fails a household-specific semantic check, such as a non-member assignee |
| `429` | Rate limit reached |
| `500` | Unexpected failure; generic message and request ID only |
| `503` | Temporary dependency/service unavailability; safe retry guidance |

Every endpoint below can return `401`, `429`, `500` or `503`. The table lists
additional expected endpoint-specific errors.

## 4. Endpoint contract

### Account and household

| Method and path | Request → response | Validation, role and household checks | Additional expected errors |
|---|---|---|---|
| `GET /v1/me` | No body → `200 UserProfile` | Implemented. Any authenticated user; profile key comes from JWT `sub`. Returns only subject and optional display name/email from claims. | `401` unauthenticated; `403` inactive profile |
| `GET /v1/me/households` | Query: `limit`, `cursor` → `200 MembershipPage` | Implemented. Any authenticated user; Query by JWT subject, return only that user's active memberships and per-household roles. | `400` invalid cursor; `401` unauthenticated |
| `POST /v1/households` | `{ "name": string }` → `201 HouseholdWithMembership` | Implemented. Verified account required. Reject unknown caller/owner/role fields. Transactionally create household, `OWNERCOUNT=1` and creator Owner membership. | `400` invalid name; `403` email unverified |
| `GET /v1/households/{householdId}` | No body → `200 Household` | Implemented. Any active member of this household. Read after active membership check. | `404` absent/inaccessible |
| `PATCH /v1/households/{householdId}` | `{ "name": string }` → `200 Household` | Implemented. Owner only; reject unknown fields; household must be active. | `400` invalid name; `403` non-Owner; `404` absent/inaccessible; `409` concurrent state change |
| `DELETE /v1/households/{householdId}` | `{ "confirmationName": string, "confirmPermanentDeletion": true }` → `202 DeletionJob` | Owner only. Name must exactly match current household name. UI must offer export and explain immediate application access revocation and proposed purge grace period. Stop API access and new file URLs immediately; an already-issued URL may remain usable until its five-minute maximum expiry. | `400` confirmation invalid; `403` non-Owner; `404` absent/inaccessible; `409` already deleting |
| `GET /v1/households/{householdId}/members` | Query: `limit`, `cursor` → `200 MembershipPage` | Implemented. Any active member. Query household member index; return role, status and optional display name, not private account details. | `400` invalid cursor; `404` absent/inaccessible |
| `DELETE /v1/households/{householdId}/members/me` | No body → `204` | Implemented. Caller leaves using JWT `sub`. Any active member. Owner leave uses atomic owner-count condition; a final Owner must transfer ownership. | `404` absent/inaccessible; `409 LAST_OWNER` |
| `PATCH /v1/households/{householdId}/members/{userId}` | `{ "role": "OWNER" \| "MEMBER" \| "VIEWER" }` → `200 Membership` | Implemented. Owner only. `userId` is the target, not caller identity. Target must be another active member; caller must use ownership transfer to change their own role. Cannot demote final Owner. | `400` invalid role; `403` non-Owner; `404` target/household unavailable; `409 LAST_OWNER`, `409 MEMBERSHIP_CONFLICT` or `409 SELF_ROLE_CHANGE_USE_TRANSFER` |
| `DELETE /v1/households/{householdId}/members/{userId}` | No body → `204` | Implemented. Owner only; target must be another active member. Caller leaves through `/members/me`. Removal of an Owner and decrement of owner count are atomic; final Owner cannot be removed. | `403` non-Owner; `404` target/household unavailable; `409 LAST_OWNER` or `409 SELF_REMOVAL_USE_LEAVE` |
| `POST /v1/households/{householdId}/ownership-transfers` | `{ "targetUserId": string, "actorNextRole": "OWNER" \| "MEMBER" }` → `200 OwnershipTransfer` | Implemented. Current Owner only. Target is an accepted active non-Owner member of the same household. Update both memberships and owner count atomically. | `400` invalid transition; `403` non-Owner; `404` target/household unavailable; `409` target already Owner or concurrent membership change |

### Invitations

| Method and path | Request → response | Validation, role and household checks | Additional expected errors |
|---|---|---|---|
| `GET /v1/households/{householdId}/invitations` | Query: `limit`, `cursor` → `200 InvitationPage` | Implemented. Owner only. Return pending invitations without tokens; expired records are not presented as usable. | `400` invalid cursor; `403` non-Owner; `404` absent/inaccessible |
| `POST /v1/households/{householdId}/invitations` | `{ "email": string, "role": "MEMBER" \| "VIEWER" }` → `201 Invitation` | Implemented. Owner only; validate recipient email syntax, normalise and enforce one pending invite per household/email. Generate a high-entropy token; store only SHA-256 digest; seven-day expiry. SES sends the raw token only in an invitation URL fragment; API response excludes it. | `400` invalid email/role; `403` non-Owner; `404` absent/inaccessible; `409` already a member or invitation conflict; `503` delivery unavailable |
| `DELETE /v1/households/{householdId}/invitations/{invitationId}` | No body → `204` | Implemented. Owner only. Resolve invitation under household and revoke conditionally; invalidate token and email lock atomically. | `403` non-Owner; `404` absent/inaccessible; `409` no longer pending |
| `POST /v1/invitations/accept` | `{ "token": string }` → `200 AcceptedInvitation` | Implemented. Authenticated, active account and verified email required. Hash token, direct GetItem, compare normalised verified JWT email, and transactionally check pending status, expiry, inviter/recipient active state, active household, membership and email lock before consuming. Never accept on GET/link preview. | `400` malformed token; `403` verified-email mismatch; `404` unknown token; `409` already a member/concurrent membership; `410` expired, revoked or consumed |

The invitation response deliberately excludes a bearer token. The implemented
delivery adapter uses Amazon SES; deployment requires a verified sender
identity and `SesFromAddress`. The generated invitation URL keeps the token in
its fragment so it is not sent in the initial HTTP request or referrer.

### Trips and itinerary activities

| Method and path | Request → response | Validation, role and household checks | Additional expected errors |
|---|---|---|---|
| `GET /v1/households/{householdId}/trips` | Query: `limit`, `cursor` → `200 TripPage` | Any active member. Query GSI1 by household; exclude deletion-pending records and hydrate base keys. | `400` invalid cursor; `404` absent/inaccessible household |
| `POST /v1/households/{householdId}/trips` | `{ "name", "destination?", "startDate", "endDate", "timeZone", "currencyCode", "budgetMinor?" }` → `201 Trip` | Owner or Member. Validate civil date order, IANA time-zone name, ISO 4217 currency and non-negative integer budget. Ignore creator/household IDs in body. | `400` invalid field; `403` Viewer; `404` inaccessible household |
| `GET /v1/households/{householdId}/trips/{tripId}` | No body → `200 Trip` | Any active member; strong GetItem by trip key, then verify its household ID and active state. | `404` trip absent, deleted or outside household |
| `PATCH /v1/households/{householdId}/trips/{tripId}` | Partial trip fields → `200 Trip` | Owner or Member. Revalidate date range, time zone and currency. Changing currency while expenses exist is rejected; no implicit conversion. | `400` invalid field; `403` Viewer; `404` trip unavailable; `409 CURRENCY_IN_USE` or stale update |
| `DELETE /v1/households/{householdId}/trips/{tripId}` | No body → `202 DeletionJob` | Owner or Member. Verify trip in same household; mark inaccessible immediately and schedule child/document cleanup. | `403` Viewer; `404` trip unavailable; `409` already deleting |
| `GET /v1/households/{householdId}/trips/{tripId}/itinerary` | Query: `limit`, `cursor` → `200 ActivityPage` | Any active member; verify parent trip first. Query GSI1 and hydrate base keys; the index orders by trip-local date/time, with untimed activities last each day. | `400` invalid cursor; `404` trip unavailable |
| `POST /v1/households/{householdId}/trips/{tripId}/itinerary` | `{ "title", "localDate", "startsAt?", "endsAt?", "locationText?", "notes?" }` → `201 ItineraryActivity` | Owner or Member; verify trip in same household. Timed entries use RFC 3339 instants, end after start, and local date consistent with trip time zone. | `400` invalid date/time/text; `403` Viewer; `404` trip unavailable |
| `PATCH /v1/households/{householdId}/trips/{tripId}/itinerary/{activityId}` | Partial activity fields → `200 ItineraryActivity` | Owner or Member; activity key must be within path household and trip. Revalidate all time/date relationships after merging. | `400` invalid field; `403` Viewer; `404` activity/trip unavailable; `409` stale update |
| `DELETE /v1/households/{householdId}/trips/{tripId}/itinerary/{activityId}` | No body → `204` | Owner or Member; verify activity belongs to the path trip and household. | `403` Viewer; `404` activity/trip unavailable |

### Expenses and budgets

| Method and path | Request → response | Validation, role and household checks | Additional expected errors |
|---|---|---|---|
| `GET /v1/households/{householdId}/trips/{tripId}/expenses` | Query: `limit`, `cursor` → `200 ExpensePage` | Any active member; verify trip first. Query GSI1 and hydrate base keys. Returns integer minor-unit values and explicit currency code. | `400` invalid cursor; `404` trip unavailable |
| `POST /v1/households/{householdId}/trips/{tripId}/expenses` | `{ "amountMinor", "currencyCode", "expenseDate", "description", "category?" }` → `201 Expense` | Owner or Member; amount is positive safe integer; currency must be supported ISO 4217 and equal trip currency; date is a civil date in trip context. Creator is JWT `sub`. | `400` invalid amount/currency/date; `403` Viewer; `404` trip unavailable; `409 CURRENCY_MISMATCH` |
| `PATCH /v1/households/{householdId}/trips/{tripId}/expenses/{expenseId}` | Partial expense fields → `200 Expense` | Owner or Member; expense must belong to path trip/household; validate merged amount/date and currency against trip. | `400` invalid field; `403` Viewer; `404` expense/trip unavailable; `409 CURRENCY_MISMATCH` or stale update |
| `DELETE /v1/households/{householdId}/trips/{tripId}/expenses/{expenseId}` | No body → `204` | Owner or Member; verify parent trip and expense in same household. | `403` Viewer; `404` expense/trip unavailable |

The optional trip budget is updated through `PATCH /trips/{tripId}` using
`budgetMinor` and `currencyCode`. A budget is non-negative; expenses are
positive. No conversion or payment operation exists.

### Packing lists and items

| Method and path | Request → response | Validation, role and household checks | Additional expected errors |
|---|---|---|---|
| `GET /v1/households/{householdId}/trips/{tripId}/packing-lists` | Query: `limit`, `cursor` → `200 PackingListPage` | Any active member; verify trip first. Query GSI1 and hydrate base keys. | `400` invalid cursor; `404` trip unavailable |
| `POST /v1/households/{householdId}/trips/{tripId}/packing-lists` | `{ "name": string }` → `201 PackingList` | Owner or Member; required trimmed name; parent trip must belong to household. | `400` invalid name; `403` Viewer; `404` trip unavailable |
| `PATCH /v1/households/{householdId}/trips/{tripId}/packing-lists/{listId}` | `{ "name": string }` → `200 PackingList` | Owner or Member; list must belong to path trip and household. | `400` invalid name; `403` Viewer; `404` list/trip unavailable |
| `DELETE /v1/households/{householdId}/trips/{tripId}/packing-lists/{listId}` | No body → `202 DeletionJob` | Owner or Member; verify list parent, hide immediately and schedule item cleanup. | `403` Viewer; `404` list/trip unavailable; `409` already deleting |
| `GET /v1/households/{householdId}/trips/{tripId}/packing-lists/{listId}/items` | Query: `limit`, `cursor` → `200 PackingItemPage` | Any active member; verify trip and list are in the same household. Query GSI1 and hydrate base keys. | `400` invalid cursor; `404` list/trip unavailable |
| `POST /v1/households/{householdId}/trips/{tripId}/packing-lists/{listId}/items` | `{ "label", "quantity?", "note?", "isPacked?", "assigneeUserId?" }` → `201 PackingItem` | Owner or Member. Validate text/quantity. If assignee supplied, verify an active membership in this household; do not treat it as caller identity. | `400` invalid field; `403` Viewer; `404` list/trip unavailable; `422` assignee not a household member |
| `PATCH /v1/households/{householdId}/trips/{tripId}/packing-lists/{listId}/items/{itemId}` | Partial item fields → `200 PackingItem` | Owner or Member; verify item, list and trip all belong to household. Re-check any assignee membership. | `400` invalid field; `403` Viewer; `404` item/list/trip unavailable; `422` invalid assignee |
| `DELETE /v1/households/{householdId}/trips/{tripId}/packing-lists/{listId}/items/{itemId}` | No body → `204` | Owner or Member; verify item parent chain. | `403` Viewer; `404` item/list/trip unavailable |

Assignee support is optional in the approved product requirements and remains
off unless product review approves it.

### Booking documents

| Method and path | Request → response | Validation, role and household checks | Additional expected errors |
|---|---|---|---|
| `POST /v1/households/{householdId}/documents/uploads` | `{ "fileName", "contentType", "sizeBytes", "tripId?" }` → `201 UploadIntent` | Owner or Member. Allow exactly PDF, JPEG, PNG or DOCX; file extension must agree with MIME type; maximum 10 MiB. Generate opaque object key and five-minute S3 presigned POST policy enforcing exact content type and declared size. Never accept an S3 key. | `400` invalid metadata; `403` Viewer; `404` household/trip unavailable; `413` too large; `415` unsupported type |
| `POST /v1/households/{householdId}/documents/{documentId}/complete` | No body → `200 DocumentMetadata` | Owner or Member; verify metadata belongs to household, then HEAD object and compare its stored size/Content-Type metadata before marking `AVAILABLE`. Store the verified S3 version ID and pin subsequent downloads to it. Completion is safe to retry after success. | `403` Viewer; `404` document/household unavailable; `409` upload missing or state conflict; `410` upload expired; `413` oversized object; `415` wrong stored content type |
| `GET /v1/households/{householdId}/documents` | Query: `tripId?`, `limit`, `cursor` → `200 DocumentPage` | Any active member. Query GSI1 by household and optional trip after verifying the parent trip. Viewers receive only `AVAILABLE` metadata; Owners/Members also receive `PENDING_UPLOAD` and `DELETE_PENDING` metadata so they can remove abandoned uploads or retry failed deletion. Never return object key or URL; omit `DELETED` tombstones. | `400` invalid query/cursor; `404` household/trip unavailable |
| `POST /v1/households/{householdId}/documents/{documentId}/download` | No body → `200 DownloadIntent` | Owner or Member only. Verify document and same-household trip parent, then HEAD the exact verified S3 version and compare size/type before issuing a five-minute attachment URL. If the stored object is missing or mismatched, delete all versions, tombstone the metadata and return `404`. Viewers cannot download. | `403` Viewer/non-member; `404` document/parent unavailable or orphaned metadata; `409` document not available |
| `DELETE /v1/households/{householdId}/documents/{documentId}` | No body → `204` | Owner or Member. Verify document belongs to household; mark `DELETE_PENDING` before deleting all versions of its exact S3 key, then retain a `DELETED` metadata tombstone. Retrying deletion is safe, including when the object is already absent. Existing presigned URLs may remain usable until their five-minute maximum expiry. | `403` Viewer; `404` document unavailable; `503` deletion pending and retry required |

The implemented allowlist is `application/pdf`, `image/jpeg`, `image/png` and
`application/vnd.openxmlformats-officedocument.wordprocessingml.document`;
the per-file limit is 10 MiB. Presigned POST conditions enforce exact declared
content type and size; completion verifies the object's stored S3 size and
Content-Type metadata. These checks do not inspect file contents or detect
malware/identity documents. Passport and
identity documents remain prohibited by product policy; content scanning and
quarantine still require a production decision. Never log signed URLs, raw
invitation tokens, file names or document contents.
The uploader sends the returned form fields unchanged plus the file in the
`file` field to the returned URL. Abandoned pending uploads are visible only to
Owners/Members and can be cleaned through the authorised delete endpoint.
Missing or mismatched objects for available metadata are reconciled during an
authorised download attempt. No scheduled orphan-cleanup worker is included in
this phase.

### Data export and account deletion

| Method and path | Request → response | Validation, role and household checks | Additional expected errors |
|---|---|---|---|
| `POST /v1/households/{householdId}/exports` | `{ "acknowledgeDocumentsIncluded": true }` → `202 ExportJob` | Proposed only. Viewer access is pending because the archive includes document contents; do not implement until policy is decided. | `400` acknowledgment missing; `404` household unavailable; `409` deletion pending |
| `GET /v1/households/{householdId}/exports/{exportId}` | No body → `200 ExportJob` | Requesting member only and still an active member. Check the household and requester on every poll; issue a private download URL only when ready. | `403` not requester; `404` job/household unavailable; `410` export expired |
| `POST /v1/me/exports` | No body → `202 ExportJob` | Authenticated account owner. Export own profile and own household membership IDs/roles/status only. | `409` deletion already pending |
| `GET /v1/me/exports/{exportId}` | No body → `200 ExportJob` | Authenticated requester only; user-partition lookup. Private short-lived URL only when ready. | `404` job unavailable; `410` export expired |
| `DELETE /v1/me` | `{ "confirmDeletion": true }` → `202 DeletionJob` | Authenticated account owner. Require all active memberships to be resolved first: leave non-owned households and transfer/delete owned households. Atomically mark account `DELETION_PENDING`; reject new operations, revoke sessions and prevent new invitations/exports; preserve shared content with neutral attribution. | `400` confirmation missing; `409 MEMBERSHIPS_REMAIN` or deletion already pending |

## 5. Concurrency-critical server rules

- **Accept invitation:** direct lookup by token digest; require verified-email
  match; use one `TransactWriteItems` operation conditioned on invite pending,
  not expired, inviter/recipient accounts and household active, and membership
  absent or previously removed. Delete the email lock only if it still points
  to this invitation. Consume invite, remove pending indexes and
  create/reactivate membership atomically. A replay or concurrent acceptance
  cannot create a second active membership.
- **Resend invitation:** atomically revoke the prior pending token and replace
  the per-household/per-email lock. If the lock changed concurrently, return
  `409` or retry by rereading the exact invitation keys.
- **Owner removal/demotion/leave:** update membership and `OWNERCOUNT` in one
  transaction. Decrement only with `ownerCount >= 2`.
- **Ownership transfer:** target must be an active non-Owner member. Promote
  target and apply actor's requested next role in one transaction. If the actor
  stays Owner, increment count; if they become Member, count remains unchanged.
- **Household and trip child access:** check the caller's membership, household
  lifecycle and the exact parent-child key relationship before returning or
  modifying any record.
- **Documents:** authorise metadata first; never sign a client-provided object
  key. Pin the verified S3 version ID at completion so a replayed upload form
  cannot change the version served by later authorised downloads. Mark deletion
  pending before asynchronous S3 cleanup. A signed URL is a
  short-lived bearer capability and is not revocable at the application layer
  until its expiry.

## 6. Implementation boundary and remaining work

The implementation includes authentication, household/membership management,
and private document upload/completion/list/download/deletion. The API does not
yet implement trip planning, expenses, packing, export, or account/household
deletion. No AWS resources have been deployed.

The production Lambda artifact must contain `dist/index.js` at its root path,
plus runtime dependencies; CloudFormation's handler is `dist/index.handler`.
No artifact has been staged and no AWS deployment has occurred. In-memory
handler tests do not prove DynamoDB transaction behavior; validate transaction
conditions against AWS-compatible integration tests before production.

## 7. Contract decisions to confirm

The remaining contract proposals include optional packing-item assignee,
export acknowledgement, malware scanning/quarantine and asynchronous
account/household deletion jobs. Document deletion is synchronous at the API
boundary and leaves a metadata tombstone after S3 object versions are removed.
