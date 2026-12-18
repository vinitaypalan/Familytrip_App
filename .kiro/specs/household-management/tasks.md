# Implementation Plan: Household Management Improvements

## Overview
This implementation plan covers fixes and improvements for FamilyTrip household management, including invitation link accessibility, direct invitation system, and household deletion functionality.

## Tasks

### 1. Fix Invitation Link Copy Issue
_Requirements: Bugfix for invitation link accessibility_

- [x] 1.1 Read current invitation notification code and fix JSX syntax error in PlannerPages.tsx
- [ ] 1.2 Test invitation link copy functionality works in UI
- [ ] 1.3 Verify invitation link persists and can be copied multiple times

### 2. Implement Direct Invitation System
_Requirements: Direct invitation without manual link sharing_

#### Backend Changes
- [ ] 2.1 Create user search API endpoint GET /v1/users/search?q={query}
- [ ] 2.2 Create direct invitation API endpoint POST /v1/households/{id}/invitations/direct
- [ ] 2.3 Add notification system for in-app invitations with DynamoDB storage

#### Frontend Changes
- [ ] 2.4 Create user search component with debounced API calls
- [ ] 2.5 Update invitation form to support direct invites with user search
- [ ] 2.6 Create notifications UI component for invitation center
- [ ] 2.7 Implement invitation acceptance flow without manual links

### 3. Implement Household Deletion
_Requirements: Allow owners to delete households_

#### Backend Changes
- [ ] 3.1 Update Household data model with status fields and timestamps
- [ ] 3.2 Create household deletion API endpoint DELETE /v1/households/{id}
- [ ] 3.3 Create household restoration API endpoint POST /v1/households/{id}/restore
- [ ] 3.4 Implement background cleanup process with scheduled Lambda

#### Frontend Changes
- [ ] 3.5 Add household deletion UI to settings page with confirmation
- [ ] 3.6 Add household restoration UI for DELETION_PENDING households
- [ ] 3.7 Update household listings to show deletion status

### 4. Testing and Deployment
_Requirements: Ensure reliability and safety_

- [ ] 4.1 Write unit tests for new API endpoints
- [ ] 4.2 Write integration tests for end-to-end flows
- [ ] 4.3 Update existing tests for new functionality
- [ ] 4.4 Deploy backend changes to AWS
- [ ] 4.5 Deploy frontend changes with build verification
- [ ] 4.6 Create rollback plan with feature flags

### 5. Documentation and Cleanup
_Requirements: Maintainability and user guidance_

- [ ] 5.1 Update API documentation with new endpoints
- [ ] 5.2 Update user documentation for new features
- [ ] 5.3 Code cleanup and optimization

## Notes
- Direct invitations require user search functionality with privacy considerations
- Household deletion includes 30-day grace period for data recovery
- Testing should cover both happy paths and error scenarios
- Deployment should be phased with proper monitoring

---

## Task Dependency Graph

```json
{
  "waves": [
    { "id": 0, "tasks": ["1.1", "1.2", "1.3"] },
    { "id": 1, "tasks": ["2.1", "2.2", "2.3", "3.1"] },
    { "id": 2, "tasks": ["2.4", "2.5", "2.6", "3.2", "3.3"] },
    { "id": 3, "tasks": ["2.7", "3.4", "3.5", "3.6", "3.7"] },
    { "id": 4, "tasks": ["4.1", "4.2", "4.3"] },
    { "id": 5, "tasks": ["4.4", "4.5", "5.1", "5.2"] },
    { "id": 6, "tasks": ["4.6", "5.3"] }
  ]
}
```