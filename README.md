# FamilyTrip

FamilyTrip is a responsive planner concept for families and friends organising
holidays and day trips. It aims to keep each household's plans private while
letting its Owner, Members and Viewers collaborate with different permissions.

## What exists today

- React/TypeScript public landing, account and household-management UI.
- Cognito registration, email verification, password recovery and PKCE OAuth
  sign-in integration.
- TypeScript API code for household memberships, invitations, ownership
  transfer and private booking-document operations.
- CloudFormation templates for Cognito, API Gateway, Lambda, DynamoDB, private
  S3, CloudFront and CloudWatch.
- Unit/integration tests and Playwright journeys using mocked identity/API
  endpoints.

Trips, itineraries, budgets/expenses, packing, exports and account/household
deletion are not connected in the application. AWS infrastructure is not
deployed. Mocked browser tests are not evidence of live Cognito or AWS
authorisation.

## Architecture

```mermaid
flowchart LR
  Browser[React SPA] --> CDN[CloudFront]
  CDN --> WebBucket[Private static S3 via OAC]
  Browser -->|OAuth PKCE| Cognito[Amazon Cognito]
  Browser -->|HTTPS bearer JWT| API[API Gateway HTTP API]
  API -->|JWT authorizer| Lambda[Node.js 26 Lambda]
  Lambda --> DB[(DynamoDB)]
  Lambda -->|Authorised short-lived URL| PrivateS3[(Private documents S3)]
  Browser -.->|Temporary URL| PrivateS3
```

## Stack

React, TypeScript, Vite, Node.js 26, Amazon Cognito, API Gateway HTTP API,
Lambda, DynamoDB, S3, CloudFront, CloudFormation, Vitest and Playwright.

## Local setup and checks

Requirements: Node.js 26 and npm.

```powershell
npm ci
Set-Location api
npm ci
Set-Location ..
Copy-Item .env.example .env.local
npm run dev
```

Configure `.env.local` with approved Cognito/API settings to exercise a
configured environment. The signed-in app does not use a local mock backend.

```powershell
npm run lint
npm run typecheck
npm test
npm run test:e2e
npm run build
Set-Location api
npm run lint
npm run typecheck
npm test
npm run build
```

Latest recorded local results: frontend 10 unit tests passed; API 29 tests
passed; Playwright 8 Chromium tests passed; both builds, lint and typechecks
passed. Playwright intercepts identity/API traffic with synthetic data. These
results do not verify deployed services.

## Deployment and security

No AWS resources have been created or deployed, and no CI/CD workflow exists.
Deployment requires an approved cost review, packaged artifacts and reviewed
CloudFormation change set. See [Deployment](./docs/DEPLOYMENT.md) and
[Costs](./docs/COSTS.md).

The design uses JWT validation, server-side membership/role checks,
conditional membership writes, private S3 and short-lived document URLs.
These are code/template controls, not evidence of live AWS configuration.
MFA defaults to off, production CORS needs narrowing, alarms have no
notification actions, and recovery is untested. See the
[Security Model](./docs/SECURITY_MODEL.md) and
[Well-Architected review](./docs/WELL_ARCHITECTED_REVIEW.md).

## Evidence and follow-up

See [Test Plan](./docs/TEST_PLAN.md), [Runbook](./docs/RUNBOOK.md),
[Portfolio Evidence](./docs/PORTFOLIO_EVIDENCE.md) and the
[API contract](./docs/API.md). No screenshots are included yet; the portfolio
evidence document lists suggested synthetic-data captures.

Priorities before production: finish and test planning features, tighten
production security configuration, establish reviewed CI/CD and alerting,
exercise DynamoDB/S3 recovery, and estimate costs for an approved region and
workload.
