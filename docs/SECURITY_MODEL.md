# FamilyTrip MVP Security Model

**Status:** Proposed security requirements for review  
**Related documents:** [PRODUCT_REQUIREMENTS.md](./PRODUCT_REQUIREMENTS.md),
[ARCHITECTURE.md](./ARCHITECTURE.md)

## 1. Assets and security goals

Assets include authentication sessions, account identifiers, household
membership and roles, trips and itineraries, budgets/expenses, packing lists,
invitation tokens, booking documents, exports, and deletion state.

Security goals:

- Only authenticated, currently authorised household members can access
  household data.
- Household-specific roles are enforced by the backend on every protected
  operation.
- A user cannot cross household boundaries by guessing or substituting IDs.
- Invitations and file/export links are temporary, scoped capabilities.
- Personal data is minimised, protected in transit/at rest and deleted according
  to an approved lifecycle.
- Security failures are explicit to the user without leaking another
  household's data.

## 2. Trust boundaries and threat cases

| Boundary/threat | Required control |
|---|---|
| Browser is modified or sends forged user/household/role fields | Ignore browser identity/role claims; derive principal from validated JWT and load membership server-side. |
| Attacker guesses household, trip, member, invitation or document IDs | Verify household membership and resource ownership for every lookup and mutation; return non-disclosing inaccessible-resource errors. |
| User has different roles in different households | Resolve the membership and role for the exact household on each request; never use a global role. |
| Viewer calls write API directly | Enforce role permissions in backend handlers, not only UI controls. |
| Membership is revoked while a session remains valid | Check current membership on every protected request; do not rely on JWT role/group data as current household authority. |
| Invitation is forwarded, replayed, brute-forced or accepted with another email | High-entropy random token; store verifier/hash only; bind to normalised verified email; short expiry; rate limit attempts; atomic one-time redemption; revoke support. |
| Concurrent actions remove/demote the final Owner | Perform last-Owner check and membership mutation atomically/transactionally. |
| Public or guessed S3 object access | Block public access; use opaque object keys; issue object-scoped short-lived URLs only after backend authorisation. |
| Presigned URL leaks through logs/referrer/analytics | Never log or analyse it; avoid putting it in durable navigation/history; short expiry; HTTPS; use attachment disposition where appropriate. |
| Malicious or unsafe file upload | Allowlist formats, enforce size/content constraints server-side, randomise object keys, prevent public execution/rendering; decide and implement malware scanning before launch. |
| Cross-site scripting or request forgery | Escape/render user text safely; use restrictive security headers and a CSP; use secure session/token handling and appropriate CSRF protections for the chosen auth flow. |
| API abuse or token/invite brute force | Rate limits, payload limits, input validation, monitoring and generic sensitive-flow errors. |
| Sensitive data leaks from logs or errors | Structured allowlisted logs; no tokens, personal content, email, invitation secrets, filenames or signed URLs; sanitise errors. |
| Account/household deletion leaves data accessible | Immediate access revocation and explicit deletion state before asynchronous purge; revoke sessions or remove memberships as appropriate. |

## 3. Authentication and identity

- Use Amazon Cognito for registration, email verification, sign-in, token
  issuance and account recovery under the approved identity configuration.
- API Gateway validates token signature, issuer, audience/client and expiry.
  Lambda uses only validated claims, including the stable Cognito subject, as
  the actor identity.
- Do not accept `userId`, `createdBy`, household role or owner identity from
  request bodies as authoritative.
- Require verified email before household creation or invitation acceptance.
- Do not store passwords in application records, frontend storage, logs or
  analytics. Choose a token/session storage pattern after reviewing the
  Cognito integration and XSS/CSRF trade-offs.
- A valid token proves identity, not current household membership or role.
  Membership and role are checked in application data for each protected
  operation.

## 4. Authorisation and household isolation

For each protected request, the backend must:

1. Require a validated authenticated principal.
2. Validate request shape, IDs and action.
3. Load the membership for the principal and requested household.
4. Reject missing, inactive or suspended membership without disclosing
   household details.
5. Check the required Owner/Member/Viewer permission for the operation.
6. Resolve the requested resource constrained to that same household and
   parent resource.
7. Apply the operation and return only data the member is allowed to see.

All roles may read household planning data, including budget/expenses and
booking-document metadata/content, as proposed. Viewers are read-only. Only
Owners can administer invitations and membership, change roles, transfer
ownership, and delete a household. Owners and Members can edit planning data
and upload/delete booking documents.

Membership removal, role demotion and ownership transfer must preserve at least
one Owner. Concurrent changes must use a transactional condition so two
requests cannot both pass a stale “another Owner exists” check and leave none.
If a user belongs to multiple households, actions in one do not grant, remove or
change authority in another.

## 5. Invitation controls

- Generate a cryptographically secure, unguessable token with sufficient
  entropy; do not use sequential IDs or household identifiers as secrets.
- Store a one-way verifier/hash, recipient email in normalised form, household,
  intended role, expiry, status and inviter subject.
- Proposed expiry is seven days; expiry is checked in application logic.
- Accept only after authentication and verified-email matching. Do not
  auto-accept on link preview or GET request.
- Use a state transition/conditional transaction so invitation consumption and
  membership creation are atomic and idempotent.
- Prevent invitation roles from being Owner; ownership requires an explicit
  authenticated Owner action for an accepted member.
- Revocation and household deletion immediately invalidate the token.
- Rate limit invitation issue and redemption attempts; do not confirm whether
  an arbitrary email belongs to an account.

## 6. Booking documents and exports

- Store documents and exports in private S3 buckets with public access blocked,
  encryption at rest and TLS in transit.
- Use server-generated opaque keys unrelated to names, emails or sequential
  household identifiers. Store display metadata separately and expose it only
  to authorised members.
- Authorise every upload, metadata read, download and delete. The backend
  creates short-lived presigned URLs for a single known object and intended
  operation only after checking current membership and role.
- Restrict upload size and media types; verify metadata after upload. Do not
  trust the browser's content-type or filename. Block executable content and
  serve files as downloads rather than inline active content where feasible.
- Confirm malware-scanning requirements and upload quarantine before production.
- Exports are equally sensitive: generate privately, authorise retrieval again,
  use short-lived links and delete temporary artefacts at the approved expiry.
- Never log presigned URLs, object keys where they reveal relationships, file
  names, document content or export contents.

## 7. Privacy, retention and deletion

### Data minimisation

Collect only what the MVP needs: verified email for account/invitation matching,
optional display name, household name, planning content, expense amounts and
dates, and document metadata/content. Do not collect children's dates of birth,
passport numbers, identity documents, payment-card or bank details. Avoid
unnecessary free-text personal details and warn users against storing sensitive
identity information in notes/documents.

### Proposed retention lifecycle

- Active household content remains while the household exists.
- Invitation tokens are invalid immediately on use, revoke or expiry; expired
  metadata is proposed to be purged within 30 days.
- Export links expire after a proposed 24 hours and temporary export files are
  purged on expiry.
- Account and household deletion use a proposed 30-day grace period. Household
  access is revoked immediately; data is purged after the grace period subject
  to approved backup lifecycle and legal obligations.
- Minimal security audit events have a proposed 90-day retention, without
  tokens or personal content.
- Backup expiry, restore-time deletion handling and legal exceptions require
  explicit policy approval.

### Account and household deletion controls

- Account deletion requires the user to transfer or delete every household
  they own and leave other households. It must not strand an active household
  with no Owner.
- Removing an account does not remove shared household records by default;
  personal profile data is removed and creator attribution is neutralised.
- Household deletion is Owner-only, clearly confirmed, immediately blocks
  members and documents, invalidates invitations and schedules purge.
- Retain only data required for an explicitly approved legal/security purpose;
  define such exceptions and user notice before implementation.
- Deletion workflows must be retryable and observable without logging sensitive
  payloads. Failed purge work must alert operators and not silently report
  completion.

## 8. Input validation, errors and browser security

- Validate type, length, format, ranges and parent-child relationships at the
  backend boundary. Treat all user text and uploaded metadata as untrusted.
- Use parameterised SDK operations and strict allowlists; avoid interpolating
  user values into expressions, HTML or logs.
- Apply request size limits, API throttling and appropriate CORS origin/method
  restrictions.
- Use secure transport, content security policy, frame protections and other
  security headers appropriate to the final hosting/authentication model.
- Return stable safe error codes. Do not reveal whether an inaccessible
  household/resource exists; do not return stack traces, claims or internal
  storage details.
- Client-side validation improves usability only and never replaces
  server-side validation.

## 9. Logging, monitoring and least privilege

- Log request correlation ID, operation category, outcome and non-sensitive
  technical context only. Avoid request/response bodies and user free text.
- Never log JWTs, refresh tokens, passwords, invitation tokens, emails,
  presigned URLs, file names or document content.
- Restrict Lambda roles to required DynamoDB keys/indexes and S3 prefixes where
  supported. Separate public-asset access from private-document access.
- Use GitHub OIDC for CI deployment identity with narrowly scoped trust and
  permissions; do not commit AWS credentials or secrets.
- Monitor repeated auth failures, invitation abuse, denied cross-household
  attempts, upload errors and deletion/export failures without collecting
  unnecessary personal data.
- Define secret rotation, incident response, backup/restore and operational
  access procedures before launch.

## 10. Security acceptance checklist

- [ ] JWT validation rejects invalid issuer, audience, signature and expiry.
- [ ] Every protected API handler obtains the actor from validated claims.
- [ ] Membership and role are checked server-side for every protected
      household operation.
- [ ] Cross-household access tests cover guessed household and child-resource IDs.
- [ ] Viewer direct-write requests are denied.
- [ ] Last-Owner protection holds under concurrent operations.
- [ ] Invite mismatch, expiry, revocation, replay and concurrency are tested.
- [ ] S3 public access is blocked; unauthorised users cannot list or fetch objects.
- [ ] Presigned URLs are short-lived and scoped; logs contain no secrets.
- [ ] Account and household deletion revoke access before purge and preserve the
      Owner invariant.
- [ ] Logs and errors contain no tokens or personal content.
- [ ] File type/size, rate limits, CORS and browser security headers are verified.

## 11. Decisions requiring approval

Resolve the product decisions in [PRODUCT_REQUIREMENTS.md](./PRODUCT_REQUIREMENTS.md)
and specifically approve invitation expiry, token delivery, Cognito flow/session
storage, MFA policy, document limits/scanning, export access, deletion grace and
backup retention before implementation or deployment.
