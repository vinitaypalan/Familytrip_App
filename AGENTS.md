# FamilyTrip Engineering Guidance

## Project

FamilyTrip is a responsive, accessible planner for family holidays and day trips.
One public website is shared with friends and relatives; household data must
remain private.

The target stack is React, TypeScript and Vite; Node.js 26 and TypeScript;
Amazon Cognito; API Gateway HTTP API; Lambda; DynamoDB; private S3; CloudFront;
CloudFormation YAML; GitHub Actions with GitHub OIDC; Vitest; and Playwright.

## Scope and approved decisions

- Implement only the explicitly approved phase request. Do not build future
  phases early or infer product requirements that have not been approved.
- Read the approved project and phase documents before changing architecture,
  data contracts or infrastructure. If they are absent or conflict, ask for
  clarification rather than treating an assumption as approved.
- Keep documentation aligned with any directly related implementation changes.
- Do not create, deploy, modify or delete AWS resources without explicit user
  approval. Before an approved deployment, explain expected costs and risky
  resource replacements.
- Do not add AI, paid maps, live travel prices, payments, EC2 or a NAT Gateway
  to the MVP.

## Security and privacy

- Never trust user IDs, household IDs or roles supplied by the browser as
  evidence of identity or authority.
- Derive identity from validated JWT claims. For every protected backend
  operation, verify household membership and the required household-specific
  role. A user's role may differ between households.
- Prevent cross-household access, including access through guessed identifiers.
- Keep S3 buckets private. Issue short-lived presigned URLs only after backend
  authorisation.
- Validate inputs, handle errors explicitly, and do not log tokens or personal
  data.
- Use DynamoDB access patterns that avoid table scans for normal operations.
- Apply least-privilege IAM. Never expose AWS credentials or secrets in frontend
  code or Git.

## Engineering and UX

- Use UK English, mobile-responsive layouts and accessible interactions.
- Preserve existing project patterns and behaviour; make focused changes only
  within the approved phase.
- Use the existing test, lint and build tooling. Report only commands actually
  run and results actually observed; never claim an unrun test passed.

## Phase completion

At the end of each approved phase, report:

- Files changed and decisions made.
- Commands run and actual test results.
- Known gaps and exact next actions.
- Evidence screenshots to capture, with suggested filenames and any information
  that must be redacted.

Stop for the user's review before starting another phase.
