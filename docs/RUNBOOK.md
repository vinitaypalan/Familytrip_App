# FamilyTrip operational runbook

**Status:** Pre-deployment draft, reviewed 8 December 2026. No FamilyTrip AWS
environment has been deployed; none of the AWS operations below have been
rehearsed.

## 1. Scope and operating boundary

This runbook covers the currently templated Cognito, HTTP API/Lambda,
DynamoDB, private S3, CloudFront and CloudWatch resources. It is not approval to
create, update, inspect or delete AWS resources. Obtain separate approval for
any AWS operation and review its change set, cost and data-retention impact.

Trip, itinerary, expense/budget, packing, export, account-deletion and
household-deletion handlers are not implemented. There is no
`.github/workflows` directory, GitHub Actions workflow or configured
deployment pipeline in the repository. Do not treat template configuration as
evidence of deployed controls.

## 2. Current observed controls

| Area | Template/configuration evidence | Operational caveat |
|---|---|---|
| API access logs | JSON fields are limited to request ID, route key, status and response length. | No deployed log stream was available to inspect. |
| Lambda error logs | Application emits request ID, route category and error name only for unexpected errors. A unit test checks that an exception message containing a synthetic token and email is omitted. | No deployed log stream was available to inspect. |
| Log retention | API and Lambda log groups default to 90 days; allowed values are 30, 60, 90, 120, 180 or 365 days. | Confirm the selected retention and regional policy before deployment. |
| Alarms | Five alarms cover API 5xx, Lambda errors/throttles and DynamoDB read/write throttles. | No alarm actions or notification destination are configured. They will not page an operator. |
| API throttling | HTTP API stage defaults to 50 requests/second and burst 100. | Tune to expected traffic and abuse response; no live throttling test was run. |
| DynamoDB recovery | Point-in-time recovery is enabled; table deletion protection defaults on. Table uses `Retain` for deletion and replacement. | Restore has not been rehearsed. A root parameter can disable deletion protection and must remain enabled except for approved teardown. |
| S3 privacy | Both buckets block public access, enforce TLS, use SSE-S3 and versioning, and are retained on stack deletion/replacement. Frontend reads use CloudFront OAC. | Document deletion intentionally removes every version for that document. S3 versioning is not an independent backup. |
| HTTPS | CloudFront redirects viewers to HTTPS; API Gateway HTTP API and S3 signed URLs use HTTPS endpoints; S3 bucket policy denies insecure transport. | No deployed endpoint or certificate configuration was tested. |
| CORS | `dev` permits the generated CloudFront origin and localhost. `prod` templates allow only the exact CloudFront HTTPS origin for API and document S3. | Verify the deployed production values after an approved deployment. CORS is not an authorisation control. |
| IAM | API role is scoped to the FamilyTrip table/indexes, invitation secret, configured SES identity, document prefix and application log group. S3 listing is prefix-conditioned. | DynamoDB permissions are table-wide rather than tenant-key-conditioned; household isolation depends on Lambda authorization. Review role blast radius before deployment. |
| Template validation | `cfn-lint` 1.61.0 and basic `sam validate` passed for the root and four nested templates; AWS CLI `validate-template` also passed previously. | Local validation does not prove deployment safety or runtime behavior; no template checks run in CI. |
| Test evidence | Frontend/API tests and mocked Playwright journeys passed locally. | Mocked browser tests do not verify JWT signatures, AWS authorization, state persistence or live operational controls. |

## 3. Monitoring and incident triage

When deployed and access is approved:

1. Use the API response `x-request-id` to correlate a report with API access
   logs. Search by request ID and time range; do not copy request bodies,
   tokens, invitation links, email addresses, file names or signed URLs into
   queries or tickets.
2. Check the API access log for route key/status/response length, then inspect
   the corresponding Lambda error event only when the status indicates a
   server error. The application log is intentionally limited to request ID,
   route category and error name.
3. Check the relevant CloudWatch alarm and DynamoDB/API/Lambda metrics for
   rate, duration and throttling patterns. Alarms currently have no notification
   actions; an operator must discover alarm state manually until an approved
   notification target is configured.
4. For repeated unauthorised or cross-household attempts, preserve only
   non-sensitive request IDs, route categories, timestamps and counts. Do not
   log token values, actor email, request payloads or household content.
5. Escalate suspected credential, invitation-token or presigned-URL exposure
   through the approved identity/security incident process. Revoke the relevant
   session or invitation and wait for any already-issued URL to expire (maximum
   five minutes). Do not paste the secret into incident notes.

Before launch, assign an on-call owner, connect alarms to an approved
notification mechanism, test notification delivery, and document escalation
contacts and response targets.

## 4. Backup and recovery

### DynamoDB

- The table template enables point-in-time recovery and deletion protection by
  default. Confirm both settings on the deployed table before accepting data.
- For a suspected bad write or table loss, stop or restrict writes through an
  approved change. Identify the recovery timestamp and restore PITR to a new
  table; do not overwrite the source table.
- Validate the restored table and access patterns in an isolated environment.
  Update the API table configuration only through a reviewed change set, then
  verify authenticated access and tenant isolation before reopening writes.
- Record recovery point, duration, validation results and approved operator;
  exclude household data and personal details from the record.

### S3 documents

- The documents bucket is versioned, but application deletion removes every
  version and delete marker for the selected document key. There is no separate
  S3 backup, cross-region replication or object-retention copy configured.
- Versioning can help with accidental overwrites that have not been purged. It
  does not recover an object after the application has permanently deleted all
  versions. Do not promise document recovery until an independent backup and
  retention policy is approved and tested.

### Recovery rehearsal

No restore exercise has been performed. Before production, define RPO/RTO,
retention, legal-hold handling, backup access controls and recovery ownership.
Rehearse a DynamoDB PITR restore and any approved S3 recovery procedure using
synthetic data. Record timings and gaps without including personal data.

## 5. Deployment and teardown checks

- No CI workflow, GitHub OIDC trust or automated deployment is present in this
  repository. Do not assume commits or merges deploy anything.
- Run lint, type-check, unit tests, Playwright and CloudFormation validation
  before proposing a change set. `cfn-lint` is not installed in the current
  recorded environment; AWS CLI `validate-template` passed previously for
  `api.yaml`, `data.yaml`, `identity.yaml`, `root.yaml` and `storage.yaml`.
- Review the actual change set for replacements, retained resources, IAM
  changes, cost and data loss. Do not execute it without explicit approval.
- Preserve DynamoDB deletion protection, Cognito deletion protection and
  resource retention. CloudFormation stack deletion is not a data-purge plan.
- Before any approved teardown, stop writes, export/backup what policy permits,
  resolve household retention obligations and separately disposition retained
  buckets, table, user pool and log groups. Emptying a versioned bucket or
  disabling deletion protection requires explicit destructive approval.

See [infrastructure/README.md](../infrastructure/README.md) for stack
dependencies, deployment prerequisites, cost risks and the current teardown
outline.

## 6. Open operational actions

1. Create and review a least-privilege GitHub Actions OIDC workflow before any
   automated deployment; establish protected environments and approval gates.
2. Verify production CORS uses only the CloudFront application origin and that
   localhost origins are absent after an approved deployment.
3. Attach approved notification actions to the five alarms and test delivery.
4. Approve an independent S3 backup/retention policy and rehearse recovery, or
   explicitly accept that permanently deleted documents cannot be restored.
5. Decide malware scanning/quarantine and an operational cleanup policy for
   abandoned pending uploads.
6. Exercise deployed JWT authorisation, API throttling, DynamoDB transactions,
   S3 permissions and recovery only after a separately approved test
   environment exists.
7. Complete the region/workload estimate and deployment approval gates in
   [COSTS.md](./COSTS.md) and [DEPLOYMENT.md](./DEPLOYMENT.md) before any
   stack operation.

See [WELL_ARCHITECTED_REVIEW.md](./WELL_ARCHITECTED_REVIEW.md) for prioritized
cross-pillar gaps and [PORTFOLIO_EVIDENCE.md](./PORTFOLIO_EVIDENCE.md) for the
precise boundary of local test and screenshot evidence.
