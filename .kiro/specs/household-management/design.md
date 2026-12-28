# Household Management Improvements - Design

## Overview

This design addresses two critical missing features in FamilyTrip household management:
1. **Direct invitation system** - Invite users without manual link sharing
2. **Household deletion** - Allow owners to delete households they created

## Key Decisions

### 1. Direct Invitation System
**Problem**: Current system requires manual link sharing due to SES sandbox restrictions
**Solution**: Implement direct invitation by user ID/username instead of email

### 2. Household Deletion
**Problem**: No way for owners to delete households
**Solution**: Add soft-delete with confirmation and cleanup

## Architecture

### Direct Invitation Flow
```mermaid
graph TD
    A[Owner invites user] --> B[Search by username/ID]
    B --> C[Send direct invitation]
    C --> D[Invitee notified in-app]
    D --> E[Accept directly]
    E --> F[Added to household]
```

### Household Deletion Flow
```mermaid
graph TD
    A[Owner requests deletion] --> B[Confirm action]
    B --> C[Mark as DELETION_PENDING]
    C --> D[30-day grace period]
    D --> E[Background cleanup]
    E --> F[Permanent deletion]
```

## Components and Interfaces

### 1. Direct Invitation API

**New Endpoints:**
- `POST /v1/households/{id}/invitations/direct` - Invite by user ID
- `GET /v1/users/search?q={query}` - Search users

**Request Body:**
```typescript
{
  "targetUserId": "user-123",
  "role": "MEMBER" | "VIEWER"
}
```

**Response:**
```typescript
{
  "invitationId": "inv-456",
  "targetUserId": "user-123",
  "role": "MEMBER",
  "status": "PENDING",
  "createdAt": "2026-12-11T17:38:30Z"
}
```

### 2. In-App Notifications

**New Notification Types:**
- `HOUSEHOLD_INVITATION` - User invited to household
- `HOUSEHOLD_DELETION_PENDING` - Household marked for deletion

**Notification Storage:**
- Store in DynamoDB with TTL for auto-cleanup
- Real-time updates via WebSocket or polling

### 3. Household Deletion API

**New Endpoints:**
- `DELETE /v1/households/{id}` - Request deletion
- `POST /v1/households/{id}/restore` - Restore from deletion

**Deletion Process:**
1. Mark household as `DELETION_PENDING`
2. Stop new invitations/memberships
3. 30-day grace period for data recovery
4. Background cleanup of related data

## Data Models

### Updated Household Status
```typescript
type HouseholdStatus = "ACTIVE" | "DELETION_PENDING" | "DELETED";
```

### Notification Record
```typescript
interface Notification {
  notificationId: string;
  userId: string;
  type: "HOUSEHOLD_INVITATION" | "HOUSEHOLD_DELETION_PENDING";
  data: Record<string, unknown>;
  read: boolean;
  createdAt: string;
  expiresAt: string; // TTL for auto-cleanup
}
```

## Error Handling

### Direct Invitation Errors
- `USER_NOT_FOUND` - Target user doesn't exist
- `ALREADY_MEMBER` - User already in household
- `INVITATION_EXISTS` - Pending invitation already exists

### Deletion Errors
- `NOT_OWNER` - Only owners can delete
- `HAS_ACTIVE_MEMBERS` - Cannot delete with active members
- `ALREADY_PENDING_DELETION` - Deletion already requested

## Testing Strategy

### Unit Tests
1. **Direct invitation** - Verify user lookup and invitation creation
2. **Deletion flow** - Test status transitions and validations
3. **Notification system** - Ensure proper delivery and storage

### Integration Tests
1. **End-to-end invitation** - Owner invites → User receives → Accepts
2. **Deletion recovery** - Delete → Restore → Verify data intact
3. **Permission checks** - Non-owners cannot delete

### Manual Verification
1. Create invitation via new direct method
2. Verify notification appears for invitee
3. Accept invitation without manual link
4. Test household deletion and restoration

## Correctness Properties

### Property 1: Direct Invitation Delivery
**Validates**: Direct invitation requirement
For all direct invitations created by valid owners, the target user shall receive an in-app notification within 5 seconds.

### Property 2: Household Deletion Safety
**Validates**: Household deletion requirement
No household shall be permanently deleted before the 30-day grace period expires, and all deletion operations shall be reversible during this period.

### Property 3: Owner-Only Deletion
**Validates**: Security requirement
Only household Owners shall be permitted to initiate deletion requests; Members and Viewers shall receive HTTP 403 Forbidden.

## Security Considerations

1. **User search privacy** - Limit search results to protect privacy
2. **Deletion confirmation** - Require explicit confirmation
3. **Data retention** - Follow GDPR principles for data deletion
4. **Audit logging** - Log all deletion operations

## Rollback Procedure

If issues arise:
1. Disable new direct invitations feature flag
2. Revert to email/link-based invitations
3. Stop all deletion operations
4. Restore any incorrectly marked households

## Implementation Priority

### Phase 1: Direct Invitations (High Priority)
1. User search API
2. Direct invitation endpoint
3. In-app notifications
4. Frontend UI for direct invites

### Phase 2: Household Deletion (Medium Priority)
1. Deletion endpoint with confirmation
2. Status transition logic
3. Grace period handling
4. Frontend deletion UI

### Phase 3: Notification System (Low Priority)
1. Real-time updates
2. Notification preferences
3. Email fallback for critical notifications