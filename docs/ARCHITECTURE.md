# FamilyTrip MVP Architecture

**Status:** Proposed logical architecture for review; not an infrastructure
deployment specification  
**Related documents:** [PRODUCT_REQUIREMENTS.md](./PRODUCT_REQUIREMENTS.md),
[SECURITY_MODEL.md](./SECURITY_MODEL.md), [ARCHITECTURE_DIAGRAM.md](./ARCHITECTURE_DIAGRAM.md)

## 1. Architecture principles

- Keep household data private and require server-side authorisation for every
  protected operation.
- Derive the actor from a validated Cognito JWT, not browser-supplied user,
  household or role claims.
- Scope data access to a verified household membership and role.
- Use query-based DynamoDB access patterns; do not scan tables for normal
  requests.
- Keep S3 private and issue short-lived, object-specific presigned URLs only
  after backend authorisation.
- Minimise personal data and avoid collecting children's dates of birth,
  passport numbers or identity documents.
- This document does not approve AWS resource creation, deployment, or spend.

## 2. Logical architecture

```mermaid
flowchart LR
    Visitor[Visitor or household member]
    Web[Responsive React + TypeScript web app]
    CDN[CloudFront]
    Static[S3 static website assets]
    Auth[Amazon Cognito]
    API[API Gateway HTTP API]
    Fn[TypeScript Lambda API]
    DB[(DynamoDB)]
    Docs[(Private S3 booking documents)]

    Visitor --> CDN
    CDN --> Static
    Web --> Auth
    Web -->|HTTPS + bearer JWT| API
    API -->|JWT authorizer and validated claims| Fn
    Fn -->|Membership-scoped queries| DB
    Fn -->|Authorise, then issue short-lived URL| Docs
    Web -.->|Direct upload/download using temporary URL| Docs
```

The dotted browser-to-S3 path is available only after the API authorises the
specific document operation. The bucket remains private; a presigned URL is a
temporary bearer capability and must be treated as sensitive.

## 3. Components and responsibilities

- **React/Vite web app:** public landing and authenticated user experience.
  It sends the access token obtained through the approved Cognito flow, but
  never treats UI visibility or client-held role data as security enforcement.
- **CloudFront and static S3:** serve the public application assets. This bucket
  contains no household documents or secrets.
- **Amazon Cognito:** registration, verification, sign-in and token issuance.
  Application APIs do not receive or store user passwords.
- **API Gateway HTTP API:** HTTPS API entry point and JWT validation against the
  configured Cognito issuer/audience.
- **TypeScript Lambda:** request validation, claim-derived identity, household
  membership and role checks, business rules, DynamoDB access and authorised
  document URL issuance.
- **DynamoDB:** household, membership, invitation, trip and planning records.
- **Private S3:** booking documents and temporary export artefacts. Public
  access is blocked; access is through authorised backend operations and
  short-lived signed URLs only.
- **GitHub Actions with GitHub OIDC:** proposed CI/CD identity mechanism; use
  least-privilege roles and never store long-lived AWS credentials in the
  repository.

## 4. Proposed data and access patterns

Logical entities:

- `UserProfile`: Cognito subject, optional display name and minimal settings.
  Email verification state is sourced from validated identity claims where
  possible; avoid copying email into unrelated records.
- `Household`: generated ID, name, created/updated timestamps and lifecycle
  status.
- `Membership`: household ID, Cognito subject, household-specific role and
  status. A user-to-household lookup supports the signed-in household chooser.
- `Invitation`: household ID, normalised invited email, role, token verifier,
  expiry, status and inviter subject.
- `Trip`, `ItineraryEntry`, `Expense`, `PackingList`, `PackingItem`, and
  `DocumentMetadata`: each has a generated ID and household/trip ownership
  scope.
- `ExportJob`: requester, household, status, expiry and private object key.
- Minimal `AuditEvent`: action category, actor subject, household reference
  where appropriate, outcome and timestamp; no token, invitation secret, file
  URL, free-text content or unnecessary personal data.

Proposed DynamoDB approach: partition household-owned entities under a
household key and sort by entity type/ID; maintain a queryable user-to-household
membership index for the household chooser. Invitation redemption should use
a direct lookup by token verifier, and use a conditional/transactional write
for one-time consumption plus membership creation. Expiry attributes may help
cleanup, but application code must enforce expiry even if asynchronous TTL
cleanup has not run. Exact table count, keys, indexes and transaction boundaries
remain subject to access-pattern review before implementation.

Normal reads query by authenticated user or household partition and then check
membership. Do not use a client-supplied household ID as proof of membership.
Every child record lookup must also constrain ownership to the authorised
household; fetching by globally guessable record ID alone is insufficient.

## 5. Proposed API surface

All `/v1` endpoints use HTTPS. Except for public health/configuration endpoints
if later approved, they require a valid Cognito JWT. Authentication/password
flows are handled by Cognito, not custom application endpoints.

| Method and path | Purpose | Minimum authority |
|---|---|---|
| `GET /v1/me` | Current account's minimal profile | Authenticated user |
| `GET /v1/me/households` | List caller's active household memberships | Authenticated user |
| `POST /v1/households` | Create household and creator Owner membership | Authenticated, verified user |
| `GET /v1/households/{householdId}` | Read household overview | Any active member |
| `PATCH /v1/households/{householdId}` | Change household settings/name | Owner |
| `DELETE /v1/households/{householdId}` | Request household deletion | Owner |
| `GET /v1/households/{householdId}/members` | List members and roles | Any active member |
| `DELETE /v1/households/{householdId}/members/{userId}` | Remove member | Owner; last-Owner invariant |
| `PATCH /v1/households/{householdId}/members/{userId}` | Change role/promote Owner | Owner; last-Owner invariant |
| `POST /v1/households/{householdId}/ownership-transfers` | Transfer/promote ownership | Owner |
| `GET /v1/households/{householdId}/invitations` | List pending invitations | Owner |
| `POST /v1/households/{householdId}/invitations` | Create Member/Viewer invitation | Owner |
| `DELETE /v1/households/{householdId}/invitations/{invitationId}` | Revoke pending invitation | Owner |
| `POST /v1/invitations/accept` | Redeem one-time token | Authenticated verified-email user |
| `GET /v1/households/{householdId}/trips` | List trips | Any active member |
| `POST /v1/households/{householdId}/trips` | Create trip | Owner or Member |
| `GET`, `PATCH`, `DELETE /v1/households/{householdId}/trips/{tripId}` | Read/update/delete trip | Read: any member; write: Owner or Member |
| `GET`, `POST /v1/households/{householdId}/trips/{tripId}/itinerary` | List/create itinerary entries | Read: any member; write: Owner or Member |
| `PATCH`, `DELETE /v1/households/{householdId}/trips/{tripId}/itinerary/{entryId}` | Update/delete entry | Owner or Member |
| `GET`, `POST /v1/households/{householdId}/trips/{tripId}/expenses` | List/create expenses | Read: any member; write: Owner or Member |
| `PATCH`, `DELETE /v1/households/{householdId}/trips/{tripId}/expenses/{expenseId}` | Update/delete expense | Owner or Member |
| `GET`, `POST /v1/households/{householdId}/trips/{tripId}/packing-lists` | List/create packing lists | Read: any member; write: Owner or Member |
| `PATCH`, `DELETE /v1/households/{householdId}/trips/{tripId}/packing-lists/{listId}` | Update/delete list | Owner or Member |
| `POST /v1/households/{householdId}/trips/{tripId}/packing-lists/{listId}/items` | Add packing item | Owner or Member |
| `PATCH`, `DELETE /v1/households/{householdId}/trips/{tripId}/packing-lists/{listId}/items/{itemId}` | Update/remove item | Owner or Member |
| `POST /v1/households/{householdId}/documents/uploads` | Authorise upload and issue short-lived URL | Owner or Member |
| `GET /v1/households/{householdId}/documents` | List document metadata | Any active member |
| `POST /v1/households/{householdId}/documents/{documentId}/download` | Authorise download and issue short-lived URL | Any active member |
| `DELETE /v1/households/{householdId}/documents/{documentId}` | Delete document | Owner or Member |
| `POST /v1/households/{householdId}/exports` | Start household data export | Any active member, pending policy approval |
| `GET /v1/households/{householdId}/exports/{exportId}` | Check export status/retrieve authorised link | Requesting member, still active |
| `POST /v1/me/exports` | Start personal profile and membership export | Authenticated account owner |
| `GET /v1/me/exports/{exportId}` | Check status/retrieve personal export link | Requesting account owner |
| `DELETE /v1/me` | Start account deletion workflow | Authenticated account owner |

Resource methods must validate that every child ID belongs to the path's
household and, where applicable, trip/list. The server derives the actor subject
from validated claims. Request bodies must not accept authoritative
`userId`, membership role, `createdBy` or ownership fields from the browser.

## 6. API errors and validation

Use a consistent error envelope with a stable machine-readable code, safe
message and optional field errors. Never include stack traces, tokens, private
record contents or hints that disclose another household's existence.

Expected outcomes include `400` invalid input, `401` missing/invalid identity,
`403` insufficient authority, `404` unavailable or inaccessible resource,
`409` state conflict (including consumed invitation or stale update),
`410` expired invitation/export where revealing status is safe, `413` file too
large, `415` unsupported media type, `429` throttled request, and `5xx` service
failure. Exact status/code mapping is an implementation contract to approve.

## 7. Operational and deployment boundaries

- CloudFormation is the infrastructure definition format; no resources are to
  be created or deployed without explicit user approval.
- Before any approved deployment, provide expected costs and identify
  replacements or data-loss risks.
- Use least-privilege Lambda roles separated by data/storage needs where
  practical. Restrict document operations to the required private S3 prefix.
- Do not log request bodies, tokens, invitation links, emails, document names,
  free-text notes or presigned URLs.
- Define backup/restore, deletion, export cleanup, alarms and incident handling
  before production release.
- No runtime architecture or data contract is approved merely by this proposal.

## 8. Decisions requiring approval

See the unresolved decisions in [PRODUCT_REQUIREMENTS.md](./PRODUCT_REQUIREMENTS.md).
Architecture-specific approvals include Cognito sign-in UX, DynamoDB table/key
design, invitation delivery, export-job processing, document validation/scanning,
and deletion/backup lifecycle.
