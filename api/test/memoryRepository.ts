import { conflict, gone, notFound } from "../src/errors.js";
import type { HouseholdRepository } from "../src/repository.js";
import type {
  CreateDocumentInput,
  CreateInvitationInput,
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
} from "../src/types.js";

type StoredMembership = Membership & { email?: string };

export class MemoryRepository implements HouseholdRepository {
  readonly profiles = new Map<string, UserProfile & { status: "ACTIVE" | "DELETION_PENDING" | "DELETED" }>();
  readonly households = new Map<string, Household>();
  readonly memberships = new Map<string, StoredMembership>();
  readonly invitations = new Map<string, InvitationRecord>();
  readonly emailLocks = new Map<string, string>();
  readonly ownerCounts = new Map<string, number>();
  readonly documents = new Map<string, DocumentRecord>();
  readonly trips = new Map<string, { householdId: string; status: "ACTIVE" | "DELETED" }>();

  seedHousehold(
    householdId: string,
    members: Array<{
      principal: Principal;
      role: HouseholdRole;
    }>,
  ): void {
    const now = new Date().toISOString();
    this.households.set(householdId, {
      householdId,
      name: `Household ${householdId}`,
      status: "ACTIVE",
      createdAt: now,
      updatedAt: now,
    });
    for (const { principal, role } of members) {
      this.profiles.set(principal.sub, {
        userId: principal.sub,
        ...(principal.displayName ? { displayName: principal.displayName } : {}),
        status: "ACTIVE",
      });
      this.memberships.set(key(principal.sub, householdId), {
        householdId,
        userId: principal.sub,
        role,
        status: "ACTIVE",
        joinedAt: now,
        ...(principal.displayName ? { displayName: principal.displayName } : {}),
        ...(principal.email ? { email: principal.email.toLowerCase() } : {}),
      });
    }
    this.ownerCounts.set(householdId, members.filter((member) => member.role === "OWNER").length);
  }

  seedTrip(tripId: string, householdId: string): void {
    this.trips.set(tripId, { householdId, status: "ACTIVE" });
  }

  async ensureProfile(principal: Principal): Promise<UserProfile & {
    status: "ACTIVE" | "DELETION_PENDING" | "DELETED";
  }> {
    let profile = this.profiles.get(principal.sub);
    if (!profile) {
      profile = {
        userId: principal.sub,
        ...(principal.displayName ? { displayName: principal.displayName } : {}),
        status: "ACTIVE",
      };
      this.profiles.set(principal.sub, profile);
    }
    return { ...profile };
  }

  async listHouseholds(principal: Principal): Promise<Page<HouseholdWithMembership>> {
    const items: HouseholdWithMembership[] = [];
    for (const membership of this.memberships.values()) {
      if (membership.userId !== principal.sub || membership.status !== "ACTIVE") {
        continue;
      }
      const household = this.households.get(membership.householdId);
      if (household?.status === "ACTIVE") {
        items.push({ household: { ...household }, membership: publicMembership(membership) });
      }
    }
    return { items };
  }

  async createHousehold(
    principal: Principal,
    householdId: string,
    name: string,
    now: string,
  ): Promise<HouseholdWithMembership> {
    const household: Household = {
      householdId,
      name,
      status: "ACTIVE",
      createdAt: now,
      updatedAt: now,
    };
    const membership: StoredMembership = {
      householdId,
      userId: principal.sub,
      role: "OWNER",
      status: "ACTIVE",
      joinedAt: now,
      ...(principal.displayName ? { displayName: principal.displayName } : {}),
      ...(principal.email ? { email: principal.email.toLowerCase() } : {}),
    };
    this.households.set(householdId, household);
    this.memberships.set(key(principal.sub, householdId), membership);
    this.ownerCounts.set(householdId, 1);
    return { household: { ...household }, membership: publicMembership(membership) };
  }

  async getHousehold(householdId: string): Promise<Household | undefined> {
    const household = this.households.get(householdId);
    return household ? { ...household } : undefined;
  }

  async getMembership(userId: string, householdId: string): Promise<Membership | undefined> {
    const membership = this.memberships.get(key(userId, householdId));
    return membership ? publicMembership(membership) : undefined;
  }

  async renameHousehold(_principal: Principal, householdId: string, name: string, now: string): Promise<Household> {
    const household = this.households.get(householdId);
    if (!household || household.status !== "ACTIVE") {
      throw notFound();
    }
    household.name = name;
    household.updatedAt = now;
    return { ...household };
  }

  async listMembers(householdId: string): Promise<Page<Membership>> {
    return {
      items: [...this.memberships.values()]
        .filter((member) => member.householdId === householdId && member.status === "ACTIVE")
        .map(publicMembership),
    };
  }

  async listInvitations(householdId: string): Promise<Page<Invitation>> {
    return {
      items: [...this.invitations.values()]
        .filter((invite) => invite.householdId === householdId && invite.status === "PENDING")
        .map(publicInvitation),
    };
  }

  async createInvitation(principal: Principal, input: CreateInvitationInput): Promise<Invitation> {
    requireOwner(this, principal.sub, input.householdId);
    const lockKey = `${input.householdId}:${input.emailKey}`;
    const previousDigest = this.emailLocks.get(lockKey);
    if (previousDigest) {
      const previous = this.invitations.get(previousDigest);
      if (previous) {
        previous.status = "REVOKED";
      }
    }
    const invitation: InvitationRecord = {
      invitationId: input.invitationId,
      tokenDigest: input.tokenDigest,
      emailKey: input.emailKey,
      normalisedEmail: input.normalisedEmail,
      householdId: input.householdId,
      email: input.email,
      role: input.role,
      status: "PENDING",
      inviterUserId: principal.sub,
      createdAt: input.createdAt,
      updatedAt: input.createdAt,
      expiresAt: input.expiresAt,
    };
    this.invitations.set(input.tokenDigest, invitation);
    this.emailLocks.set(lockKey, input.tokenDigest);
    return publicInvitation(invitation);
  }

  async revokeInvitation(principal: Principal, householdId: string, invitationId: string): Promise<void> {
    requireOwner(this, principal.sub, householdId);
    const invitation = [...this.invitations.values()].find((item) =>
      item.householdId === householdId && item.invitationId === invitationId);
    if (!invitation) {
      throw notFound();
    }
    if (invitation.status !== "PENDING") {
      throw conflict("INVITATION_NOT_PENDING", "This invitation is no longer pending.");
    }
    invitation.status = "REVOKED";
    this.emailLocks.delete(`${householdId}:${invitation.emailKey}`);
  }

  async acceptInvitation(principal: Principal, tokenDigest: string, now: string) {
    const invitation = this.invitations.get(tokenDigest);
    if (!invitation || invitation.status !== "PENDING") {
      throw gone();
    }
    if (Date.parse(invitation.expiresAt) <= Date.parse(now)) {
      throw gone();
    }
    if (!principal.emailVerified ||
        principal.email?.trim().toLowerCase() !== invitation.normalisedEmail) {
      throw conflict("INVITATION_EMAIL_MISMATCH", "This invitation is for a different verified email address.");
    }
    const household = this.households.get(invitation.householdId);
    if (!household || household.status !== "ACTIVE") {
      throw notFound();
    }
    const membershipKey = key(principal.sub, invitation.householdId);
    const oldMembership = this.memberships.get(membershipKey);
    if (oldMembership?.status === "ACTIVE") {
      throw conflict("ALREADY_A_MEMBER", "You are already a member of this household.");
    }
    if (this.profiles.get(invitation.inviterUserId)?.status !== "ACTIVE") {
      throw gone();
    }
    invitation.status = "ACCEPTED";
    const membership: StoredMembership = {
      householdId: invitation.householdId,
      userId: principal.sub,
      role: invitation.role,
      status: "ACTIVE",
      joinedAt: now,
      ...(principal.displayName ? { displayName: principal.displayName } : {}),
      ...(principal.email ? { email: principal.email.toLowerCase() } : {}),
    };
    this.memberships.set(membershipKey, membership);
    this.emailLocks.delete(`${invitation.householdId}:${invitation.emailKey}`);
    return { household: { ...household }, membership: publicMembership(membership) };
  }

  async changeMemberRole(
    principal: Principal,
    householdId: string,
    targetUserId: string,
    role: HouseholdRole,
  ): Promise<Membership> {
    requireOwner(this, principal.sub, householdId);
    const target = this.memberships.get(key(targetUserId, householdId));
    if (!target || target.status !== "ACTIVE") {
      throw notFound();
    }
    if (target.role === "OWNER" && role !== "OWNER") {
      this.decrementOwnerCount(householdId);
    }
    if (target.role !== "OWNER" && role === "OWNER") {
      this.ownerCounts.set(householdId, (this.ownerCounts.get(householdId) ?? 0) + 1);
    }
    target.role = role;
    return publicMembership(target);
  }

  async removeMember(principal: Principal, householdId: string, targetUserId: string): Promise<void> {
    requireOwner(this, principal.sub, householdId);
    const target = this.memberships.get(key(targetUserId, householdId));
    if (!target || target.status !== "ACTIVE") {
      throw notFound();
    }
    if (target.role === "OWNER") {
      this.decrementOwnerCount(householdId);
    }
    target.status = "REMOVED";
  }

  async leaveHousehold(principal: Principal, householdId: string): Promise<void> {
    const membership = this.memberships.get(key(principal.sub, householdId));
    if (!membership || membership.status !== "ACTIVE") {
      throw notFound();
    }
    if (membership.role === "OWNER") {
      this.decrementOwnerCount(householdId);
    }
    membership.status = "REMOVED";
  }

  async markHouseholdDeletionPending(
    principal: Principal,
    householdId: string,
    now: string,
  ): Promise<void> {
    requireOwner(this, principal.sub, householdId);
    const household = this.households.get(householdId);
    if (!household || household.status !== "ACTIVE") {
      throw notFound();
    }
    const thirtyDaysMs = 30 * 24 * 60 * 60 * 1000;
    const expiresAt = new Date(Date.parse(now) + thirtyDaysMs).toISOString();
    household.status = "DELETION_PENDING";
    household.deletionRequestedAt = now;
    household.deletionExpiresAt = expiresAt;
    household.deletionRequestedBy = principal.sub;
    household.DeletionExpiryMarker = "PENDING_DELETION";
    household.updatedAt = now;
  }

  async deleteHouseholdImmediately(
    principal: Principal,
    householdId: string,
    now: string,
  ): Promise<void> {
    requireOwner(this, principal.sub, householdId);
    const household = this.households.get(householdId);
    if (!household || household.status !== "ACTIVE") {
      throw notFound();
    }
    household.status = "DELETED";
    household.deletedAt = now;
    household.updatedAt = now;
  }

  async transferOwnership(
    principal: Principal,
    householdId: string,
    targetUserId: string,
    actorNextRole: "OWNER" | "MEMBER",
  ): Promise<OwnershipTransfer> {
    requireOwner(this, principal.sub, householdId);
    const actor = this.memberships.get(key(principal.sub, householdId));
    const target = this.memberships.get(key(targetUserId, householdId));
    if (!actor || actor.status !== "ACTIVE" || !target || target.status !== "ACTIVE") {
      throw notFound();
    }
    if (target.role === "OWNER") {
      throw conflict("TARGET_ALREADY_OWNER", "Choose a member who is not already an Owner.");
    }
    target.role = "OWNER";
    actor.role = actorNextRole;
    if (actorNextRole === "OWNER") {
      this.ownerCounts.set(householdId, (this.ownerCounts.get(householdId) ?? 0) + 1);
    }
    return { targetMembership: publicMembership(target), actorMembership: publicMembership(actor) };
  }

  async findInvitationByDigest(tokenDigest: string): Promise<InvitationRecord | undefined> {
    const invitation = this.invitations.get(tokenDigest);
    return invitation ? { ...invitation } : undefined;
  }

  async getDocument(documentId: string): Promise<DocumentRecord | undefined> {
    const record = this.documents.get(documentId);
    return record ? { ...record } : undefined;
  }

  async tripBelongsToHousehold(householdId: string, tripId: string): Promise<boolean> {
    const trip = this.trips.get(tripId);
    return trip?.householdId === householdId && trip.status === "ACTIVE";
  }

  async createDocument(principal: Principal, input: CreateDocumentInput): Promise<DocumentRecord> {
    requireMemberWrite(this, principal.sub, input.householdId);
    if (input.tripId && !await this.tripBelongsToHousehold(input.householdId, input.tripId)) {
      throw notFound();
    }
    const record: DocumentRecord = {
      documentId: input.documentId,
      householdId: input.householdId,
      ...(input.tripId ? { tripId: input.tripId } : {}),
      fileName: input.fileName,
      contentType: input.contentType,
      sizeBytes: input.sizeBytes,
      status: "PENDING_UPLOAD",
      objectKey: input.objectKey,
      uploadedBy: input.uploadedBy,
      createdAt: input.createdAt,
      updatedAt: input.createdAt,
      uploadExpiresAt: input.uploadExpiresAt,
    };
    this.documents.set(record.documentId, record);
    return { ...record };
  }

  async listDocuments(
    householdId: string,
    tripId: string | undefined,
    limit: number,
    includeUnresolved: boolean,
  ): Promise<Page<DocumentMetadata>> {
    const items = [...this.documents.values()]
      .filter((record) => record.householdId === householdId &&
        (record.status === "AVAILABLE" ||
          (includeUnresolved && (record.status === "PENDING_UPLOAD" || record.status === "DELETE_PENDING"))) &&
        (tripId === undefined || record.tripId === tripId))
      .slice(0, limit)
      .map(publicDocument);
    return { items };
  }

  async markDocumentAvailable(
    principal: Principal,
    householdId: string,
    documentId: string,
    now: string,
    versionId?: string,
  ): Promise<DocumentRecord> {
    requireMemberWrite(this, principal.sub, householdId);
    const record = this.documents.get(documentId);
    if (!record || record.householdId !== householdId) {
      throw notFound();
    }
    if (record.status === "AVAILABLE") {
      return { ...record };
    }
    if (record.status !== "PENDING_UPLOAD" || Date.parse(record.uploadExpiresAt) <= Date.parse(now)) {
      throw conflict("DOCUMENT_COMPLETE_CONFLICT", "The document upload is no longer available.");
    }
    record.status = "AVAILABLE";
    record.updatedAt = now;
    if (versionId) {
      record.versionId = versionId;
    }
    return { ...record };
  }

  async markDocumentDeletePending(
    principal: Principal,
    householdId: string,
    documentId: string,
    now: string,
  ): Promise<DocumentRecord> {
    requireMemberWrite(this, principal.sub, householdId);
    const record = this.documents.get(documentId);
    if (!record || record.householdId !== householdId) {
      throw notFound();
    }
    if (record.status !== "DELETED") {
      record.status = "DELETE_PENDING";
      record.updatedAt = now;
    }
    return { ...record };
  }

  async markDocumentDeleted(documentId: string, now: string): Promise<void> {
    const record = this.documents.get(documentId);
    if (!record) {
      throw notFound();
    }
    record.status = "DELETED";
    record.updatedAt = now;
  }

  private decrementOwnerCount(householdId: string): void {
    const current = this.ownerCounts.get(householdId) ?? 0;
    if (current < 2) {
      throw conflict("LAST_OWNER", "The household must keep at least one Owner.");
    }
    this.ownerCounts.set(householdId, current - 1);
  }
}

function requireOwner(repository: MemoryRepository, userId: string, householdId: string): void {
  const membership = repository.memberships.get(key(userId, householdId));
  const household = repository.households.get(householdId);
  if (!membership || membership.status !== "ACTIVE" || !household || household.status !== "ACTIVE") {
    throw notFound();
  }
  if (membership.role !== "OWNER") {
    throw conflict("FORBIDDEN", "You do not have permission to perform this action.");
  }
}

function publicMembership(value: StoredMembership): Membership {
  const membership: Membership = { ...value };
  delete (membership as Partial<StoredMembership>).email;
  return membership;
}

function publicInvitation(value: InvitationRecord): Invitation {
  return {
    invitationId: value.invitationId,
    householdId: value.householdId,
    email: value.email,
    role: value.role,
    status: "PENDING",
    expiresAt: value.expiresAt,
  };
}

function key(userId: string, householdId: string): string {
  return `${userId}:${householdId}`;
}

function requireMemberWrite(repository: MemoryRepository, userId: string, householdId: string): void {
  const membership = repository.memberships.get(key(userId, householdId));
  const household = repository.households.get(householdId);
  if (!membership || membership.status !== "ACTIVE" || !household || household.status !== "ACTIVE") {
    throw notFound();
  }
  if (membership.role === "VIEWER") {
    throw conflict("FORBIDDEN", "You do not have permission to perform this action.");
  }
}

function publicDocument(record: DocumentRecord): DocumentMetadata {
  return {
    documentId: record.documentId,
    householdId: record.householdId,
    ...(record.tripId ? { tripId: record.tripId } : {}),
    fileName: record.fileName,
    contentType: record.contentType,
    sizeBytes: record.sizeBytes,
    status: record.status,
    uploadedBy: record.uploadedBy,
    createdAt: record.createdAt,
    updatedAt: record.updatedAt,
  };
}
