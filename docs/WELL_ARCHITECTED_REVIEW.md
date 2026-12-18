# FamilyTrip AWS Well-Architected review

**Review date:** 8 December 2026  
**Scope:** Checked-in application source, CloudFormation templates, local test
evidence and repository workflow configuration.  
**Boundary:** No AWS environment was deployed or inspected. This is a
documentation-based engineering review, not an AWS Well-Architected Tool
assessment, certification, compliance opinion or claim that the workload is
fully Well-Architected.

## Executive summary

The proposed MVP uses managed, mostly serverless AWS building blocks and has
meaningful application-level household authorization, private-storage
configuration, and automated local checks. The strongest evidence is in source,
templates and simulated tests. The largest risks before production are the
absence of a deployment/operations process, unverified real AWS behavior,
incomplete MVP features and retention/recovery decisions, plus missing alarm
notification.

Severity describes the risk if the current design were deployed for real
household data; it is not evidence that an incident or misconfiguration exists
in a live account.

| Priority | Risk/severity | Improvement |
|---|---|---|
| P0 | High: no deployed integration evidence or operational owner; no CI workflow; core trip features are absent. | Keep deployment blocked. Approve an environment, complete scope, security review and cost model; add reviewed CI gates and run an isolated end-to-end AWS test. |
| P1 | High: no restore rehearsal or independent document backup; alarms do not notify. | Decide RPO/RTO and retention, exercise recovery with synthetic data, and configure/test an approved notification destination. |
| P1 | High: production MFA and origin behavior are configured in templates but remain unverified against AWS; no live integration evidence exists. | Test required TOTP enrollment/recovery and exact CloudFront-only production origins in an approved isolated environment. |
| P2 | Medium: tenant isolation is enforced by application logic while Lambda IAM grants table/index-wide data operations. | Review role blast radius; add tenant-key IAM conditions only if compatible with the table access patterns and transaction APIs, and test them. |
| P2 | Medium: no workload-level latency, capacity, abuse or cost baseline. | Set expected usage/SLOs, then load-test representative query and document flows; tune throttles and Lambda sizing using measurements. |
| P2 | Medium: no lifecycle policy for S3 object versions or retained logs/resources. | Approve retention and deletion rules before enabling cleanup; measure version and log growth. |

## 1. Operational Excellence

**Implemented evidence**

- `infrastructure/root.yaml` composes identity, data, storage and API nested
  stacks with environment parameters, outputs and project/environment tags.
- `infrastructure/api.yaml` defines API and Lambda log groups, configurable
  30–365-day retention (90-day default), allowlisted access-log fields and five
  CloudWatch alarms.
- `api/src/http.ts` emits structured error details limited to request ID,
  operation category and error name. `api/test/http.integration.test.ts`
  verifies that exception content containing synthetic token/email strings is
  omitted.
- Root package scripts cover lint, typecheck, unit tests, Playwright and build;
  API package scripts cover lint, typecheck, unit tests and build.
- `docs/RUNBOOK.md` records incident triage, recovery and teardown steps.

**Gaps and severity**

- **High:** No `.github/workflows` directory or GitHub Actions/OIDC workflow
  exists. Checks, artifact packaging, approvals and deployment provenance are
  not automated.
- **High:** No deployed account, operator/on-call assignment, notification
  path, live logs or rehearsed incident procedure exists. The five template
  alarms have no alarm actions.
- **Medium:** Template validation is not part of CI. Local `cfn-lint` and SAM
  validation now pass, but AWS template validation does not test the
  application or deployment change set.
- **Medium:** Access logs omit useful operational timing/latency details and
  API detailed metrics are disabled. Avoid adding sensitive dimensions.

**Prioritised improvements**

1. **P0:** Establish an approved environment, owner/on-call path, release
   approval and least-privilege GitHub OIDC design before deployment.
2. **P1:** Add CI for frontend/API quality gates, tests, template lint/validation
   and artifact integrity; protect production deployment behind environment
   approval.
3. **P1:** Wire alarms to an approved notification destination and exercise
   alert delivery and the runbook with synthetic incidents.
4. **P2:** Define operational signals and SLOs; add measured latency/traffic
   visibility without user content, tokens or personal identifiers.

## 2. Security

**Implemented evidence**

- `infrastructure/api.yaml` configures an API Gateway JWT authorizer with
  Cognito issuer and app-client audience. The only configured API route is
  protected under `/v1/{proxy+}`.
- `api/src/householdService.ts` and `api/src/documentService.ts` perform
  household membership/role checks. `api/src/dynamoRepository.ts` uses
  conditional/transactional writes for invitation acceptance, ownership
  changes and Owner-count invariants.
- API tests cover unauthenticated requests, cross-household non-disclosure,
  browser-supplied identity/role rejection, Viewer restrictions, invitation
  expiry/replay/replacement, last-Owner races and document authorization.
- `infrastructure/storage.yaml` enables all four S3 Block Public Access
  settings, bucket-owner-enforced ownership, SSE-S3, versioning and TLS deny
  policies. Frontend reads use CloudFront OAC; documents are not a CloudFront
  origin.
- `api/src/documentStorage.ts` uses scoped upload/download signing and
  version-aware object handling. The API policy is scoped to
  `documents/*`; bucket listing permissions are prefix-conditioned.
- Cognito uses a public client without a secret, OAuth authorization code,
  token revocation and enabled MFA capability. `src/services/authService.ts`
  uses PKCE and state validation.
- `infrastructure/storage.yaml` configures CSP, frame denial, content-type
  protection, HTTPS/HSTS and referrer policy for CloudFront responses.

**Gaps and severity**

- **High:** No live API Gateway/Cognito, S3 bucket-policy, IAM or CORS tests
  were run. Unit fakes do not establish production authorization behavior.
- **High:** The `prod` template requires software-token TOTP MFA, while `dev`
  leaves it off. Enrollment/recovery behavior has not been tested against a
  deployed user pool. SPA refresh tokens and transient OAuth values are stored
  in `sessionStorage`, so an XSS review remains necessary.
- **High:** Templates now restrict production API and document S3 CORS to the
  generated CloudFront HTTPS origin; development retains localhost. These
  settings have not been verified in a deployed stack.
- **Medium:** Lambda DynamoDB permissions cover the table and indexes rather
  than household-specific keys. The application membership boundary is
  security-critical and the role compromise blast radius is broad.
- **Medium:** Upload checks validate declared type/size and stored metadata,
  not file bytes or malware; allowed extensions cannot reliably prevent an
  identity document being renamed to an allowed type. Document contents are
  still prohibited by product policy.
- **Medium:** No WAF, invitation-specific rate controls, production CSP
  observation, secret-rotation procedure or independent security test is
  evidenced. Do not add a service without an approved threat/cost rationale.

**Prioritised improvements**

1. **P0:** Verify production TOTP enrollment/recovery and CloudFront-only CORS
   in an approved AWS test environment; review token storage/XSS posture and
   the documented no-identity-document policy before real user data.
2. **P1:** In an approved test account, exercise invalid JWT issuer/audience/
   signature/expiry, current-membership revocation, cross-household IDs,
   direct S3 access and every role boundary.
3. **P1:** Review IAM policy with a threat model; reduce DynamoDB permissions
   if feasible without breaking transactional access. Add negative tests for
   the final policy.
4. **P2:** Decide whether upload quarantine/scanning and rate-limiting controls
   are proportionate to launch risk; implement only after an explicit decision.

## 3. Reliability

**Implemented evidence**

- DynamoDB is on-demand, encrypted with the AWS-managed DynamoDB KMS key,
  configured for point-in-time recovery, TTL cleanup and deletion protection
  by default (`infrastructure/data.yaml`).
- DynamoDB and Cognito use retain policies; both S3 buckets and log groups use
  `DeletionPolicy: Retain` and `UpdateReplacePolicy: Retain`.
- Invitation and Owner-count state transitions use DynamoDB transactions and
  conditional expressions. Document deletion is retryable and version-aware.
- The API has 15-second Lambda timeout, 10-second API integration timeout and
  alarms for API 5xx, Lambda errors/throttles and DynamoDB throttles.

**Gaps and severity**

- **High:** No PITR restore or application recovery has been rehearsed; no
  approved RPO/RTO exists. S3 versioning is not an independent backup and
  application deletion purges all versions of that document.
- **High:** No production deployment, end-to-end service test or rollback
  exercise exists. DynamoDB transaction tests inspect generated requests or
  use in-memory state; they do not prove AWS transaction outcomes.
- **Medium:** No S3 lifecycle/retention policy exists for old versions, and no
  scheduled orphan cleanup exists. Retained buckets, tables and logs need
  explicit post-stack disposition.
- **Medium:** Alarm actions are absent, so failures can remain unnoticed.
  Single-region operation and the recovery impact of region/service failure
  have not been assessed.

**Prioritised improvements**

1. **P0:** Define data retention, deletion, RPO/RTO and recovery owners before
   accepting household data.
2. **P1:** Exercise DynamoDB PITR restore and the chosen S3 recovery strategy
   using synthetic data; document timings and validate authorization after
   restore.
3. **P1:** Attach and test alarm notifications, and perform a deployment
   rollback exercise in an approved non-production environment.
4. **P2:** Choose and verify lifecycle/orphan policies only after the retention
   decision. Confirm retained-resource teardown manually.

## 4. Performance Efficiency

**Implemented evidence**

- DynamoDB uses a single-table design with two `KEYS_ONLY` GSIs and on-demand
  billing. The repository uses `GetItem`, `Query` and transactions; no normal
  application `Scan` path was found in the repository implementation.
- API Lambda runs outside a VPC, with Node.js 26, 512 MiB memory and a
  15-second timeout; this avoids unnecessary network/VPC infrastructure.
- CloudFront compresses static assets, uses a managed caching policy and
  supports HTTP/2 and HTTP/3. Static content is stored separately from
  household data.
- HTTP API has configurable default throttling (50 requests/second and burst
  100); detailed stage metrics are disabled.

**Gaps and severity**

- **Medium:** No load, concurrency, latency or cold-start benchmarks exist.
  Query cost/cardinality and GSI write amplification have not been measured.
- **Medium:** One Lambda dispatcher handles all implemented routes. Its memory,
  timeout, package size and downstream-call duration are not performance
  tuned from measurements.
- **Medium:** No performance evidence exists for document upload/download
  behavior or the planned trip/itinerary flows; those features are not
  connected.
- **Low:** CloudFront SPA cache invalidation/versioning and asset deployment
  procedures are not documented as an exercised process.

**Prioritised improvements**

1. **P1:** Establish expected traffic and latency objectives, then load-test
   representative household queries, transactional writes and document
   operations in an isolated environment.
2. **P2:** Tune Lambda memory/timeouts, API throttles and GSI projections based
   on measured results and actual access patterns.
3. **P2:** Document static asset cache headers/versioning and rollback behavior
   before the first release.

## 5. Cost Optimization

**Implemented evidence**

- DynamoDB uses `PAY_PER_REQUEST`; Lambda and HTTP API are request-driven.
- No EC2, NAT Gateway, provisioned DynamoDB capacity, WAF, custom KMS key or
  always-on worker is defined.
- CloudFront uses `PriceClass_100`; S3 uses SSE-S3. Lambda has a fixed
  template setting of 512 MiB and 15 seconds.
- `docs/COSTS.md` identifies charge dimensions and requires a region/workload
  estimate before deployment.

**Gaps and severity**

- **High:** No region, traffic, user, document-volume or retention assumptions
  were approved; there is no defensible monthly estimate, budget or cost
  alarm.
- **Medium:** A Secrets Manager secret and five CloudWatch alarms are created;
  logs retain for 90 days by default. PITR, CloudFront, Cognito, SES and
  versioned S3 can incur recurring/usage charges.
- **Medium:** No lifecycle rule limits noncurrent S3 versions, and retained
  storage/artifacts can continue to accrue charges after stack removal.
- **Low:** The use of serverless services reduces idle-capacity exposure but
  does not guarantee low cost at arbitrary traffic or file volume.

**Prioritised improvements**

1. **P0:** Complete a regional AWS Pricing Calculator estimate for dev and
   production using reviewed usage/retention assumptions; review it before any
   change set.
2. **P1:** Set budgets and alerts through an approved account-level process;
   allocate tags and check them against actual billing after deployment.
3. **P1:** Approve log and object-version retention before adding lifecycle
   expiry; model PITR, data transfer and old-version storage.
4. **P2:** Revisit Lambda size, CloudFront cache behavior and service choices
   only when workload data shows a cost or performance opportunity.

## 6. Sustainability

**Implemented evidence**

- The design uses managed/serverless services and has no EC2, NAT Gateway or
  other always-on application compute.
- DynamoDB on-demand avoids pre-provisioned capacity for an unknown/variable
  workload. CloudFront compresses static content and serves from an edge
  network.
- The stack is deliberately small: one API Lambda, one DynamoDB table, two S3
  buckets and a static distribution.

**Gaps and severity**

- **Low to medium:** There are no workload measurements, utilization review,
  lifecycle settings, regional sustainability assessment or AWS Customer
  Carbon Footprint Tool results. No quantified environmental claim is
  supported.
- **Medium:** Unbounded S3 versions and retained data can grow over time,
  increasing storage use as well as cost.

**Prioritised improvements**

1. **P2:** Choose a region based on user latency, data residency and AWS
   sustainability guidance once deployment geography is approved.
2. **P2:** Review S3 noncurrent versions and CloudWatch retention against the
   approved data policy; use lifecycle only when safe.
3. **P3:** Review utilization and available carbon reporting after real
   workloads exist; avoid claims that are not measurable.

## Evidence and limitations

Recorded local evidence on 8 December 2026: frontend lint/typecheck/build and
10 tests passed; API lint/typecheck/build and 29 tests passed; Playwright
passed 8 Chromium tests using mocked endpoints. `cfn-lint` 1.61.0 and basic
`sam validate` passed for the root and all four nested templates. Earlier AWS
CLI `cloudformation validate-template` calls also passed. No AWS resource was
created or deployed. These results do not prove live JWT, IAM, S3, MFA, CORS,
alert, throttle, transaction, recovery, performance, cost or sustainability
behavior.

See [TEST_PLAN.md](./TEST_PLAN.md), [SECURITY_MODEL.md](./SECURITY_MODEL.md),
[COSTS.md](./COSTS.md), [DEPLOYMENT.md](./DEPLOYMENT.md) and
[RUNBOOK.md](./RUNBOOK.md) for supporting evidence and next steps.
