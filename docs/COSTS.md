# FamilyTrip cost review

**Status:** The following is a preliminary rate-based estimate for
`us-east-1`, not an AWS Pricing Calculator quote or guaranteed bill. It uses
the workload and $5/month ceiling supplied for this review. Cost approval is
still required before a future application change set is executed. No
application resources are currently deployed.

## Cost shape in the current templates

| Component | Configured approach | Main cost drivers and cost risks |
|---|---|---|
| Cognito | User Pool, public OAuth client, managed domain | Monthly active users, authentication/email delivery and any future advanced security features. |
| API Gateway HTTP API | One protected API; default 50 requests/sec, burst 100 | API requests and data transfer; cost rises with retries, polling and abuse. |
| Lambda | One Node.js 26 function, 512 MiB, 15-second timeout | Request count, billed duration, memory, retries and downstream latency. No provisioned concurrency is configured. |
| DynamoDB | One on-demand table, two `KEYS_ONLY` GSIs, PITR, AWS-managed KMS encryption, TTL | Reads/writes and transaction/GSI write amplification, table/index storage, PITR backup storage and item growth. |
| S3 | Private versioned frontend and documents buckets; SSE-S3 | Current and noncurrent object-version storage, requests, retrieval and internet transfer. No lifecycle expiration is configured. |
| CloudFront | Static distribution, `PriceClass_100`, compression | Requests, cache misses and internet data transfer; confirm applicable current pricing and free-tier/flat-rate options for the account. |
| CloudWatch | Two log groups, 90-day default retention, five alarms | Log ingestion and retained bytes, alarm metrics, dashboards/queries if added. Alarm actions/notification services would add their own charges. |
| Secrets Manager | One generated invitation HMAC secret | Secret-month charge and API calls. |
| SES | Invitation delivery from an externally verified sender | Emails sent, any attachments/features and account-specific pricing/quotas. Sender verification is a prerequisite. |
| Build/staging artifacts | Existing external S3 staging bucket required | Template and Lambda artifact storage, requests and retention; not provisioned by this stack. |

No EC2, NAT Gateway, provisioned DynamoDB capacity, WAF, customer-managed KMS
key, or always-on application worker is in the current templates. Avoid
assuming that these exclusions guarantee low cost; retained resources and
high-volume traffic/documents still incur charges.

## Preliminary monthly scenarios

| Case | Workload assumptions | Estimated monthly total |
|---|---|---:|
| Low | 1 MAU; 20 API requests; 1 GB of documents stored and 1 GB downloaded; 0.1 GB DynamoDB table; 10 emails | **about $1.10** |
| Expected | 5 MAUs; 100 API requests; 5 GB of documents stored and 5 GB downloaded; 0.1 GB DynamoDB table; 100 emails | **about $1.55** |
| High sensitivity | 25 MAUs; 1,000 API requests; 25 GB of documents stored and 25 GB downloaded; 1 GB DynamoDB table; 1,000 emails; Lambda assumed to run the full 15-second timeout | **about $4.55** |

These are conservative screening estimates, rounded to the nearest $0.05. They
assume one Secrets Manager secret at $0.40/month; price all five standard
CloudWatch alarms at $0.10 each even where free usage may apply; budget
DynamoDB Standard storage and PITR at 1 GB in the high case; and charge S3
Standard storage at approximately $0.023/GB-month and direct S3 internet
egress at approximately $0.09/GB without subtracting any data-transfer free
allowance. The high-case S3 line includes about $0.58 for 25.1 GB of storage
(including a small frontend allowance) plus $2.25 for 25 GB of direct document
downloads. API Gateway and Lambda request/compute costs are included at
published US East rates; the high Lambda duration uses the configured 512 MiB
and 15-second maximum. SES assumes the current Essentials rate of $0.16 per
1,000 emails. Request, log-ingestion and DynamoDB-operation costs use small
allowances of $0.04 low, $0.02 expected and $0.09 high.

The estimate assumes Cognito Lite/Essentials (5/25 MAUs are below its 10,000
MAU free tier) and CloudFront usage below the published Always Free allowance
of 1 TB data transfer and 10 million requests per month. It does not count
account credits, the existing shared artifact bucket, taxes, support plans,
unmodelled workload, or accumulated S3 noncurrent versions. The `$4.55` high
case leaves only about `$0.45` under the requested ceiling; more than 25 GB of
direct document egress, more than 1 GB of DynamoDB data/PITR, extra retained
versions, or other account charges can exceed `$5`.

The 5 GB user input is interpreted as both 5 GB stored and 5 GB downloaded per
month. If it meant 5 GB total across both, the expected estimate is lower;
confirm the interpretation before cost approval.

Rates and included-usage terms were checked against AWS public pricing pages
on 9 December 2026:
[API Gateway](https://aws.amazon.com/api-gateway/pricing/),
[Lambda](https://aws.amazon.com/lambda/pricing/),
[DynamoDB](https://aws.amazon.com/dynamodb/pricing/),
[S3](https://aws.amazon.com/s3/pricing/),
[CloudFront](https://aws.amazon.com/cloudfront/pricing/pay-as-you-go/),
[CloudWatch](https://aws.amazon.com/cloudwatch/pricing/),
[Secrets Manager](https://aws.amazon.com/secrets-manager/pricing/),
[Cognito](https://aws.amazon.com/cognito/pricing/) and
[SES](https://aws.amazon.com/ses/pricing/). Recheck current prices and the
account's tier/credits before deployment; actual bills vary with region, tier,
feature use and accumulated data.

## Inputs for a calculator cross-check

Use these additional values to refine the screening estimate in the AWS
Pricing Calculator before deployment:

1. Target AWS region, environment count and expected uptime.
2. Monthly active and newly registered users; sign-in, recovery and email
   verification volume.
3. API calls by route, average request/response sizes, peak rate, retry rate,
   expected Lambda duration and memory.
4. DynamoDB item sizes and per-action read/write counts, transaction frequency,
   GSI write amplification, monthly data growth and PITR backup size.
5. Average and peak document count, file size, upload/download frequency,
   retention, replayed versions and any separately approved backup policy.
6. Frontend asset size, CloudFront requests/cache-hit ratio and monthly
   internet data transfer.
7. Log ingestion per month, retention duration, alarm count and any notification
   destination.
8. Invitation emails per month, SES account state, secret count and expected
   secret access calls.
9. Artifact storage and retention in the external staging bucket.

Report low/expected/high cases and identify the assumptions that dominate each
case. The preliminary estimate above assumes the current Cognito and CloudFront
free-usage terms stated there; verify eligibility and current regional prices
for this account.

## Cost controls before release

- Set an approved AWS Budget and notification threshold using account-level
  controls; no project budget is defined in these templates.
- Apply and verify `Project` and `Environment` cost-allocation tags for
  billable resources. Validate which service resources support tags.
- Alert on usage and billing anomalies; CloudWatch operational alarms in
  `infrastructure/api.yaml` have no notification actions and are not cost
  alarms.
- Review DynamoDB on-demand usage, PITR storage, S3 noncurrent versions,
  CloudWatch log growth and CloudFront transfer after a synthetic load test.
- Retention/lifecycle rules can reduce storage charges but can also destroy
  data. Approve retention and legal-hold policy before configuring automated
  expiry.
- Include retained resources and artifact buckets in teardown cost review.
  Deleting a CloudFormation stack does not delete resources marked `Retain`.

## Deployment gate

Review the rate-based estimate, region, assumptions, retention policy and
exact change set before deployment approval. This estimate itself does not
approve a CloudFormation operation. See
[DEPLOYMENT.md](./DEPLOYMENT.md) and
[infrastructure/README.md](../infrastructure/README.md).
