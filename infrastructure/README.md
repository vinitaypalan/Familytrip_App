# FamilyTrip infrastructure templates

These CloudFormation templates define the approved MVP hosting, identity,
data, and protected API foundation. They are **not deployed**. No AWS resources
are created by validating or packaging the templates.

## Stack layout and dependencies

`root.yaml` composes four nested stacks:

1. `identity.yaml` creates a Cognito User Pool and public web App Client.
2. `data.yaml` creates the on-demand single DynamoDB table and both sparse GSIs.
3. `storage.yaml` creates private, versioned S3 buckets and a CloudFront
   distribution with Origin Access Control for the static frontend.
4. `api.yaml` creates the HTTP API, Cognito JWT authorizer, API Lambda and
   scoped execution role, API access logs and alarms.

The API nested stack consumes the User Pool/App Client, table, and CloudFront
origin outputs. The dispatcher currently implements Cognito-backed profile,
household, membership, invitation and private document operations. Trip,
planning, export and lifecycle handlers are not implemented. The Lambda role
has object-scoped S3 permissions for presigned upload/download, object
verification and version deletion under `documents/*`; it has no bucket-wide
read/write access. No export worker exists.

The data table has string `PK`/`SK` keys and `GSI1`/`GSI2` string key pairs.
Their names and `KEYS_ONLY` projections match
[`../docs/DATA_MODEL.md`](../docs/DATA_MODEL.md). IAM permits the API's
Get/Put/Update/Delete/Query and transactional writes against the table and
queries against its indexes. The
application must still perform all membership, role and lifecycle checks
specified in the API/data contracts.

## Prerequisites to a future deployment

- An existing S3 staging bucket in the target region for the packaged nested
  templates and separately built backend Lambda ZIP. The staging bucket is
  deliberately not created here.
- A backend ZIP uploaded to that bucket. Supply its object key as
  `ApiCodeS3Key`. The ZIP must contain `dist/index.js` at its root path and
  the root `package.json` (for ESM mode) plus production dependencies;
  CloudFormation configures `dist/index.handler`. The API package build
  outputs `api/dist/index.js`.
- A deliberate `EnvironmentName` (`dev` or `prod`), region, account, API
  throttle limits, and log-retention choice. Development retains localhost
  callback/logout/CORS entries and has MFA off. Production removes localhost
  entries and requires Cognito software-token TOTP MFA; the hosted OAuth flow
  supports Cognito's MFA challenge/enrolment.
- The invitation code uses SES. Supply a verified `SesFromAddress` and
  `SesSenderIdentityArn`; the SES identity itself is external to this stack.
  Cognito uses its default email delivery. This configuration uses the
  CloudFront-generated HTTPS URL and default certificate; no custom domain or
  Route 53 resources are configured. Decide document validation/scanning and
  export worker before production.
- Review the AWS cost estimate for the selected region and expected traffic.

For the local Lambda ZIP path, packaging command and verification results, see
the [deployment guide](../docs/DEPLOYMENT.md#local-lambda-package). The ZIP
uses the existing API build output and has not been uploaded.

The root template points nested stacks to
`s3://<artifact-bucket>/familytrip/<environment>/templates/`. This avoids
local `TemplateURL` values and allows normal linting. For a future, explicitly
approved deployment, upload the nested templates to these exact keys and
review the root template and stack parameters before submitting any stack
operation. Example staging commands (not run):

```powershell
aws s3 cp infrastructure/identity.yaml s3://<artifact-bucket>/familytrip/<environment>/templates/identity.yaml
aws s3 cp infrastructure/data.yaml s3://<artifact-bucket>/familytrip/<environment>/templates/data.yaml
aws s3 cp infrastructure/storage.yaml s3://<artifact-bucket>/familytrip/<environment>/templates/storage.yaml
aws s3 cp infrastructure/api.yaml s3://<artifact-bucket>/familytrip/<environment>/templates/api.yaml
```

The root stack's `ArtifactBucketName` must name this existing bucket; the API
ZIP is supplied separately through `ApiCodeS3Key`. Staging uploads the
templates but does not deploy the stack. A future
`create-change-set`/`execute-change-set` or `deploy` requires separate explicit
approval. For the current templates, acknowledge IAM resource creation with
`CAPABILITY_IAM`; `CAPABILITY_AUTO_EXPAND` is not required for the reviewed
change-set flow. Use `--include-nested-stacks` to create nested change sets for
review. Re-check these capabilities if the templates change. Do not execute it
as part of this phase.

## Data safety, retention and teardown

- The DynamoDB table uses on-demand billing, point-in-time recovery,
  deletion protection, `DeletionPolicy: Retain` and
  `UpdateReplacePolicy: Retain`. These are intentional safeguards against
  accidental stack deletion or replacement.
- Cognito user-pool deletion protection is active; the pool is retained when
  its stack is deleted. This avoids silently deleting identities.
- Both S3 buckets block all public access, enforce TLS, use S3-managed
  encryption and versioning, and are retained on stack deletion/replacement.
  The CloudFront static bucket is readable only by its distribution's OAC.
  Document and export objects occupy separate private prefixes. Opaque keys
  appear only in the authorised uploader's short-lived signed POST fields and
  are not exposed through document metadata.
- CloudWatch log groups retain events for 90 days by default, then expire them
  according to the proposed security-model retention. Retained log groups are
  not deleted with the stack.
- No automatic object-expiration rule is configured. This avoids silently
  purging documents or backups before the unresolved legal, household deletion
  and backup-retention policies are approved. Individual document deletion
  removes versions for that document's opaque key; other retained S3 object
  versions and old frontend versions can continue to incur storage charges.
- The proposed application deletion workflow immediately revokes household
  API access and new URL issuance, then purges household data after its
  approved grace period. A previously issued document URL may work for up to
  five minutes. These templates do not implement that workflow or purge
  records/objects.

The pre-deployment [operational runbook](../docs/RUNBOOK.md) records recovery
and teardown gaps; it has not been rehearsed. Safe teardown still requires
explicit approval:

1. Stop writes and exports, confirm household deletion/export obligations, and
   take/verify the required DynamoDB export or backup.
2. Confirm the applicable grace period, legal holds, backup expiry and
   account/household retention policy. Do not use CloudFormation deletion as a
   data-purge mechanism.
3. Delete/expire permitted document and export objects, including noncurrent
   versions and delete markers, only after the retention decision. Emptying a
   versioned bucket is a separate destructive operation.
4. If permanent table destruction is explicitly approved, update the stack to
   disable DynamoDB deletion protection, verify a recoverable backup, then
   deliberately remove the retained table through an approved data-destruction
   procedure. Do not remove its `Retain` policy casually.
5. Disable/delete the CloudFront distribution and remove its OAC/bucket policy
   only after confirming the website is no longer required. Retained buckets,
   Cognito pool, DynamoDB table and log groups need their own approved
   post-stack disposition.
6. Reconcile retained resources and backups against the approved deletion and
   audit schedule; document completion without logging personal data or object
   names.

## Costs and operational notes

Expected charges vary by region, traffic, file volume, retention and AWS
pricing. Potential recurring or usage-based costs include:

- Cognito monthly active users beyond the applicable free allowance and email
  delivery.
- Amazon SES invitation email volume and the monthly Secrets Manager secret
  charge (plus secret API calls if not covered by the applicable allowance).
- API Gateway HTTP API requests, Lambda invocation/duration, and data transfer.
- DynamoDB on-demand reads/writes, GSI capacity consumed by those operations,
  and point-in-time recovery storage.
- S3 object/version storage and requests for both retained buckets, including
  version-list/delete operations for documents, plus the
  separate template/API artifact staging bucket.
- CloudFront requests and internet data transfer; custom domains would also
  require a certificate in the required region if added later.
- CloudWatch log ingestion/storage and five metric alarms. Alarms have no
  notification action configured; connect an approved notification target
  before production.

No NAT Gateway, EC2, public S3 website endpoint, customer-managed KMS key,
provisioned DynamoDB capacity, WAF or always-on compute is included. This is
not a cost estimate; produce one for the selected region and expected usage
before deployment approval.

## Validation

Run `cfn-lint` for static checks without ignored rules, and `sam validate` for
each template. `cfn-lint` 1.61.0 passed the current templates, including the
AWS-supported `nodejs26.x` runtime. `aws cloudformation validate-template
--template-body file://...` is also read-only and requires AWS credentials and
a reachable CloudFormation endpoint. No deployment command belongs in this
validation step.

CloudFormation validates structure and resource schemas, not the security or
correctness of future application code, least-privilege behavior under all
operations, cost suitability, or safe household deletion.
