# FamilyTrip API CORS OPTIONS Preflight Fix - Design

## Overview

This design documents the fix for the API Gateway CORS OPTIONS preflight issue that was blocking authentication in the FamilyTrip application after successful Cognito email verification.

## Bug Details

**Bug Context:** After deploying FamilyTrip to AWS, users could register and verify email through Amazon Cognito, but authentication would fail during sign-in after email verification. The frontend at `https://drkoujojzbhjw.cloudfront.net` could not complete authenticated API calls to `https://ruqf0d9osj.execute-api.us-east-1.amazonaws.com/v1/me`.

**Symptoms:**
- Browser console shows CORS preflight failures
- OPTIONS requests returning HTTP 401 Unauthorized
- Authenticated API calls blocked before reaching Lambda
- Users stuck at sign-in despite valid Cognito tokens

## Expected Behavior

1. OPTIONS preflight requests should succeed with HTTP 200 and CORS headers
2. Authenticated API calls with valid JWT tokens should reach the Lambda function
3. Unauthenticated non-OPTIONS requests should continue to receive HTTP 401
4. Household isolation and role-based authorization should remain intact

## Hypothesized Root Cause

The API Gateway was configured with a single `ANY /v1/{proxy+}` route requiring JWT authorization. Browser CORS preflight requests use the OPTIONS method without authorization headers. The JWT authorizer rejected these OPTIONS requests with HTTP 401, causing the browser to block subsequent authenticated requests.

**Root Cause Validation:** Confirmed by testing OPTIONS requests to the API endpoint and observing 401 responses. Verified API Gateway configuration showed only one route with JWT authorization for ALL methods.

## Fix Implementation

### Key Decisions

1. **Separate OPTIONS Route**: Add a dedicated `OPTIONS /v1/{proxy+}` route with `AuthorizationType: NONE` to allow preflight requests without JWT tokens
2. **Lambda OPTIONS Handling**: Update the Lambda function to handle OPTIONS requests by returning HTTP 200 before attempting JWT validation
3. **Preserve Security**: Maintain JWT authorization for all other HTTP methods (GET, POST, PATCH, DELETE)
4. **Immutable Deployment**: Use content-addressed S3 keys for Lambda deployment packages to ensure rollback capability

## Architecture

### Current Problem
```mermaid
graph TD
    A[Browser CORS Preflight] --> B[OPTIONS /v1/me]
    B --> C[API Gateway ANY Route]
    C --> D[JWT Authorizer]
    D --> E[401 Unauthorized - No Token]
    E --> F[Preflight Fails]
    F --> G[Actual API Call Blocked]
```

### Fixed Architecture
```mermaid
graph TD
    A[Browser CORS Preflight] --> B[OPTIONS /v1/me]
    B --> C[API Gateway OPTIONS Route]
    C --> D[AuthorizationType: NONE]
    D --> E[Lambda Function]
    E --> F[200 OK - CORS Headers]
    F --> G[Preflight Succeeds]
    G --> H[Actual API Call]
    H --> I[API Gateway ANY Route]
    I --> J[JWT Authorizer - Valid Token]
    J --> K[Lambda Function]
    K --> L[200 OK - User Data]
```

## Components and Interfaces

### 1. API Gateway Route Configuration Changes

**Before:**
- Single route: `ANY /v1/{proxy+}` with `AuthorizationType: JWT`

**After:**
- Route 1: `ANY /v1/{proxy+}` with `AuthorizationType: JWT` (existing)
- Route 2: `OPTIONS /v1/{proxy+}` with `AuthorizationType: NONE` (new)

### 2. Lambda Function Changes

**File:** `api/src/http.ts`

**Modification 1: OPTIONS Request Handling**
```typescript
// Added to handleRequest function
if (event.requestContext.http.method.toUpperCase() === "OPTIONS") {
  return {
    statusCode: 200,
    headers: responseHeaders(requestId),
  };
}
```

**Modification 2: CORS Headers**
The existing `responseHeaders` function already returns appropriate CORS headers through API Gateway's CORS configuration.

### 3. CloudFormation Template Changes

**File:** `infrastructure/api.yaml`

**Added Resource:**
```yaml
OptionsApiRoute:
  Type: AWS::ApiGatewayV2::Route
  Properties:
    ApiId: !Ref HttpApi
    RouteKey: "OPTIONS /v1/{proxy+}"
    AuthorizationType: NONE
    Target: !Join
      - /
      - - integrations
        - !Ref ApiIntegration
```

**Updated Dependencies:**
```yaml
ApiStage:
  DependsOn:
    - ProtectedApiRoute
    - OptionsApiRoute  # Added
```

### 4. Deployment Package Management

**Immutable Artifacts:**
- Lambda package SHA-256: `b694d6900568afbe2d9d14a76804374cb3dc7b125def5c92fba650d3bb035155`
- S3 Key: `familytrip/dev/lambda/{sha256}/familytrip-api.zip`
- Enables rollback to previous versions if needed

## Data Models

No changes to data models. This fix only affects the API Gateway routing and Lambda request handling.

## Error Handling

### OPTIONS Requests
- Return HTTP 200 with CORS headers
- No error logging required for successful OPTIONS requests

### Non-OPTIONS Requests without JWT
- Continue to return HTTP 401 Unauthorized as before
- Error logging maintained for security monitoring

### API Gateway Configuration Errors
- CloudFormation rollback protection for failed updates
- Versioned deployment artifacts for recovery

## Testing Strategy

### Unit Tests
1. **OPTIONS Request Handler**: Verify Lambda returns 200 for OPTIONS method
2. **JWT Extraction**: Verify principal extraction still fails gracefully for unauthorized requests

### Integration Tests
1. **CORS Preflight**: Browser-simulated OPTIONS request to `/v1/me` endpoint
2. **Authentication Flow**: Complete sign-up → verification → sign-in → API call journey
3. **Cross-Origin Security**: Verify CORS headers are correctly set for CloudFront origin

### Manual Verification Steps
1. Deploy updated CloudFormation stack
2. Verify OPTIONS request returns 200: `curl -X OPTIONS https://{api-id}.execute-api.us-east-1.amazonaws.com/v1/me`
3. Verify authenticated GET request works with valid JWT
4. Verify unauthenticated GET request returns 401
5. Test complete frontend authentication flow

## Correctness Properties

### Property 1: OPTIONS Preflight Success
**Validates: Bugfix 2.1** (Expected Behavior 2.1)
For all OPTIONS requests to `/v1/*` endpoints, the system shall return HTTP 200 with appropriate CORS headers.

### Property 2: JWT Authorization Preservation  
**Validates: Bugfix 3.1** (Unchanged Behavior 3.1)
For all non-OPTIONS requests without valid JWT tokens, the system shall return HTTP 401 Unauthorized.

### Property 3: Household Isolation Integrity
**Validates: Bugfix 3.2** (Unchanged Behavior 3.2)
All authenticated requests shall continue to enforce household membership checks and role-based authorization.

### Property 4: Authenticated Request Processing
**Validates: Bugfix 2.2** (Expected Behavior 2.2)
All authenticated requests with valid JWT tokens shall be processed according to the user's authorization.

## Glossary

- **CORS**: Cross-Origin Resource Sharing - security feature for cross-origin HTTP requests
- **Preflight**: OPTIONS request sent by browser before actual request to check CORS permissions
- **JWT**: JSON Web Token - signed token used for authentication/authorization
- **API Gateway**: AWS service for creating, publishing, and managing HTTP APIs
- **CloudFormation**: AWS infrastructure-as-code service
- **SHA-256**: Cryptographic hash function used for deployment package integrity

If the fix causes regressions:
1. Revert to previous Lambda package using its SHA-256 key
2. Update CloudFormation stack with previous `ApiCodeS3Key` parameter
3. Remove `OptionsApiRoute` from template if necessary
4. Verify original authentication behavior is restored

## Security Considerations

1. **CORS Origin Restrictions**: Maintain CloudFront-only origin restrictions in production
2. **JWT Validation**: No change to JWT issuer/audience validation
3. **Rate Limiting**: OPTIONS requests subject to same API Gateway throttling
4. **Logging**: OPTIONS requests logged minimally to reduce noise while maintaining audit trail