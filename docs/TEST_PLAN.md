# FamilyTrip MVP Test Plan

**Status:** Local API handler tests and mocked Owner/Member/Viewer browser
journeys are implemented. The browser journeys do not use live Cognito or AWS.
Deployed AWS checks remain unrun; planning-feature API cases are not
implemented.  
**Related contract:** [API.md](./API.md), [DATA_MODEL.md](./DATA_MODEL.md),
[openapi.yaml](./openapi.yaml)

## 1. Test boundaries

- Handler integration tests use synthetic API Gateway v2 events and an
  in-memory repository. They verify application authorization and state
  outcomes, but do not validate API Gateway JWT cryptography or DynamoDB
  transaction semantics.
- API tests must use an isolated test environment and synthetic users,
  households, trips and files. Do not use real household data or production AWS
  resources.
- Generate valid JWTs through an approved test identity setup. Invalid-token
  cases must include forged, expired, wrong-issuer and wrong-audience tokens.
- Assert both the HTTP response and persisted state. A denied request must not
  produce a partial write, membership, export, S3 object or presigned URL.
- For inaccessible identifiers, assert the same safe response shape for
  nonexistent and cross-household resources.
- Do not log JWTs, invitation tokens, email addresses, file names, document
  contents or presigned URLs in test output.

## 2. Synthetic fixture

Create:

- User `ownerA` as the only Owner in household A.
- User `ownerA2` as a second Owner, plus Member `memberA` and Viewer `viewerA`
  in household A.
- User `ownerB` as Owner and `memberB` as Member in household B.
- Unverified user `unverifiedC`, removed user `removedA`, and a separate
  non-member user.
- At least one trip, activity, expense, packing list/item and available private
  document in each household. Keep IDs unrelated to user-controlled data.
- Pending, expired, revoked and consumed invitations with distinct synthetic
  verified emails.

## 3. Negative access test cases

| ID | Attack or invalid state | Request/conditions | Expected result and invariant |
|---|---|---|---|
| SEC-01 | No credentials | Call every protected route without `Authorization` | `401`; no data or mutation. |
| SEC-02 | Invalid JWT | Use malformed, expired, forged-signature, wrong-issuer and wrong-audience tokens | `401`; Lambda does not treat claims as trusted; no data or mutation. |
| SEC-03 | Forged caller identity | Auth as `memberA`, submit `userId=ownerA` or `createdBy=ownerA` in a content request | Reject unknown/forbidden fields with `400` or ignore only where contract explicitly says; persisted actor remains `memberA`. |
| SEC-04 | Forged household role | Auth as Viewer and submit `role=OWNER`, `isOwner=true` or a Cognito group-like field on a content request | `400` for unsupported fields or normal Viewer permission result; no role or data change. |
| SEC-05 | Cross-household read | Auth as `memberB`; request household A, its trips and child IDs | Non-disclosing `404`; no A metadata returned. |
| SEC-06 | Cross-household write | Auth as `memberB`; POST/PATCH/DELETE against household A resources | `404`; no A item changes and no side effects. |
| SEC-07 | Cross-parent trip ID | Auth as `memberA`; put a trip B ID under household A path, or activity/expense ID from a different trip | `404`; no result or mutation, even if the child ID is valid elsewhere. |
| SEC-08 | Cross-household document ID | Auth as `memberB`; list, complete, download or delete document A by guessed ID | `404`; no object metadata or presigned URL; no S3 operation on A's object. |
| SEC-09 | Non-member read via GSI | Place a stale/eventually-consistent member-index entry for a removed/non-member user, then request household data | Strong base-table membership check denies access; GSI presence never authorises. |
| SEC-10 | Revoked membership with still-valid JWT | Remove `memberA` while their JWT is unexpired, then access household A | `404` on subsequent protected request; cached/client role cannot preserve access. |
| SEC-11 | Viewer writes planning content | `viewerA` POST/PATCH/DELETE trip, activity, expense, list or item | `403`; every record remains unchanged. |
| SEC-12 | Viewer administers household | `viewerA` creates/revokes invite, changes/removes a member, transfers ownership or deletes household | `403`; no membership, invite or lifecycle change. |
| SEC-13 | Member administers household | `memberA` calls Owner-only invite, membership, transfer or household-delete operation | `403`; no side effect. |
| SEC-14 | Viewer uploads/deletes file | `viewerA` requests upload intent, upload completion or document deletion | `403`; no signed upload URL, metadata transition or object deletion. |
| SEC-15 | Viewer downloads private document | `viewerA` is an active household member and requests a valid A document | `403`; no download URL is generated and no S3 operation occurs. |
| SEC-16 | Forged target member ID | Non-Owner supplies a valid `userId` on member patch/delete; Owner targets a user not in the household | Non-Owner gets `403`; invalid target gets non-disclosing `404`; no other household role is modified. |
| SEC-17 | Sole Owner leaves | `ownerA` is the only Owner and requests self-leave | `409 LAST_OWNER`; membership remains active and owner count stays one. |
| SEC-18 | Sole Owner removed/demoted | Attempt to remove or demote the only Owner | `409 LAST_OWNER`; no membership/owner-count change. |
| SEC-19 | Concurrent last-Owner changes | With two Owners, concurrently remove/demote/leave both | At most one operation succeeds; final active owner count is at least one; failed transaction has no partial membership change. |
| SEC-20 | Invalid ownership transfer | Non-Owner initiates transfer; target is absent, inactive, in another household, already Owner, or the actor | Deny (`403`, `404` or `409` as specified); no role/count changes. |
| SEC-21 | Concurrent ownership transfer | Race a transfer against removal/demotion of the same target or actor | Conditional transaction prevents inconsistent roles and owner count; exactly a valid final state remains. |
| SEC-22 | Unverified invitation acceptance | `unverifiedC` submits a valid invitation token | `403`; no membership created and no household details disclosed. |
| SEC-23 | Invitation email mismatch | Authenticated verified email differs from the invitation's normalised recipient | `403`; token does not create membership; response reveals no household details. |
| SEC-24 | Invitation email normalisation | Compare addresses after trim/case-fold only; include provider-specific aliases | Trim/case-only match succeeds; alias rewriting is not performed; mismatches do not create membership. |
| SEC-25 | Expired invitation before TTL cleanup | Submit a token whose `expiresAt <= now` while its DynamoDB item remains | `410`; no membership. Expiry is enforced by application condition, not TTL. |
| SEC-26 | Revoked or consumed invitation replay | Submit revoked token, then submit an accepted token again | `410`; no second membership and no disclosure of household content. |
| SEC-27 | Concurrent invitation redemption | Submit the same valid token simultaneously from matching account sessions | At most one transaction creates membership; every other request returns a safe conflict/used response. |
| SEC-28 | Wrong invitation token | Submit malformed/random token or token for another household | `400`/`404`; no household existence or email data disclosed; rate limit repeated attempts. |
| SEC-29 | Link preview accepts invitation | Send GET or automated preview request to invitation acceptance route | No state change; acceptance requires authenticated POST. |
| SEC-30 | Re-invitation races | Concurrently issue/reissue an invite for same household and normalised email | At most one invitation remains pending; replaced token is unusable; stale lock conditions fail safely. |
| SEC-30a | Duplicate pending invitation | Issue a second invitation to the same normalised email, then accept the old and new tokens | Old token is unusable; only the replacement can create membership. Concurrency behavior still requires DynamoDB-backed testing. |
| SEC-31 | Deleted inviter's pending invitation | Delete inviter account, then attempt acceptance of its still-indexed invitation | Acceptance is denied by inviter account-state condition even before cleanup index propagation. |
| SEC-32 | Invalid financial amounts | Submit floating-point, string, negative, zero-expense, overflow or missing-currency values | `400`; no rounded/coerced amounts are stored. Budget may be zero; expense must be positive integer minor units with supported explicit ISO code. |
| SEC-33 | Expense currency mismatch | Submit or patch expense currency different from trip currency | `409 CURRENCY_MISMATCH`; no implicit conversion or mutation. |
| SEC-34 | Invalid trip dates/time zone | Invalid date order, unknown IANA zone, or malformed time-zone identifier | `400`; no trip is created/updated. |
| SEC-35 | Invalid activity time | End instant before start, local date inconsistent with trip zone, or invalid/ambiguous local time without explicit offset | `400`; no activity is created/updated. |
| SEC-36 | Invalid packing assignee | Assign item to a user who is not an active member of this household | `422`; no item write. |
| SEC-37 | Public S3 access | Attempt unauthenticated bucket listing/object GET for a valid document key | Denied by bucket policy/public-access settings; object contents and listing unavailable. |
| SEC-38 | Forged upload metadata/key | Submit executable or disallowed media type, oversized file, spoofed content type, or client-supplied S3 key | `400`, `413` or `415`; no usable upload URL or available document metadata. S3 POST conditions enforce exact declared type and size; completion checks HEAD metadata. |
| SEC-39 | Upload completion for another household | Complete a pending upload using another household's document ID | `404`; no `HEAD` or state transition for the other household's object. |
| SEC-40 | Expired download URL | Use a document URL after its expiry or for another object | Expired link fails; URL cannot access a different object. No fresh URL is issued without a new authorisation request. |
| SEC-41 | Delete document then request download | Mark document `DELETE_PENDING`, then request another download | Denied (`404`/`409`); no new URL. An already issued URL may work only until its five-minute maximum expiry. Deletion removes every S3 version before marking metadata `DELETED`. |
| SEC-41a | Replay an unexpired upload form after completion | Upload a second version to the same S3 key after the first version is verified | New downloads remain pinned to the verified version ID; deletion removes all versions for the key. |
| SEC-41b | Orphaned document metadata | Remove the verified object version while metadata remains `AVAILABLE`, then request download | No URL is issued; all remaining versions are removed and metadata becomes `DELETED`. |
| SEC-41c | Abandoned upload metadata | Create a pending upload, then list as Owner/Member and Viewer | Owner/Member can see and delete the pending record; Viewer cannot see it or access the object. |
| SEC-42 | Export by non-member/non-requester | Request or retrieve household export without active membership, or retrieve another user's export ID | Non-disclosing denial; no job content or URL. Recheck current membership and requester on retrieval. |
| SEC-43 | Export after household deletion/revocation | Retrieve an export after membership removal or household deletion | Denied; no new signed download URL. Expired exports return `410`. |
| SEC-44 | Account deletion with memberships | Request account deletion while active membership remains, especially as final Owner | `409 MEMBERSHIPS_REMAIN`; identity and shared household data remain unchanged. |
| SEC-45 | Household deletion by non-Owner | Member or Viewer requests household deletion with the correct name | `403`; household stays active and files remain protected. |
| SEC-46 | Household deletion blocks application access | Owner starts deletion, then any member tries data/file access or requests a new download URL before purge finishes | API access and new URLs are denied immediately; invitations are unusable. A URL issued before deletion may work only until its five-minute maximum expiry and fails after expiry. Background purge can be retried without restoring access. |
| SEC-47 | Oversized/invalid pagination | Send `limit` outside 1–100 or cursor from another query/household | `400`; cursor cannot be used to enumerate another household. |
| SEC-48 | Account deletion races invitation acceptance | A verified user with no memberships concurrently accepts an invitation and starts account deletion; repeat with account deletion committed first | At most one transition succeeds: acceptance before deletion leaves a membership and deletion returns `409 MEMBERSHIPS_REMAIN`; deletion first sets `DELETION_PENDING` and acceptance cannot create membership. |
| SEC-49 | Document metadata belongs to another household | Auth as `ownerB`; use a valid document ID from household A under household B's path | `404`; do not call S3 or disclose document metadata. |
| SEC-50 | Upload completion has no object | Create an upload intent but do not POST an object, then call completion | `409 UPLOAD_NOT_FOUND`; metadata remains pending and is not listed or downloadable. |
| SEC-51 | Object metadata does not match intent | Upload mismatched content type/size, then complete | Reject with `415`/`400`/`413`, delete all object versions, and do not mark metadata available. |
| SEC-52 | S3 deletion fails after access revocation | Cause version deletion to fail, then retry DELETE after restoring S3 | First request returns `503` with metadata `DELETE_PENDING`; retry deletes the exact key's versions and leaves metadata `DELETED`. |
| SEC-53 | Sensitive exception text in structured logs | Cause an unexpected error whose message contains synthetic bearer-token/email strings | Log contains only request ID, route key and error name; exception message and personal data are absent. |

## 4. Owner-count and invitation race assertions

These are transaction-level invariants, not timing-dependent UI assertions:

- For every completed Owner membership mutation, recompute Owner rows in the
  isolated test fixture and compare with `OWNERCOUNT`.
- No transaction outcome may leave an active household with zero Owners.
- Concurrent invitation accepts produce zero or one active membership for the
  invited user and consume the invitation at most once.
- A request rejected by a DynamoDB conditional/transaction conflict must not
  partially change an invitation lock, membership, owner counter or content row.

## 5. Current coverage and execution status (7 December 2026)

`api/test/http.integration.test.ts` exercises unauthenticated access,
cross-household non-disclosure, forged request identity/role fields, household
creation from authorizer claims, Viewer escalation, verified-email invitation
binding, expiry, replay, sequential duplicate-invitation replacement,
ownership transfer, concurrent last-Owner departures and SES delivery failure.
It also verifies cross-household document non-disclosure, Viewer
upload/download denial, unsupported/oversized uploads, unresolved document
cleanup, missing-object reconciliation, short-lived download intent, deletion
retry and safe structured error logging. These run against `MemoryRepository`
and a fake object store; they are not proof of DynamoDB's atomic transaction
behavior.

`api/test/dynamoRepository.test.ts` inspects generated transaction actions and
document-list state filtering. This tests request construction, not DynamoDB's
execution semantics. Before production, add DynamoDB-backed invitation
replacement/revocation races and API Gateway/Cognito validation tests for
issuer/audience/signature/expiry.

`src/services/authService.test.ts` exercises PKCE, OAuth state validation,
code exchange and safe return paths. Playwright does not contact Cognito or
AWS. Its synthetic route-intercepted browser checks cover mocked OAuth login
and logout; Owner household creation and invitation; Member invitation
acceptance; Member/Viewer invitation-control visibility; unavailable planning
and document routes; sign-up/email verification; and narrow public/auth
layouts. These checks verify browser wiring and UI state only. The mock tokens
are not cryptographically validated, and the mock API does not prove backend
authorisation, membership persistence, S3 behavior or AWS service integration.
The browser run also exposed duplicate OAuth callback processing under
React StrictMode's effect replay; the app now shares one callback-completion
promise so the authorization code is exchanged once per app mount.

The requested trip creation, itinerary, budget/expense and packing journeys
could not be exercised because their API routes are not implemented and the
signed-in app renders those routes as unavailable. The document journey could
not be exercised through the UI because documents are not connected in the
signed-in session. No real synthetic Cognito accounts or deployed AWS test
environment were configured. Expired/duplicate invitation, last-Owner,
cross-household, role-escalation, unauthenticated API, invalid-input and
service-error cases remain handler-level tests or documented cases, not live
browser/API integration results.

Actual commands/results on 8 December 2026:

- Frontend: `npm run lint`, `npm run typecheck`, `npm test` (4 files, 10
  tests) and `npm run build` passed.
- Playwright: `npm run test:e2e` passed (8 Chromium tests). This includes
  five route-intercepted synthetic account/role journeys. The mobile check
  used a 390x844 viewport; the mocked Owner member-management page and the
  public/authentication pages had no horizontal overflow.
- API: from `api/`, `npm run lint`, `npm run typecheck`, `npm test` (3 files,
  29 tests) and `npm run build` passed.
- CloudFormation: AWS CLI `validate-template` passed for `api.yaml`,
  `data.yaml`, `identity.yaml`, `root.yaml` and `storage.yaml`. `cfn-lint` was
  not installed in the environment.
- No AWS resources were created or deployed. These results do not prove a
  deployed authorizer, live S3 privacy, API throttling, alarm delivery,
  DynamoDB transaction outcomes or recovery.

## 6. Frontend authentication tests

The frontend test suite covers:

- The public landing page's main landmark, heading and account actions.
- Accessible field error/hint descriptions and button activation.
- PKCE, OAuth state validation, safe return paths and ID-token extraction.
- Mock-service Viewer and last-Owner safeguards retained from the UI prototype.
- Playwright sign-up and email verification against a mocked Cognito endpoint.
- Route-intercepted mock OAuth login/logout, Owner household creation and
  invitation, Member invitation acceptance, Member/Viewer invitation-control
  visibility, and the explicit unavailable state for planning/document routes.
- Public/authentication page overflow at a narrow mobile viewport.

These tests do not prove Cognito cryptographic validation, deployed backend
authorisation, DynamoDB transaction behavior, real uploads, exports, deletion,
or AWS isolation. The synthetic browser journeys validate UI behavior only;
live Cognito accounts and AWS resources are not configured or deployed.
