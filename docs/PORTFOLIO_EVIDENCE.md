# FamilyTrip portfolio evidence

**Evidence snapshot:** 8 December 2026  
This is a record of source/template review and local test output. No AWS
resources were deployed, no live cloud controls were observed, and no
production-readiness or compliance conclusion is supported.

## What can be demonstrated

| Claim | Evidence | Boundary |
|---|---|---|
| Responsive React/TypeScript landing, authentication and household UI exists | `src/`, `src/App.tsx`, `src/pages/`, `src/styles.css` | Cognito and API behavior are mocked in browser tests; no live account was used. |
| OAuth PKCE and auth-service logic exists | `src/services/authService.ts`, `src/services/authService.test.ts` | Unit/browser mocks do not validate Cognito token cryptography. |
| Household, membership, invitation and document API logic exists | `api/src/householdService.ts`, `api/src/documentService.ts`, `api/src/dynamoRepository.ts`, `api/src/documentStorage.ts` | In-memory/fake storage and generated DynamoDB request tests are not live service integration. |
| Infrastructure intent is defined | `infrastructure/root.yaml`, `identity.yaml`, `data.yaml`, `storage.yaml`, `api.yaml` | Templates were not deployed; settings are not observed account configuration. |
| Synthetic role journeys work at browser level | `e2e/synthetic-accounts.spec.ts` | Five tests use route-intercepted synthetic identity/API responses. UI visibility is not an authorization control. |
| Local validation passed | Test results listed below and in `docs/TEST_PLAN.md` | Does not establish AWS service behavior, performance, cost or recovery. |

## Recorded validation

On 8 December 2026:

- Frontend `npm run lint`, `npm run typecheck`, `npm test` (4 files, 10 tests)
  and `npm run build`: passed.
- `npm run test:e2e`: 8 Chromium tests passed, including mocked Owner,
  Member and Viewer flows and 390x844 responsive checks.
- From `api/`, `npm run lint`, `npm run typecheck`, `npm test` (3 files,
  29 tests) and `npm run build`: passed.
- AWS CLI `cloudformation validate-template` passed for all five templates.
  `cfn-lint` was not installed.
- `git diff --check` passed during the documentation review.

No AWS deployment, change set, live Cognito account, CloudWatch log inspection,
alarm delivery check, S3 policy test, API load test, cost report, recovery
rehearsal or screenshot capture is evidenced.

## Suggested screenshots

Capture only from the local synthetic/mock environment, clearly labelled
"mock data - not connected to AWS":

- `familytrip-landing-desktop.png` - public landing page at desktop width.
- `familytrip-owner-members-mobile.png` - synthetic Owner household member and
  invitation screen at 390x844.
- `familytrip-member-accepted.png` - synthetic Member invitation acceptance
  success state.
- `familytrip-viewer-readonly.png` - synthetic Viewer membership page showing
  that Owner invitation controls are absent.
- `familytrip-unavailable-features.png` - explicit status for unconnected trip
  and document routes.

Before sharing, inspect every capture and redact any real names, email
addresses, IDs, invitation tokens/URLs, access tokens, browser storage,
presigned URLs, AWS account IDs, endpoint identifiers or household content.
Use synthetic values only. These images are recommendations, not existing
evidence or screenshots captured during this review.

## Claims not to make

- Do not describe the project as deployed, production-ready, certified,
  compliant, fully Well-Architected or live-tested on AWS.
- Do not claim that trips, itineraries, budgets, packing, exports or deletion
  workflows are implemented end-to-end.
- Do not present mocked route interception as live Cognito, API Gateway,
  DynamoDB, S3 or IAM authorization evidence.
- Do not claim independent S3 backup, tested restore, notification delivery,
  load-test performance or a validated monthly cost.
