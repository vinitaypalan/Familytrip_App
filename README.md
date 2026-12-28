# FamilyTrip – Serverless Family Trip Planning on AWS

## 1. Introduction

FamilyTrip is a serverless web application designed to help families and friends organise and manage shared trips and holidays. Built using AWS cloud services, the application provides a foundation for household-based collaboration, user authentication, membership management and role-based access. Users can create households and add members with different permissions, including Owner, Member and Viewer.

I built FamilyTrip as a practical cloud engineering project to apply my AWS knowledge to a real-world application. My objective was to gain hands-on experience designing a serverless architecture, integrating managed AWS services, implementing secure authentication and authorisation, developing backend APIs, managing application data and establishing automated testing and continuous integration. The project also gave me an opportunity to make practical architectural decisions around scalability, security, maintainability and cost optimisation.

---

## 2. Architecture & Tech Stack

### 2.1 Architecture Overview

FamilyTrip follows an AWS serverless architecture, separating frontend content delivery, user authentication, backend processing and data storage.

The frontend is built using React, TypeScript and Vite, hosted in Amazon S3 and delivered globally through Amazon CloudFront. Amazon Cognito manages user authentication, while Amazon API Gateway provides the secure entry point for backend requests. AWS Lambda processes application logic and communicates with Amazon DynamoDB to manage application data.

Amazon CloudWatch provides basic operational visibility through logs and standard service metrics. GitHub Actions is used for continuous integration and automated code validation.

The application is deployed in the AWS US East (N. Virginia) region (`us-east-1`).

### 2.2 Architecture Diagram

![FamilyTrip AWS Serverless Architecture](docs/assets/familytrip-architecture.jpg)

*FamilyTrip – AWS serverless architecture deployed in US East (N. Virginia), us-east-1.*

### 2.3 AWS Services Used

| AWS Service | Purpose | Implementation in FamilyTrip |
|---|---|---|
| Amazon CloudFront | Content delivery network | Delivers the frontend application to users through its global edge network. |
| Amazon S3 – Frontend | Static website storage | Stores the built React application, including HTML, JavaScript, CSS and other static assets. |
| Amazon Cognito | Authentication and identity management | Handles user registration, email verification, sign-in and authentication token issuance. |
| Amazon API Gateway | API management | Exposes HTTPS endpoints and uses a JWT authoriser to protect authenticated API requests. |
| AWS Lambda | Serverless backend compute | Executes application logic, processes API requests and performs data operations. |
| Amazon DynamoDB | NoSQL database | Stores application records, including household and membership information. |
| Amazon CloudWatch | Monitoring and logging | Provides Lambda execution logs and standard AWS service metrics. |
| Amazon S3 – Document Storage | File storage | A separate document-storage capability is provisioned for future application use; the document-management frontend is not currently available. |

**Development and CI tools**

GitHub hosts the project source code, while GitHub Actions automates continuous integration checks. These are development tools rather than AWS services.

### 2.4 Request Flow

The application operates through two separate communication flows: website delivery and authenticated backend API processing.

**A. Website delivery**

1. **User accesses FamilyTrip:** The user opens the application's CloudFront URL in a web browser.
2. **CloudFront receives the request:** Amazon CloudFront handles the HTTPS request and checks its cache for the requested content.
3. **Frontend asset retrieval:** When the required assets are not available in the cache, CloudFront retrieves them from the frontend Amazon S3 bucket.
4. **Application displayed:** CloudFront delivers the static assets to the browser, which renders the FamilyTrip application.

**B. Authentication and backend processing**

5. **User authentication:** The user selects Register or Sign in. Amazon Cognito Hosted UI handles authentication and email verification where required.
6. **Token issuance:** Following successful authentication, Cognito returns the authentication tokens to the browser.
7. **API request:** When the user performs an application action, the browser sends an HTTPS request directly to Amazon API Gateway, including the JWT access token.
8. **JWT authorisation:** API Gateway validates the token using the configured Cognito JWT authoriser and its published signing keys.
9. **Backend processing:** Once authorised, API Gateway invokes the AWS Lambda function, which processes the request and applies the relevant application logic and permission checks.
10. **Database operations:** Lambda reads or writes the required application records in Amazon DynamoDB and returns the response through API Gateway to the browser.
11. **Operational monitoring:** Lambda execution logs and standard service metrics are available through Amazon CloudWatch.

**Important architecture distinction:** CloudFront and S3 deliver the frontend independently of the backend API. API Gateway does not deliver the website. Cognito handles the initial authentication, while API Gateway validates JWTs on subsequent protected API requests; it does not need to contact Cognito for every request.

### 2.5 Technology Stack

| Component | Technology |
|---|---|
| Frontend | React, TypeScript, Vite |
| Backend | Node.js 26, TypeScript |
| API | Amazon API Gateway HTTP API |
| Backend compute | AWS Lambda |
| Database | Amazon DynamoDB |
| Authentication | Amazon Cognito, OAuth 2.0 / OpenID Connect |
| Frontend hosting and delivery | Amazon S3, Amazon CloudFront |
| Monitoring | Amazon CloudWatch |
| Cloud infrastructure | AWS managed services |
| Version control | Git and GitHub |
| Continuous Integration | GitHub Actions |
| Frontend testing | Vitest |
| End-to-end testing | Playwright |

---

## 3. Output

### 3.1 Results

The deployed FamilyTrip MVP demonstrates the core application experience, including user authentication, household management and membership administration.

**Login Page**

![FamilyTrip Login Page](docs/assets/Login%20Page.png)

Users access the application through the login experience, with authentication managed by Amazon Cognito.

**Registration Page**

![FamilyTrip Registration Page](docs/assets/Registration%20Page.png)

New users can register and verify their email address through the Cognito authentication flow.

**Household Management**

![FamilyTrip Household Management](docs/assets/Household%20Management.png)

Users can create and access households. Household owners have additional management permissions, including the ability to delete a household.

**Add Members Functionality**

![FamilyTrip Add Members](docs/assets/Add%20Members%20functionality.png)

Household owners can add members using their email address and assign Member or Viewer roles. Pending memberships are activated after the invited user registers and verifies their email address.

### 3.2 Deployment Instructions

FamilyTrip is already deployed and operational in AWS. The following information describes the prerequisites and environment for working with the existing project.

**Prerequisites**

- Node.js 26.x and npm.
- Git and access to the GitHub repository.
- An AWS account with appropriate permissions to access the deployed resources.
- AWS CLI v2, if using the command-line deployment approach.
- Access to the existing AWS resources in `us-east-1`.
- The required application environment variables for local development.

**AWS Environment**

| Component | Configuration |
|---|---|
| AWS Region | `us-east-1` |
| Frontend hosting | Amazon S3 |
| Content delivery | Amazon CloudFront |
| Backend | AWS Lambda |
| API | Amazon API Gateway |
| Authentication | Amazon Cognito |
| Database | Amazon DynamoDB |

Never commit AWS credentials, Cognito secrets, access tokens or other sensitive configuration to GitHub. Use the appropriate local environment configuration and secure AWS credential management.

### 3.3 Deployment Steps

The current project uses a manual deployment approach. GitHub Actions performs continuous integration validation, while AWS deployment is handled separately.

**A. Frontend deployment**

1. Build the frontend application:

   ```bash
   npm run build
   ```

2. Upload the production build to Amazon S3:

   ```bash
   aws s3 sync dist/ s3://familytrip-dev-web-525391386782-us-east-1/ --delete
   ```

3. Create a CloudFront invalidation to refresh the delivered content:

   ```bash
   aws cloudfront create-invalidation --distribution-id EC4P0PXU7M2MP --paths "/*"
   ```

Existing frontend resources:

- S3 bucket: `familytrip-dev-web-525391386782-us-east-1`
- CloudFront distribution: `EC4P0PXU7M2MP`

**B. Backend deployment**

1. Build the backend application using the existing API build process.
2. Package the Lambda deployment artefact using the project's existing packaging procedure.
3. Upload the deployment package to the existing Lambda function.
4. Update the deployed function code and verify that the API operates correctly.

Existing backend resource:

- Lambda function: `familytrip-dev-api`
- Runtime: Node.js 26.x
- AWS Region: `us-east-1`

**C. Continuous Integration**

GitHub Actions automatically validates code changes when changes are pushed or pull requests are opened.

The current CI workflow includes:

- Frontend linting, type checking, tests and build.
- Backend linting, type checking, tests and build.
- Playwright end-to-end testing.

The latest validation results were:

| Validation | Result |
|---|---:|
| Frontend tests | 10/10 passed |
| Backend tests | 45/45 passed |
| Playwright tests | 8/8 passed |
| GitHub Actions jobs | 3/3 passed |

**Deployment roadmap:** Automated Continuous Deployment (CD), including GitHub Actions integration with AWS through OpenID Connect (OIDC), is deferred to a future development phase. The current workflow does not automatically deploy application changes to AWS.

---

## 4. Worth

### 4.1 Technical Impact

FamilyTrip demonstrates practical implementation of several cloud engineering capabilities:

- **Serverless Architecture:** Designed an application using managed AWS services without managing traditional application servers.
- **Cloud Service Integration:** Integrated CloudFront, S3, Cognito, API Gateway, Lambda, DynamoDB and CloudWatch.
- **Authentication and Authorisation:** Implemented Cognito-based authentication, JWT validation and backend household membership and role checks.
- **API Development:** Developed an HTTP API using API Gateway and Lambda to support application operations.
- **Database Management:** Implemented DynamoDB-based application data management and household membership lookups.
- **Automated Testing:** Established frontend, backend and browser-based end-to-end testing using Vitest and Playwright.
- **Continuous Integration:** Implemented GitHub Actions to automate code validation, testing and application builds.
- **Operational Visibility:** Used CloudWatch logs and standard metrics to monitor backend activity.

### 4.2 Business Value

FamilyTrip provides a shared household environment to support collaborative family trip planning, with a foundation for extending the experience through additional planning and budgeting capabilities.

Its household-based approach provides a foundation for:

- **Centralised Collaboration:** A shared application environment for household members.
- **Role-Based Access:** Different levels of access for owners, members and viewers.
- **Controlled Membership:** Owners can manage membership and assign appropriate roles.
- **Secure Access:** Authentication and backend authorisation help protect household information.
- **Future Extensibility:** The serverless foundation provides scope to expand into richer trip planning, itinerary management, budgeting and document management capabilities.

### 4.3 Key Learnings

Building FamilyTrip provided valuable practical experience in designing, developing and deploying an AWS serverless application.

Key learnings include:

- **Architecture Design:** Understanding how individual managed cloud services work together to deliver an end-to-end application.
- **Authentication and Security:** Implementing Cognito authentication, JWT-based API authorisation and server-side permission checks.
- **DynamoDB Design:** Understanding data modelling, access patterns and the importance of efficient queries.
- **Serverless Development:** Building and debugging Lambda-based backend services and integrating them with API Gateway.
- **Testing and Quality:** Using multiple levels of automated testing to identify integration and application issues.
- **CI Implementation:** Troubleshooting GitHub Actions workflow dependencies and establishing reliable automated validation.
- **Cost Awareness:** Considering AWS service usage, operational overhead and cost-conscious architectural choices.
- **Deployment and Operations:** Understanding the practical steps involved in building, packaging, deploying and monitoring a cloud application.

FamilyTrip represents an ongoing cloud learning journey, combining practical AWS implementation with architectural thinking, problem-solving and continuous improvement.
