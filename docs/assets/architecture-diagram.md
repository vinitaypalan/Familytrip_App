# FamilyTrip Architecture Diagram

This diagram illustrates the FamilyTrip system architecture on AWS, showing all components and their interactions.

## Component Reference

| # | Component | Purpose |
|---|-----------|---------|
| **1** | HTTPS Request | Family Trip Users initiate HTTPS requests to the system |
| **2** | Origin Fetch | CloudFront fetches frontend assets from S3 Frontend Bucket |
| **3** | Login/JWT | Users authenticate via Amazon Cognito (User Pool & Hosted UI) |
| **4** | Direct API | Authenticated requests sent directly to API Gateway with bearer JWT |
| **5** | JWT Config | API Gateway validates JWT tokens using Cognito configuration |
| **6** | Invoke | API Gateway invokes AWS Lambda function for business logic |
| **7** | Read/Write | Lambda performs DynamoDB operations scoped to household partition |
| **8** | Logs & Metrics | Lambda publishes application logs and metrics to CloudWatch |

## Key Data Flows

**Static Asset Delivery:**
1. User HTTPS request → CloudFront (CDN)
2. CloudFront origin fetch → S3 Frontend Bucket
3. Static assets cached at edge locations globally

**API Request Flow:**
1. Authenticated user HTTPS request → API Gateway with Bearer JWT
2. API Gateway JWT Config → Cognito validation
3. Invoke → Lambda with validated claims
4. Lambda authorization check → DynamoDB membership lookup
5. Read/Write → DynamoDB query scoped to household
6. Logs & Metrics → CloudWatch monitoring

## Security Boundaries

- **Client Trust:** User supplies JWT in Authorization header; all other client data is untrusted
- **Gateway Validation:** API Gateway validates JWT against Cognito issuer/audience; extracts subject and passes to Lambda
- **Lambda Authorization:** Server-side membership check before every data access
- **Data Isolation:** DynamoDB partition by household; no cross-household data access
- **Logging:** No tokens, passwords, or personal data logged to CloudWatch
