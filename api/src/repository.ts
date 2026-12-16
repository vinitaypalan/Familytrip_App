import type {
  CreateInvitationInput,
  CreateDocumentInput,
  DocumentMetadata,
  DocumentRecord,
  Household,
  HouseholdRole,
  HouseholdWithMembership,
  Invitation,
  InvitationRecord,
  Membership,
  OwnershipTransfer,
  Page,
  Principal,
  UserProfile,
} from "./types.js";

export interface HouseholdRepository {
  ensureProfile(principal: Principal): Promise<UserProfile & { status: "ACTIVE" | "DELETION_PENDING" | "DELETED" }>;
  listHouseholds(principal: Principal, limit: number, cursor?: string): Promise<Page<HouseholdWithMembership>>;
  createHousehold(principal: Principal, householdId: string, name: string, now: string): Promise<HouseholdWithMembership>;
  getHousehold(householdId: string): Promise<Household | undefined>;
  getMembership(userId: string, householdId: string): Promise<Membership | undefined>;
  renameHousehold(principal: Principal, householdId: string, name: string, now: string): Promise<Household>;
  listMembers(householdId: string, limit: number, cursor?: string): Promise<Page<Membership>>;
  listInvitations(householdId: string, limit: number, cursor?: string): Promise<Page<Invitation>>;
  createInvitation(principal: Principal, input: CreateInvitationInput): Promise<Invitation>;
  revokeInvitation(
    principal: Principal,
    householdId: string,
    invitationId: string,
    now: string,
    tokenDigest?: string,
  ): Promise<void>;
  acceptInvitation(principal: Principal, tokenDigest: string, now: string): Promise<{
    household: Household;
    membership: Membership;
  }>;
  changeMemberRole(
    principal: Principal,
    householdId: string,
    targetUserId: string,
    role: HouseholdRole,
    now: string,
  ): Promise<Membership>;
  removeMember(principal: Principal, householdId: string, targetUserId: string, now: string): Promise<void>;
  leaveHousehold(principal: Principal, householdId: string, now: string): Promise<void>;
  transferOwnership(
    principal: Principal,
    householdId: string,
    targetUserId: string,
    actorNextRole: "OWNER" | "MEMBER",
    now: string,
  ): Promise<OwnershipTransfer>;
  /**
   * Mark a household as DELETION_PENDING with expiration timestamp.
   * Atomically updates status and stores deletion metadata.
   * 
   * @param principal Current user (authorization already verified by caller)
   * @param householdId The household to mark for deletion
   * @param now ISO 8601 current timestamp
   * @throws HttpError 409 if household is not ACTIVE (already deleted or state changed)
   */
  markHouseholdDeletionPending(
    principal: Principal,
    householdId: string,
    now: string,
  ): Promise<void>;
  findInvitationByDigest(tokenDigest: string): Promise<InvitationRecord | undefined>;
  getDocument(documentId: string): Promise<DocumentRecord | undefined>;
  tripBelongsToHousehold(householdId: string, tripId: string): Promise<boolean>;
  createDocument(principal: Principal, input: CreateDocumentInput): Promise<DocumentRecord>;
  listDocuments(
    householdId: string,
    tripId: string | undefined,
    limit: number,
    includeUnresolved: boolean,
    cursor?: string,
  ): Promise<Page<DocumentMetadata>>;
  markDocumentAvailable(
    principal: Principal,
    householdId: string,
    documentId: string,
    now: string,
    versionId?: string,
  ): Promise<DocumentRecord>;
  markDocumentDeletePending(principal: Principal, householdId: string, documentId: string, now: string): Promise<DocumentRecord>;
  markDocumentDeleted(documentId: string, now: string): Promise<void>;
}

export interface InvitationMailer {
  sendInvitation(recipientEmail: string, householdName: string, invitationUrl: string): Promise<void>;
}

export interface EmailKeyProvider {
  getSecret(): Promise<string>;
}

