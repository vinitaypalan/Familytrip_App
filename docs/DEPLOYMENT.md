# FamilyTrip deployment guide

**Status:** The `dev` deployment attempt was rolled back and its FamilyTrip
AWS resources were cleaned up at the user's request. No active FamilyTrip
application/bootstrap stack, role, boundary, retained app bucket/table, or
staged `familytrip/dev/` artifact versions remain. CloudFormation may retain
deleted nested-stack history as `DELETE_COMPLETE`. The pre-existing shared
artifact bucket and verified SES sender were preserved. The failed create was
caused by missing `s3:PutEncryptionConfiguration`; the source bootstrap
template now includes the bucket-scoped encryption actions. No live application
deployment or GitHub Actions/OIDC workflow exists. A future deployment
requires fresh bootstrap, artifact upload, cost review and explicit approvals.

## What the templates define

`infrastructure/root.yaml` composes:

1. Cognito User Pool, public OAuth client and managed domain.
2. One DynamoDB table, two sparse GSIs, PITR, TTL and default-on deletion
   protection.
3. Private versioned frontend and document S3 buckets, CloudFront distribution
   and OAC.
4. HTTP API, Cognito JWT authorizer, one Node.js 26 Lambda, IAM role, log
   groups and five CloudWatch alarms.

The API Lambda is configured for `dist/index.handler`, 512 MiB and 15 seconds.
The stack requires an existing S3 staging bucket, a separately built Lambda
ZIP, a verified SES sender address and SES identity ARN. The template creates
the invitation HMAC secret but not the SES identity or staging bucket.

## Before any AWS operation

1. Confirm this phase's scope and secure explicit approval for deployment.
   Never interpret this document as approval to create/update/delete AWS
   resources.
2. Select `EnvironmentName=dev` or `EnvironmentName=prod` and a region; review
   the parameter values and public endpoints. `dev` permits localhost during
   development and leaves MFA off. `prod` excludes localhost from Cognito
   callback/logout URLs and API/S3 CORS, and requires software-token TOTP MFA.
   Cognito uses the CloudFront-generated HTTPS hostname directly; no custom
   domain or Route 53 record is configured. Approve token/browser security,
   document scanning policy, retention, backup/RPO/RTO and data residency.
3. Complete [COSTS.md](./COSTS.md) for low/expected/high workload cases.
4. Review the `Retain` policies and risky replacements in the templates.
   DynamoDB and S3 replacements can leave retained resources; stack deletion
   is not data deletion. Confirm data backup and rollback plans.
5. Review IAM actions/resources, JWT issuer/audience, allowed origins,
   deletion protection and CloudFront security headers.
6. Build/package from reviewed source and use a controlled artifact bucket.
   Validate package contents: the Lambda ZIP must contain `dist/index.js`,
   `package.json` and required production dependencies at the root.
7. Run local frontend/API lint, typecheck, unit tests, Playwright and builds.
   Run `cfn-lint` and CloudFormation template validation. Review all failures
   and warnings.
8. Stage nested templates, create a CloudFormation change set, and inspect
   the expanded changes, IAM capabilities, replacements, costs and retained
   resources. Execute only after the user separately approves that exact
   change set and cost review.

Do not stage templates, upload artifacts, or execute a change set before
separate explicit AWS approval. Template staging and ZIP upload modify S3.

## Local Lambda package

The API template configures `Handler: dist/index.handler` and a ZIP package;
its `Code.S3Bucket` and `Code.S3Key` are supplied at deployment time. The
verified local artifact is `api/familytrip-api.zip` (4,581,073 bytes). ZIP
root entries are `dist/`, `node_modules/`, `package.json` and
`package-lock.json`. `node_modules/` contains the production dependencies only.
The ZIP is not ignored by `.gitignore`; it is local build output and should not
be staged as source code.

The package was made from the existing `api/dist` output. This PowerShell
command, run from the repository root, reproduces the local packaging process;
it does not upload the ZIP or touch AWS:

```powershell
$api = Join-Path (Get-Location).Path 'api'
$stage = Join-Path $env:TEMP ('familytrip-api-package-' + [guid]::NewGuid().ToString('N'))
$zip = Join-Path $api 'familytrip-api.zip'
if (Test-Path -LiteralPath $zip) { throw "Refusing to overwrite $zip" }
New-Item -ItemType Directory -Path $stage | Out-Null
try {
  Copy-Item -LiteralPath (Join-Path $api 'dist') -Destination $stage -Recurse
  Copy-Item -LiteralPath (Join-Path $api 'package.json') -Destination $stage
  Copy-Item -LiteralPath (Join-Path $api 'package-lock.json') -Destination $stage
  Push-Location $stage
  try {
    npm ci --omit=dev --no-audit --no-fund
    if ($LASTEXITCODE -ne 0) { throw "Production dependency install failed: $LASTEXITCODE" }
  } finally {
    Pop-Location
  }
  Add-Type -AssemblyName System.IO.Compression.FileSystem
  [System.IO.Compression.ZipFile]::CreateFromDirectory($stage, $zip, [System.IO.Compression.CompressionLevel]::Optimal, $false)
} finally {
  if (Test-Path -LiteralPath $stage) { Remove-Item -LiteralPath $stage -Recurse -Force }
}
```

Verification confirmed the named `handler` export imports with the staged
production dependencies, all seven declared runtime dependencies are present,
all four declared development dependencies are absent, and the ZIP integrity
check passed. This local artifact has not been uploaded. A later approved
deployment must provide its S3 object key through `ApiCodeS3Key`.

## First AWS deployment plan (not executed)

This is a plan only. No AWS deployment command, upload, or resource change was
run for this plan. The requested first environment is `dev`, isolated from
production, in `us-east-1`. Confirm data residency, quotas and cost estimate
before using the commands below.
Use `EnvironmentName=prod` only for a separately approved production release;
that environment requires TOTP MFA and excludes localhost from callbacks and
CORS.

The templates are native CloudFormation resources; SAM CLI validation does not
package or deploy them. In particular, `sam build` cannot package this
Lambda because `api.yaml` refers to an existing S3 object through
`ApiCodeS3BucketName` and `ApiCodeS3Key`. Use a CloudFormation change set for
the root stack, not `sam deploy`.

### 1. Region and deployment prerequisites

Before any mutating AWS operation, confirm:

- The AWS account and `us-east-1` region. The current CLI session is root;
  use it only for the explicitly approved initial bootstrap and pass the
  reviewed execution role to CloudFormation for application resources.
- An existing, private, versioned, encrypted S3 artifact bucket in the same
  region as the root stack. The root template does not create this bucket.
- A newly deployed CloudFormation execution role ARN. The bootstrap stack and
  role were removed during cleanup; the source template defines the scoped
  child-stack policy and dev Lambda permissions boundary.
- A verified SES sender address and its SES identity ARN in the chosen region.
  The current identity is verified, but SES is sandboxed; recipient
  verification is required for invitation tests.
- Confirmation the deterministic Cognito domain prefix and explicitly named
  S3 buckets in the templates are available in the account/region.
- A low/expected/high AWS Pricing Calculator estimate and written cost
  approval. See [COSTS.md](./COSTS.md).
- An approved source/artifact identity and retention choice. Keep the ZIP
  checksum and S3 object version for rollback; this repository has no CI/OIDC
  release workflow.

The bootstrap execution policy was updated to include
`s3:GetEncryptionConfiguration` and `s3:PutEncryptionConfiguration` scoped to
the exact dev bucket ARNs. The user then approved full cleanup: the failed
application and bootstrap stack records, retained empty table/bucket, IAM role
and boundary, and five staged object versions were removed. The existing shared
artifact bucket and SES identity remain. No AWS resources were deleted beyond
that approved scope. Future deployment must start with a fresh bootstrap and
artifact upload.

Use the approved profile and region in the following PowerShell session. The
placeholders must be replaced before use; they are not credentials or approved
values:

```powershell
$AWS_PROFILE = '<approved-sso-profile>'
$AWS_REGION = '<approved-region>'
$EnvironmentName = 'dev'
$StackName = "familytrip-$EnvironmentName"
$ArtifactBucketName = '<existing-private-artifact-bucket>'
$CloudFormationExecutionRoleArn = '<approved-cfn-execution-role-arn>'
$SesFromAddress = '<verified-ses-sender-address>'
$SesSenderIdentityArn = '<verified-ses-identity-arn>'

$AccountId = aws sts get-caller-identity --profile $AWS_PROFILE --region $AWS_REGION --query Account --output text
aws sts get-caller-identity --profile $AWS_PROFILE --region $AWS_REGION
aws configure list --profile $AWS_PROFILE
```

Confirm the returned account is the approved account. The CloudFormation
execution role must be scoped to the resources in the nested templates and
allow `iam:PassRole` only for the FamilyTrip Lambda execution role. The
artifact uploader needs `s3:PutObject` only for the documented prefixes; the
CloudFormation execution role needs `s3:GetObject` for those exact templates
and the Lambda ZIP. If the bucket uses SSE-KMS, both roles also need the
corresponding narrowly scoped KMS permissions.

### 2. Bootstrap/artifact bucket checks

These are read-only preflight commands; they do not create or alter the
bucket. Require successful bucket ownership verification, all four public
access blocks enabled, default encryption enabled and versioning enabled:

```powershell
aws s3api head-bucket --bucket $ArtifactBucketName --expected-bucket-owner $AccountId --profile $AWS_PROFILE --region $AWS_REGION
aws s3api get-public-access-block --bucket $ArtifactBucketName --expected-bucket-owner $AccountId --profile $AWS_PROFILE --region $AWS_REGION
aws s3api get-bucket-encryption --bucket $ArtifactBucketName --expected-bucket-owner $AccountId --profile $AWS_PROFILE --region $AWS_REGION
aws s3api get-bucket-versioning --bucket $ArtifactBucketName --expected-bucket-owner $AccountId --profile $AWS_PROFILE --region $AWS_REGION
```

Expected: `head-bucket` succeeds; public-access-block settings are all `true`;
encryption is configured; versioning status is `Enabled`. Stop if any check
fails or the bucket owner/region is wrong. Keep the bucket private, do not add
public ACLs, and retain artifact versions through the rollback window.

### 3. Stage nested templates and Lambda ZIP

The root template expects these exact nested-template keys:
`familytrip/<environment>/templates/{identity,data,storage,api}.yaml`.
Upload the reviewed local files to those keys only after separate AWS upload
approval. The Lambda key below is content-addressed so a later ZIP does not
overwrite the deployment artifact:

```powershell
$ZipPath = 'api\familytrip-api.zip'
$ZipSha256 = (Get-FileHash -LiteralPath $ZipPath -Algorithm SHA256).Hash.ToLowerInvariant()
$ApiCodeS3Key = "familytrip/$EnvironmentName/lambda/$ZipSha256/familytrip-api.zip"

aws s3 cp infrastructure\identity.yaml "s3://$ArtifactBucketName/familytrip/$EnvironmentName/templates/identity.yaml" --profile $AWS_PROFILE --region $AWS_REGION --only-show-errors
aws s3 cp infrastructure\data.yaml "s3://$ArtifactBucketName/familytrip/$EnvironmentName/templates/data.yaml" --profile $AWS_PROFILE --region $AWS_REGION --only-show-errors
aws s3 cp infrastructure\storage.yaml "s3://$ArtifactBucketName/familytrip/$EnvironmentName/templates/storage.yaml" --profile $AWS_PROFILE --region $AWS_REGION --only-show-errors
aws s3 cp infrastructure\api.yaml "s3://$ArtifactBucketName/familytrip/$EnvironmentName/templates/api.yaml" --profile $AWS_PROFILE --region $AWS_REGION --only-show-errors
aws s3 cp $ZipPath "s3://$ArtifactBucketName/$ApiCodeS3Key" --profile $AWS_PROFILE --region $AWS_REGION --only-show-errors
aws s3api head-object --bucket $ArtifactBucketName --key $ApiCodeS3Key --expected-bucket-owner $AccountId --profile $AWS_PROFILE --region $AWS_REGION
```

Expected: each upload succeeds; `head-object` reports the ZIP's content
length and a version ID. Preserve the SHA-256, key and returned version ID.
No upload is performed as part of this plan.

### 4–6. Cognito, DynamoDB, Lambda/API and private documents

The root stack creates the four nested stacks; do not deploy them separately.
CloudFormation resolves dependencies: `storage.yaml` creates the two private
S3 buckets, OAC, CloudFront distribution and policies; `identity.yaml` uses
the generated CloudFront domain for Cognito URLs; `data.yaml` creates the
on-demand DynamoDB table, two GSIs and PITR; `api.yaml` creates the Lambda,
HTTP API, JWT authorizer, integrations, logs and alarms after its identity,
data and storage inputs are available. The Lambda is `nodejs26.x`, handler
`dist/index.handler`. Its document role is restricted to the private
`documents/*` prefix. The document bucket has Block Public Access, encryption,
TLS-only policy and versioning; no public document URL is created.

For the first `dev` stack, set these root parameters (the remaining values
match approved template defaults):

| Parameter | First deployment value |
|---|---|
| `EnvironmentName` | `dev` |
| `ArtifactBucketName` | Existing verified bucket |
| `ApiCodeS3Key` | Content-addressed key computed above |
| `SesFromAddress` | Verified sender address |
| `SesSenderIdentityArn` | Verified identity ARN |
| `DataDeletionProtectionEnabled` | `true` |
| `LogRetentionInDays` | `90` |
| `ApiThrottleRateLimit` | `50` |
| `ApiThrottleBurstLimit` | `100` |

The deployment principal must be allowed to create/describe/execute this
CloudFormation change set and pass the CloudFormation execution role. The
execution role needs the resource permissions required by all four child
templates, including IAM role creation, constrained Lambda `iam:PassRole`,
Cognito, DynamoDB, API Gateway, S3, CloudFront, CloudWatch Logs/alarms,
Secrets Manager and SES identity use. Do not grant the deployment user
unrestricted administrator access as a shortcut.

### 7–9. Change set, CloudFront URL and frontend/Cognito configuration

The first root-stack operation is a **CREATE** change set. The current
templates contain named IAM resources but no macros or `AWS::Serverless`
transform; `CAPABILITY_NAMED_IAM` acknowledges named IAM creation, and
`--include-nested-stacks` requests nested-stack change details.
`CAPABILITY_AUTO_EXPAND` is not needed for this change set. The existing
artifact bucket and the `ApiCodeS3Key` object must already exist before
change-set creation.

```powershell
$Parameters = @(
  "ParameterKey=EnvironmentName,ParameterValue=$EnvironmentName",
  "ParameterKey=ArtifactBucketName,ParameterValue=$ArtifactBucketName",
  "ParameterKey=ApiCodeS3Key,ParameterValue=$ApiCodeS3Key",
  "ParameterKey=SesFromAddress,ParameterValue=$SesFromAddress",
  "ParameterKey=SesSenderIdentityArn,ParameterValue=$SesSenderIdentityArn",
  "ParameterKey=DataDeletionProtectionEnabled,ParameterValue=true",
  "ParameterKey=LogRetentionInDays,ParameterValue=90",
  "ParameterKey=ApiThrottleRateLimit,ParameterValue=50",
  "ParameterKey=ApiThrottleBurstLimit,ParameterValue=100"
)
$ChangeSetName = "first-$EnvironmentName-$(Get-Date -Format 'yyyyMMddHHmmss')"
aws cloudformation create-change-set `
  --stack-name $StackName `
  --change-set-name $ChangeSetName `
  --change-set-type CREATE `
  --template-body file://infrastructure/root.yaml `
  --parameters $Parameters `
  --capabilities CAPABILITY_NAMED_IAM `
  --include-nested-stacks `
  --role-arn $CloudFormationExecutionRoleArn `
  --on-stack-failure ROLLBACK `
  --region $AWS_REGION `
  --profile $AWS_PROFILE

aws cloudformation wait change-set-create-complete --stack-name $StackName --change-set-name $ChangeSetName --region $AWS_REGION --profile $AWS_PROFILE
aws cloudformation describe-change-set --stack-name $StackName --change-set-name $ChangeSetName --query "Changes[].ResourceChange.{Action:Action,LogicalId:LogicalResourceId,Type:ResourceType,Replacement:Replacement}" --output table --region $AWS_REGION --profile $AWS_PROFILE
```

Expected: a `CREATE` change set with the root and nested additions. Review all
nested changes, IAM permissions, resource replacements, retention behavior
and the cost estimate. A change set does not create the application resources;
execution requires separate approval of this exact change set and cost review:

```powershell
aws cloudformation execute-change-set --stack-name $StackName --change-set-name $ChangeSetName --region $AWS_REGION --profile $AWS_PROFILE
aws cloudformation wait stack-create-complete --stack-name $StackName --region $AWS_REGION --profile $AWS_PROFILE
```

After `CREATE_COMPLETE`, collect the root outputs. The expected keys include
`FrontendUrl`, `FrontendBucketName`, `DocumentsBucketName`, `ApiEndpoint`,
`UserPoolId`, `UserPoolClientId`, `UserPoolDomain` and `DataTableName`:

```powershell
$RootOutputs = aws cloudformation describe-stacks --stack-name $StackName --query 'Stacks[0].Outputs' --output json --region $AWS_REGION --profile $AWS_PROFILE | ConvertFrom-Json
$Output = @{}
foreach ($Item in $RootOutputs) { $Output[$Item.OutputKey] = $Item.OutputValue }
$FrontendUrl = $Output['FrontendUrl']
$ApiEndpoint = $Output['ApiEndpoint']
Write-Output "Frontend URL: $FrontendUrl"
Write-Output "API endpoint: $ApiEndpoint"

$StorageStackId = aws cloudformation describe-stack-resource --stack-name $StackName --logical-resource-id StorageStack --query 'StackResourceDetail.PhysicalResourceId' --output text --region $AWS_REGION --profile $AWS_PROFILE
$StorageOutputs = aws cloudformation describe-stacks --stack-name $StorageStackId --query 'Stacks[0].Outputs' --output json --region $AWS_REGION --profile $AWS_PROFILE | ConvertFrom-Json
$DistributionId = ($StorageOutputs | Where-Object OutputKey -eq 'CloudFrontDistributionId').OutputValue
aws cloudfront wait distribution-deployed --id $DistributionId --profile $AWS_PROFILE
```

The root template already passes the real distribution hostname to Cognito,
API CORS and document-bucket CORS during the same stack create. Therefore
**do not issue imperative Cognito/API update commands**. Verify the settings
after the stack is complete; if they differ, stop and correct CloudFormation
through a reviewed change set.

```powershell
$UserPoolId = $Output['UserPoolId']
$UserPoolClientId = $Output['UserPoolClientId']
$DocumentsBucketName = $Output['DocumentsBucketName']
$ApiStackId = aws cloudformation describe-stack-resource --stack-name $StackName --logical-resource-id ApiStack --query 'StackResourceDetail.PhysicalResourceId' --output text --region $AWS_REGION --profile $AWS_PROFILE
$ApiOutputs = aws cloudformation describe-stacks --stack-name $ApiStackId --query 'Stacks[0].Outputs' --output json --region $AWS_REGION --profile $AWS_PROFILE | ConvertFrom-Json
$ApiId = ($ApiOutputs | Where-Object OutputKey -eq 'ApiId').OutputValue
aws cognito-idp describe-user-pool-client --user-pool-id $UserPoolId --client-id $UserPoolClientId --query 'UserPoolClient.{Callbacks:CallbackURLs,Logouts:LogoutURLs}' --output json --region $AWS_REGION --profile $AWS_PROFILE
aws apigatewayv2 get-api --api-id $ApiId --query 'CorsConfiguration.AllowOrigins' --output json --region $AWS_REGION --profile $AWS_PROFILE
aws s3api get-bucket-cors --bucket $DocumentsBucketName --expected-bucket-owner $AccountId --region $AWS_REGION --profile $AWS_PROFILE
```

Expected `dev` values include the exact CloudFront URL plus localhost
`http://localhost:5173`; `prod` values contain only the generated HTTPS
CloudFront origin. Cognito callback/logout paths are `/auth/callback` and `/`.
No custom domain or Route 53 is used.

The frontend bundle needs the root-stack outputs. Build only after collecting
them; `VITE_API_BASE_URL` is the API endpoint without `/v1` because the client
appends that path:

```powershell
$env:VITE_COGNITO_REGION = $AWS_REGION
$env:VITE_COGNITO_CLIENT_ID = $Output['UserPoolClientId']
$env:VITE_COGNITO_DOMAIN = $Output['UserPoolDomain']
$env:VITE_API_BASE_URL = $Output['ApiEndpoint']
npm run build
Remove-Item Env:VITE_COGNITO_REGION,Env:VITE_COGNITO_CLIENT_ID,Env:VITE_COGNITO_DOMAIN,Env:VITE_API_BASE_URL

aws s3 sync .\dist\ "s3://$($Output['FrontendBucketName'])/" --profile $AWS_PROFILE --region $AWS_REGION --only-show-errors
```

The upload is to the private frontend bucket only; do not use `--acl public-read`
or `--delete`. CloudFront serves the files through OAC. Expected public URL is
the CloudFormation `FrontendUrl`, using the default CloudFront certificate.

### 10. Post-deployment smoke tests and rollback

After upload and distribution deployment:

```powershell
curl.exe -fsSI $FrontendUrl
curl.exe -sS -o NUL -w "%{http_code}`n" "$ApiEndpoint/v1/me"
aws s3api get-public-access-block --bucket $Output['FrontendBucketName'] --expected-bucket-owner $AccountId --region $AWS_REGION --profile $AWS_PROFILE
aws s3api get-public-access-block --bucket $DocumentsBucketName --expected-bucket-owner $AccountId --region $AWS_REGION --profile $AWS_PROFILE
aws cloudformation describe-stack-events --stack-name $StackName --max-items 30 --region $AWS_REGION --profile $AWS_PROFILE
```

Expected: CloudFront returns `200` and security headers; unauthenticated
`GET /v1/me` returns `401`; both buckets have all public-access blocks enabled.
Then use synthetic accounts to test hosted sign-up/verification/sign-in,
callback/logout, household creation, invitation, Owner/Member/Viewer
authorization, cross-household denial and invitation replay/expiry. For
production, verify TOTP enrollment. Exercise document presigned upload/download
through the authorized API: Owner/Member succeeds, Viewer/anonymous/wrong
household is denied, and direct anonymous S3 access is denied. Check logs for
token/personal-data redaction and review alarm state. The document browser UI
is not implemented, so this is an API-level test, not a complete UI journey.

On failure, first inspect stack events and wait for CloudFormation's automatic
rollback; do not manually delete child resources or disable retention:

```powershell
aws cloudformation describe-stacks --stack-name $StackName --region $AWS_REGION --profile $AWS_PROFILE
aws cloudformation describe-stack-events --stack-name $StackName --max-items 100 --region $AWS_REGION --profile $AWS_PROFILE
```

For an update failure, preserve `UPDATE_ROLLBACK_COMPLETE` and correct the
cause before creating a new `UPDATE` change set. For a failed initial create,
do not immediately retry or delete the stack: DynamoDB, Cognito, S3, secrets
and log groups have retain protections, and fixed bucket names can block a
retry. Inventory retained resources and resolve ownership first. Any
`delete-stack`, retained-resource removal, or deletion-protection change
requires separate explicit approval. Keep the prior ZIP key/version and
frontend build so an approved rollback can restore the previous artifact;
CloudFormation changes must still go through a reviewed change set.

### Costs and potential low-usage charges

No defensible monthly total is available until region, account free-tier
eligibility, MAUs, API traffic, document volume, data growth and retention are
approved. The [AWS Pricing Calculator](https://calculator.aws/) estimate is a
deployment gate, not an optional post-launch exercise.

| Resource | Possible charge at low usage |
|---|---|
| Secrets Manager | One HMAC secret remains stored while the stack exists. AWS's published examples use **US$0.40 per secret-month** plus **US$0.05 per 10,000 API calls**; confirm the selected region's current price. |
| DynamoDB PITR | Backup storage can accrue while PITR is enabled and table data exists, even with few reads/writes. On-demand requests, table/index storage and transaction/GSI write amplification add usage charges. |
| S3 artifact/frontend/documents | Stored ZIP/templates, frontend files, documents and every retained object version consume storage; requests and transfers add charges. Buckets are private but not free. |
| CloudWatch | Log ingestion/storage accrues as events are produced and retained. The template creates five standard metric alarms; the current CloudWatch free allowance may cover some/all only if account eligibility and shared usage permit. |
| CloudFront | Distribution requests and data transfer can be billed even at modest traffic; `PriceClass_100` limits edge locations, not all charges. |
| Cognito/SES/API Gateway/Lambda | MAUs and email delivery, invitation messages, HTTP API requests, Lambda duration and data transfer are usage based. Test emails and retry/abuse traffic count. |

AWS lists no CloudFormation or IAM resource fee, but services created by the
stack have their own charges. No EC2, NAT Gateway, WAF, custom domain,
Route 53, provisioned Lambda concurrency or provisioned DynamoDB capacity is
included. The five CloudWatch alarms, 90-day logs, PITR, Secrets Manager
secret, versioned S3 buckets, artifact retention and CloudFront distribution
must all be represented in the estimate. Public pricing references:
[Secrets Manager](https://aws.amazon.com/secrets-manager/pricing/),
[CloudWatch](https://aws.amazon.com/cloudwatch/pricing/) and
[DynamoDB](https://aws.amazon.com/dynamodb/pricing/).

### Missing prerequisites / deployment gate

- No application or bootstrap stack currently exists, and no app change set
  is available. The source bootstrap template contains the corrected
  bucket-scoped S3 encryption permissions.
- The staged `familytrip/dev/` templates and ZIP were removed. A future deploy
  needs a fresh approved bootstrap, artifact upload and CREATE change set.
- The preliminary rate-based low/expected/high estimate is in
  [COSTS.md](./COSTS.md); it is not an AWS Pricing Calculator quote. Recheck
  current rates and obtain explicit cost and change-set approval before
  deployment execution.
- SES is in the sandbox; invitation tests require verified recipient
  addresses.
- No live AWS integration/recovery evidence or CI/OIDC release workflow exists.
- The deployment was stopped after cleanup. Do not restart without a new
  deployment request and separate approval for the required AWS operations.

## Local checks

From the repository root:

```powershell
npm ci
npm run lint
npm run typecheck
npm test
npm run test:e2e
npm run build
Set-Location api
npm ci
npm run lint
npm run typecheck
npm test
npm run build
```

Run `cfn-lint` against `root.yaml` and each nested template without suppressing
rules. Root nested-stack URLs point to the existing artifact bucket at
`familytrip/<environment>/templates/<template>.yaml`; stage those files there
before a future stack operation. Version 1.61.0 passed all five templates,
including the configured `nodejs26.x` runtime. Basic `sam validate` is local
validation; it does not deploy or validate live permissions.

## Required deployment decisions and checks

- **Cognito:** the existing hosted OAuth flow uses
  `https://<CloudFront-domain>/auth/callback` and
  `https://<CloudFront-domain>/` for sign-out. The `dev` configuration also
  includes the matching localhost paths; `prod` does not. Production requires
  TOTP MFA, which is supported by Cognito's hosted challenge/enrolment flow.
  Verify enrolment and recovery behavior in an isolated AWS environment.
- **CORS:** `dev` permits the CloudFront origin and localhost. `prod` permits
  only the CloudFront-generated HTTPS origin for API and presigned document
  requests. The origin is passed between nested stacks from the actual
  distribution output; no CloudFront URL is hard-coded.
- **Email:** verify SES sender identity and account sending permissions before
  invitation acceptance tests.
- **Package/artifacts:** use immutable versioned artifacts, record checksums,
  and protect the artifact bucket. Stage nested templates at
  `familytrip/<environment>/templates/<name>.yaml` before stack operations.
- **IAM:** approve the named IAM capability in the change set; limit deploy
  role trust and actions. The application role is table/index scoped, not
  tenant-key scoped.
- **Protection:** keep DynamoDB deletion protection, Cognito deletion
  protection and retain policies enabled. Resolve every replacement/delete
  action before execution.
- **Operations:** attach approved alarm actions and verify notification,
  dashboards/metrics, runbook, on-call contact, rollback procedure and
  recovery before production traffic.
- **Smoke tests:** in a separate approved test environment, verify JWT issuer,
  audience and signature; household isolation and role decisions; invitation
  expiry/replay; private S3 access and URLs; log redaction; throttling; alarm
  notification and recovery.

## Safe teardown

Stack removal will retain DynamoDB, Cognito, S3 buckets and log groups as
configured. Do not disable deletion protection or empty versioned buckets
without separate explicit destructive approval. Follow the retention,
backup, legal-hold and household-deletion policy. Reconcile retained resources
and ongoing charges after stack teardown; see [RUNBOOK.md](./RUNBOOK.md).
