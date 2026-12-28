# FamilyTrip DynamoDB Data Model

**Status:** Approved persistence design; authentication and household records
are implemented, while planning-resource entities remain future scope.  
**Scope:** Logical entities, keys and access patterns. The API package contains
the current DynamoDB adapter. No AWS resources have been deployed.

## 1. Design decisions

- Use one DynamoDB table, provisionally named `FamilyTripData`, with string
  partition key `PK` and string sort key `SK`.
- Use two sparse global secondary indexes: a household resource/directory index
  and a pending-invitations-by-inviter index. Index names below are provisional.
- Store membership records in the user's partition for strongly consistent
  authorisation and household-chooser queries. Store resources under
  server-generated entity keys, and index them by household for paginated
  listings.
- Every resource read or write is household-scoped. The API validates the JWT,
  strongly reads the caller's account state and membership, retrieves the
  resource by its server-generated key, and confirms the household is active
  and its household and parent IDs match the request.
- Normal application flows use `GetItem`, `Query`, `BatchGetItem` and
  `TransactWriteItems`. They must not use `Scan`.
- Household listings use a GSI partition; user-to-household membership and
  individual resources use distinct base-table partitions. Monitor GSI
  hot-partition behaviour before production.

## 2. Table and indexes

### Base table

| Attribute | Type | Purpose |
|---|---|---|
| `PK` | String | Entity partition key |
| `SK` | String | Entity sort key |
| `entityType` | String | Discriminator used by application code |
| `GSI1PK`, `GSI1SK` | String, optional | Sparse household resource and directory index |
| `GSI2PK`, `GSI2SK` | String, optional | Sparse pending-invitations-by-inviter index |
| `ttlAt` | Number, optional | DynamoDB TTL cleanup timestamp in Unix seconds; never used as the expiry check |

### `GSI1` — `HouseholdResourceIndex`

- Partition key: `GSI1PK`
- Sort key: `GSI1SK`
- Projection: `KEYS_ONLY`; hydrate returned `PK`/`SK` values with
  `BatchGetItem` if additional attributes are needed.
- Household-owned item keys use
  `GSI1PK = HOUSEHOLD#<householdId>` and a type-prefixed `GSI1SK`:
  `MEMBER#<sub>`, `INVITE#<invitationId>`, `TRIP#<startDate>#<tripId>`,
  `ACTIVITY#<tripId>#<localDate>#<localTime-or-~>#<activityId>`,
  `EXPENSE#<tripId>#<expenseDate>#<expenseId>`,
  `PACKINGLIST#<tripId>#<listId>`,
  `PACKINGITEM#<tripId>#<listId>#<itemId>`,
  `DOCUMENT#HOUSEHOLD#<documentId>`,
  `DOCUMENT#TRIP#<tripId>#<documentId>`, and
  `EXPORT#<createdAt>#<exportId>`.
- Prefixes allow a Query for one resource kind and parent. Invitation IDs are
  the suffix so an Owner can resolve one invite with an exact Query. Activity
  keys preserve local date and time ordering; the literal `~` sorts untimed
  activities after timed activities for the same date. Expense keys preserve
  date ordering.
- GSI reads are eventually consistent and are for listing only, never for
  authorising a request. Hydrate returned base keys with `BatchGetItem` and
  recheck status/expiry before returning membership or invitation results;
  authorisation always uses the strongly consistent base-table membership
  record. Remove membership/invitation index keys in the same transaction when
  access is revoked or an invitation is no longer pending.

### `GSI2` — `InviterPendingInvitationIndex`

- Partition key: `GSI2PK`
- Sort key: `GSI2SK`
- Projection: `KEYS_ONLY`.
- Pending invitation keys:
  `GSI2PK = USER#<inviterSub>`,
  `GSI2SK = INVITE#PENDING#<createdAt>#<invitationId>`.
- Remove these attributes when an invitation is accepted, revoked or expired.
  Account-deletion cleanup may query this index; invitation acceptance also
  checks the inviter account's active state so eventual index propagation
  cannot keep a deleted inviter's invitation usable.

## 3. Entity key layout

`<id>` values are server-generated opaque identifiers. Cognito subjects are
taken only from validated JWT claims. User-provided names and file names are
attributes, never key material.

| Entity | `PK` | `SK` | Important attributes |
|---|---|---|---|
| User profile/account state | `USER#<sub>` | `PROFILE` | Optional display name, account state (`ACTIVE`, `DELETION_PENDING`, `DELETED`), timestamps |
| User's household membership | `USER#<sub>` | `HOUSEHOLD#<householdId>` | `role`, `status`, joined/updated timestamps; GSI1 keys |
| Household metadata | `HOUSEHOLD#<householdId>` | `META` | Name, lifecycle status, created/updated timestamps |
| Owner count guard | `HOUSEHOLD#<householdId>` | `OWNERCOUNT` | Integer `ownerCount`, `version` |
| Trip | `TRIP#<tripId>` | `META` | Household ID, name, destination text, dates, IANA time zone, status, currency, optional budget, optional `deletedAt`; GSI1 household listing key |
| Itinerary activity | `ACTIVITY#<activityId>` | `META` | Household/trip IDs, title, local date, optional instants, derived local sort time, location text, notes; GSI1 date/time-ordered listing key |
| Expense | `EXPENSE#<expenseId>` | `META` | Household/trip IDs, `amountMinor`, `currencyCode`, description, optional category, creator subject; GSI1 date-ordered listing key |
| Packing list | `PACKINGLIST#<listId>` | `META` | Household/trip IDs, name, timestamps, optional `deletedAt`; GSI1 listing key |
| Packing item | `PACKINGITEM#<itemId>` | `META` | Household/trip/list IDs, label, optional quantity/note, `isPacked`, optional member assignee; GSI1 listing key |
| Household-level document metadata | `DOCUMENT#<documentId>` | `META` | Household ID, opaque S3 key, verified S3 version ID, display name, media type, byte size, state, creator, upload expiry; GSI1 listing key |
| Trip-level document metadata | `DOCUMENT#<documentId>` | `META` | Same metadata plus parent `tripId`; GSI1 listing key |
| Household export job | `HOUSEHOLD#<householdId>` | `EXPORT#<exportId>` | Requester subject, state, expiry, opaque export object key |
| Personal export job | `USER#<sub>` | `EXPORT#<exportId>` | Requester subject, state, expiry, opaque export object key |
| Invitation | `INVITE#<tokenDigest>` | `META` | Invitation ID, household ID, normalised email, invited role, inviter subject, status and expiry; GSI1/GSI2 while pending |
| Pending invite email lock | `HOUSEHOLD#<householdId>` | `INVITEEMAIL#<emailKey>` | Current invitation digest and ID; conditional item used to prevent concurrent duplicate pending invites |

`emailKey` is an HMAC of the normalised email, using a server-side secret. It is
not the email itself and is not accepted from the client. Invitation records
contain the normalised invited email because acceptance compares it with a
verified Cognito email claim. Active membership records also retain the
normalised email internally so invite creation can detect an existing member;
the member-list API does not return it. Do not copy email into unrelated
records or logs.

S3 object keys are cryptographically random and unrelated to household IDs,
user IDs, email addresses, or supplied file names. `objectKey` is never returned
as document metadata; the key appears only in the short-lived signed POST form
fields required for direct upload and is never accepted from the client.
After upload verification, the API stores the S3 version ID alongside the
metadata and signs downloads for that exact version. This prevents a still-valid
replayed upload form from changing which verified file the application serves.

## 4. Data invariants

### Household and membership

- `role` is exactly `OWNER`, `MEMBER` or `VIEWER`; it is scoped to one
  household.
- `status` is `ACTIVE` or a non-authorising state such as `REMOVED`.
- The creator is derived from the validated JWT `sub`; household creation
  cannot specify a different creator or role.
- `OWNERCOUNT` is transactionally maintained with every membership operation
  that adds/removes an Owner. It must remain at least one while the household
  is active.
- Membership state used for authorisation is read from the base table with
  `ConsistentRead=true`, never from a GSI or a browser cache.
- The current implementation stores membership `email` only for invite
  duplicate checks, normalised from validated Cognito claims. It is omitted
  from membership API responses.
- A removed membership is retained as `REMOVED` without GSI keys. Reacceptance
  may reactivate it only through the invitation transaction, conditioned on
  membership being absent or `REMOVED`.

### Invitations

- The raw invitation token is high entropy, returned/delivered only to its
  intended recipient and never stored or logged. Store only
  `SHA-256(rawToken)` as `tokenDigest`.
- Proposed lifetime is seven days. The API checks `status=PENDING` and
  `expiresAt > now` on every acceptance even when TTL cleanup is enabled.
- At most one pending invitation exists for a normalised email in a household.
  Re-inviting replaces it transactionally: revoke the old token and update the
  email lock while creating the new invitation. A stale token remains unusable.
- Normalise recipient and verified Cognito email by trimming surrounding
  whitespace and comparing case-insensitively. Do not remove aliases or apply
  provider-specific transformations.
- `invitedRole` is only `MEMBER` or `VIEWER`. Owner status is assigned only
  through an explicit Owner-authorised membership operation.
- `expiresAt` is the invitation's logical expiry in Unix seconds.
  `ttlAt=expiresAt+30 days` (or `stateChangedAt+30 days` for a used/revoked
  invite) is cleanup only. Application code enforces expiry even if TTL
  deletion has not run; lifecycle approval remains required.

### Trips, times and money

- Trip `startDate` and `endDate` are ISO civil dates with
  `startDate <= endDate`.
- Every trip stores an IANA `timeZone` (for example, `Europe/London`). It is
  required and validated against the server's IANA time-zone database.
- Itinerary activities use `localDate` for date ordering. Timed activities
  store RFC 3339 instants normalised to UTC; their local display date/time is
  computed in the parent trip's time zone. The GSI sort key includes the
  derived local `HH:mm` for timed activities and `~` for untimed activities.
  If a date/time is supplied without a valid instant/offset, reject it rather
  than guessing through daylight-saving transitions.
- Monetary values are integer minor units (`amountMinor`, `budgetMinor`); no
  floating point amount is stored or accepted. Every monetary value has an
  explicit uppercase ISO 4217 `currencyCode`.
- A trip has one `currencyCode`; its budget and all expenses use that code.
  Currency conversion is not performed. Zero is valid for an optional budget;
  an expense amount must be greater than zero.

### Documents and exports

- Metadata and S3 object ownership are bound to a household, and optionally a
  trip. A trip-level document is valid only when the trip exists under the same
  household ID in the metadata and the verified parent trip record.
- The API resolves document metadata under the caller-authorised household
  before issuing a short-lived URL. It never trusts a client-supplied S3 key.
- Presigned document upload/download URLs expire within five minutes.
  Household deletion stops API access and new URL issuance
  immediately, but an already-issued document URL can remain usable until this
  maximum expires. Export links follow the separate proposed 24-hour limit.
- Metadata state is `PENDING_UPLOAD`, `AVAILABLE`, `DELETE_PENDING` or
  `DELETED`. Only `AVAILABLE` documents can be listed or downloaded.
- The implemented document allowlist is PDF, JPEG, PNG and DOCX MIME types,
  with a 10 MiB maximum. Upload policy conditions require the exact declared
  content type and byte size; completion verifies the S3 HEAD metadata.
- Upload-intent metadata records `uploadExpiresAt`; an expired upload cannot be
  completed. An Owner/Member can retry deletion of a pending or failed delete.
  S3 deletion removes every version for the exact opaque key before changing
  the metadata tombstone to `DELETED`.
- Abandoned pending uploads remain inaccessible to Viewers. Owners/Members can
  list pending/deletion-pending metadata and remove it through the authorised
  delete operation. An authorised download checks the verified object version;
  missing/mismatched objects are deleted and the metadata tombstoned. There is
  no scheduled cleanup worker in this phase; add one only after retention and
  operational ownership are approved.
- `uploadedBy`/`createdBy` are derived from JWT `sub`; clients cannot set them.
- Do not collect passport numbers, identity documents, or children's dates of
  birth.

## 5. Concurrency and transactions

Use `TransactWriteItems` for operations that change multiple invariants:

1. **Create household:** conditionally put household metadata, `OWNERCOUNT=1`,
   and the creator's Owner membership.
2. **Accept invitation:** strongly read the invitation by token digest; require
   verified JWT email to match; transactionally condition-check pending status,
   expiry, email, inviter and recipient account states `ACTIVE`, household state
   `ACTIVE`, and membership being absent or `REMOVED`; conditionally delete the
   email lock only if it still refers to this invitation; update invitation to
   accepted/remove pending-index keys; put/reactivate membership only if absent
   or previously removed. Concurrent acceptance, invitation replacement,
   account deletion or household deletion cannot create multiple memberships
   or add access after deletion begins.
3. **Revoke/resend invitation:** condition the transition on the current
   invitation being pending and the email lock still referring to it; update or
   replace the lock and invitation in the same transaction.
4. **Promote/demote/remove/leave Owner:** transact the membership change with
   an `OWNERCOUNT` update. Owner removal or demotion has
   `ownerCount >= 2` as a condition, so only one concurrent last-Owner
   departure can succeed. Increment the counter's `version` in the same update.
5. **Transfer ownership:** condition the target on being an active non-Owner
   member, promote them, apply the initiating Owner's requested next role, and
   update `OWNERCOUNT` in the same transaction. If the initiator remains an
   Owner, increment the count; if they become a Member, the count is unchanged.
6. **Create/modify trip children:** condition the activity, expense, packing
   item or document metadata operation on the parent trip/list belonging to the
   same household. Include a transaction condition on the caller's active
   membership and the household's active state for every mutation;
   membership/role updates themselves condition the actor membership directly.
   Do not use globally unique IDs as a substitute for these conditions.
7. **Begin household deletion:** condition the Owner's active membership and
   the household's `ACTIVE` state, then change the household state to
   `DELETION_PENDING` before scheduling cleanup. Invitation acceptance and all
   other mutations condition on the household remaining `ACTIVE`, so no
   transaction can create new access or content after deletion begins.
8. **Begin account deletion:** condition the profile state `ACTIVE` and absence
   of active household memberships, then set the profile to
   `DELETION_PENDING`. Invitation acceptance and new protected operations
   condition on the relevant account state remaining `ACTIVE`; session
   revocation and scheduled purge follow.

If a transaction condition fails, re-read only the relevant keys and return a
safe `409 Conflict` or `404 Not Found`; never retry a destructive change as a
success-shaped fallback.

## 6. Access patterns

| User flow | DynamoDB operation |
|---|---|
| List caller's active households | `Query` base table: `PK=USER#<JWT sub>`, `begins_with(SK, HOUSEHOLD#)`, filter `status=ACTIVE` |
| Authorise household request | Strongly consistent `GetItem` at `PK=USER#<JWT sub>`, `SK=HOUSEHOLD#<path householdId>`; check `ACTIVE` and role, then require household metadata state `ACTIVE` |
| Read household metadata | `GetItem` `PK=HOUSEHOLD#<householdId>`, `SK=META`; only after membership check |
| List household members | `Query GSI1` for `GSI1PK=HOUSEHOLD#<id>`, `begins_with(GSI1SK, MEMBER#)`; hydrate keys if needed |
| List pending household invitations | `Query GSI1` for `GSI1PK=HOUSEHOLD#<id>` and `begins_with(GSI1SK, INVITE#)` |
| Find/redeem invitation | Strongly consistent `GetItem` at `PK=INVITE#<SHA-256 token digest>`, `SK=META`, then conditional transaction |
| Prevent duplicate pending invitation by email | Strong `GetItem`/conditional write of `PK=HOUSEHOLD#<id>`, `SK=INVITEEMAIL#<HMAC email key>` |
| Revoke inviter's pending invitations | `Query GSI2` by `GSI2PK=USER#<JWT sub>`, then conditional transactions; acceptance independently checks inviter account state |
| List trips | `Query GSI1` by household with `begins_with(GSI1SK, TRIP#)`; paginate and hydrate base keys |
| Read/update/delete a trip | Strong `GetItem` at `PK=TRIP#<tripId>`, `SK=META`; verify stored household ID; writes condition parent and membership |

### Implemented subset and test limitation

The current API adapter implements profiles, household metadata, memberships,
the Owner-count guard, invitations and document metadata. Trip, itinerary,
expense, packing and export rows above remain contract design only. The handler
tests use an in-memory repository and do not verify AWS DynamoDB transaction
semantics; an AWS-compatible integration test must validate conditional
transactions before production use. The Lambda package and CloudFormation
templates have not been deployed.
| List itinerary activities | `Query GSI1` by household with `begins_with(GSI1SK, ACTIVITY#<tripId>#)`; local date/time sort key gives chronological order and puts untimed activities last each day |
| Read/update/delete an activity | Strong `GetItem` at `PK=ACTIVITY#<activityId>`, `SK=META`; verify household and trip IDs |
| List expenses | `Query GSI1` by household with `begins_with(GSI1SK, EXPENSE#<tripId>#)`; hydrate base keys |
| Read/update/delete an expense | Strong `GetItem` at `PK=EXPENSE#<expenseId>`, `SK=META`; verify household and trip IDs |
| List packing lists/items | `Query GSI1` by household with the `PACKINGLIST#<tripId>#` or `PACKINGITEM#<tripId>#<listId>#` prefix |
| Read/update/delete a packing list/item | Strong `GetItem` by `PACKINGLIST#<listId>` or `PACKINGITEM#<itemId>`; verify household, trip and list IDs |
| List household/trip documents | `Query GSI1` by household with `DOCUMENT#HOUSEHOLD#` or `DOCUMENT#TRIP#<tripId>#` prefix |
| Read a document | Strong `GetItem` at `PK=DOCUMENT#<documentId>`, `SK=META`; verify household and optional trip parent before signing |
| Complete or delete a document | Strong metadata `GetItem`, then conditional `TransactWriteItems` with active profile, write-role membership, household and optional trip checks |
| Remove a document object | Use the stored opaque key with paginated S3 `ListObjectVersions` and `DeleteObjects`; update `DELETE_PENDING`/`DELETED` metadata so retries are safe |
| Create/retrieve export | `PutItem`/`GetItem` under authorised household or user partition; verify requester and current membership before issuing download URL |
| Household deletion cleanup | Paginated `Query GSI1` by household for household-owned records and memberships; `Query` the household base partition for metadata, owner count and invite locks. Cleanup is idempotent and must account for GSI propagation lag. |
| Account deletion/export | Paginated `Query` `PK=USER#<JWT sub>`; query `GSI2` to invalidate pending invitations |

All queries must paginate. A `FilterExpression` may narrow a bounded Query result
but must not be used as a substitute for a key-based access pattern. No normal
user request may call `Scan`.

## 7. Decisions still requiring confirmation

- Confirm the one-currency-per-trip contract already proposed in the product
  requirements.
- Confirm treatment of ambiguous/nonexistent local times around daylight-saving
  transitions; this proposal requires an explicit RFC 3339 offset.
- Confirm document upload validation and malware-scanning policy.
- Confirm whether household-level booking documents remain in the MVP.
- Confirm invitations are delivered through email and who supplies the delivery
  provider. The API contract returns no raw token to the Owner.
- Confirm the exact deletion/export cleanup and backup schedule.

See [API.md](./API.md), [openapi.yaml](./openapi.yaml), and
[TEST_PLAN.md](./TEST_PLAN.md).
