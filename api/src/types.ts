export type HouseholdRole = "OWNER" | "MEMBER" | "VIEWER";
export type InvitationRole = Exclude<HouseholdRole, "OWNER">;
export type HouseholdStatus = "ACTIVE" | "DELETION_PENDING" | "DELETED";
export type MembershipStatus = "ACTIVE" | "REMOVED";
export type InvitationStatus = "PENDING" | "ACCEPTED" | "REVOKED" | "EXPIRED";

export interface Principal {
  sub: string;
  email?: string;
  emailVerified: boolean;
  displayName?: string;
}

export interface UserProfile {
  userId: string;
  displayName?: string;
  email?: string;
  status?: "ACTIVE" | "DELETION_PENDING" | "DELETED";
}

export interface Household {
  householdId: string;
  name: string;
  status: HouseholdStatus;
  createdAt: string;
  updatedAt: string;
  
  // Deletion lifecycle (optional, populated during/after deletion)
  deletionRequestedAt?: string;      // ISO 8601 when deletion was requested
  deletionExpiresAt?: string;        // ISO 8601 when deletion expires (deletionRequestedAt + 30 days)
  deletionRequestedBy?: string;      // principal.sub of who requested deletion
  deletedAt?: string;                // ISO 8601 when purge completed (set during cleanup)
  
  // Sparse index support
  DeletionExpiryMarker?: string;     // "PENDING_DELETION" (only when status = "DELETION_PENDING")
  DeletionCleanupPhase?: "STARTED" | "DYNAMODB_CLEANED" | "S3_CLEANED" | "COMPLETED";
}

export interface Membership {
  householdId: string;
  userId: string;
  role: HouseholdRole;
  status: MembershipStatus;
  joinedAt: string;
  displayName?: string;
  email?: string;
}

export interface Invitation {
  invitationId: string;
  householdId: string;
  email: string;
  role: InvitationRole;
  status: "PENDING";
  expiresAt: string;
}

export interface InvitationResponse extends Invitation {
  token?: string;
  invitationUrl?: string;
}

export interface PendingMembership {
  householdId: string;
  email: string;
  normalisedEmail: string;
  role: InvitationRole;
  status: "PENDING" | "ACTIVATED" | "REVOKED";
  createdAt: string;
  updatedAt: string;
}

export interface CreatePendingMembershipInput {
  householdId: string;
  email: string;
  normalisedEmail: string;
  role: InvitationRole;
  emailKey: string;
  createdAt: string;
}

export interface HouseholdWithMembership {
  household: Household;
  membership: Membership;
}

export interface OwnershipTransfer {
  targetMembership: Membership;
  actorMembership: Membership;
}

export interface Page<T> {
  items: T[];
  nextCursor?: string;
}

export interface InvitationRecord extends Omit<Invitation, "status"> {
  tokenDigest: string;
  emailKey: string;
  normalisedEmail: string;
  inviterUserId: string;
  createdAt: string;
  updatedAt: string;
  status: InvitationStatus;
}

export interface CreateInvitationInput {
  invitationId: string;
  tokenDigest: string;
  emailKey: string;
  normalisedEmail: string;
  householdId: string;
  email: string;
  role: InvitationRole;
  inviterUserId: string;
  createdAt: string;
  expiresAt: string;
}

export type DocumentStatus = "PENDING_UPLOAD" | "AVAILABLE" | "DELETE_PENDING" | "DELETED";

export interface DocumentMetadata {
  documentId: string;
  householdId: string;
  tripId?: string;
  fileName: string;
  contentType: string;
  sizeBytes: number;
  status: DocumentStatus;
  uploadedBy: string;
  createdAt: string;
  updatedAt: string;
}

export interface DocumentRecord extends DocumentMetadata {
  objectKey: string;
  uploadExpiresAt: string;
  versionId?: string;
}

export interface CreateDocumentInput {
  documentId: string;
  householdId: string;
  tripId?: string;
  fileName: string;
  contentType: string;
  sizeBytes: number;
  objectKey: string;
  uploadedBy: string;
  createdAt: string;
  uploadExpiresAt: string;
}

export interface CursorPage<T> extends Page<T> {
  lastEvaluatedKey?: Record<string, unknown>;
}
