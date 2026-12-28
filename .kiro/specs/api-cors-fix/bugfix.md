# FamilyTrip API CORS OPTIONS Preflight Fix

## Introduction

After deploying FamilyTrip to AWS, users could successfully register and verify their email through Amazon Cognito, but authentication would fail during the sign-in process after email verification. The frontend application at `https://drkoujojzbhjw.cloudfront.net` could not complete authenticated API calls to `https://ruqf0d9osj.execute-api.us-east-1.amazonaws.com/v1/me`.

The root cause was that HTTP OPTIONS preflight requests were being blocked by API Gateway's JWT authorizer. Browser CORS preflight requests (OPTIONS method) do not include authorization headers, but the API Gateway route configuration required JWT authorization for ALL HTTP methods including OPTIONS.

## Bug Analysis

### Current Behavior (Defect)

1.1 WHEN a browser sends an OPTIONS preflight request to `https://ruqf0d9osj.execute-api.us-east-1.amazonaws.com/v1/me` THEN the system returns HTTP 401 Unauthorized

1.2 WHEN a browser attempts to make an authenticated API call after successful Cognito authentication THEN the browser's CORS preflight check fails, preventing the actual API request

### Expected Behavior (Correct)

2.1 WHEN a browser sends an OPTIONS preflight request to any `/v1/*` endpoint THEN the system SHALL return HTTP 200 OK with appropriate CORS headers

2.2 WHEN a browser makes authenticated API calls with valid JWT tokens THEN the system SHALL process the requests according to the user's authorization

### Unchanged Behavior (Regression Prevention)

3.1 WHEN a browser makes any non-OPTIONS request (GET, POST, PATCH, DELETE) without a valid JWT token THEN the system SHALL CONTINUE TO return HTTP 401 Unauthorized

3.2 WHEN a browser makes any non-OPTIONS request (GET, POST, PATCH, DELETE) with a valid JWT token THEN the system SHALL CONTINUE TO enforce household membership and role-based authorization

3.3 WHEN a browser makes any request to non-`/v1/*` endpoints THEN the system SHALL CONTINUE TO return HTTP 404 Not Found