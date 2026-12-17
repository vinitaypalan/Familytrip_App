import { createHash, createHmac, randomBytes, randomUUID } from "node:crypto";
import { badRequest, conflict, forbidden, gone, notFound, serviceUnavailable } from "./errors.js";
import type { HouseholdRepository, EmailKeyProvider, InvitationMailer } from "./repository.js";
import type {
  Household,
  HouseholdRole,
  HouseholdWithMembership,
  Invitation,
  Membership,
  OwnershipTransfer,
  Principal,
  UserProfile,
} from "./types.js";
import {
  normaliseEmail,
  parseActorNextRole,
  parseInvitationRole,
  parseName,
  parseRole,
  requireVerifiedEmail,
} from "./validation.js";

const INVITATION_LIFETIME_MS = 7 * 24 * 60 * 60 * 1000;

export interface HouseholdServiceConfig {
  publicBaseUrl: string;
}

export class HouseholdService {
  constructor(
    private readonly repository: HouseholdRepository,
    private readonly emailKeyProvider: EmailKeyProvider,
    private readonly mailer: InvitationMailer,
    private readonly config: HouseholdServiceConfig,
    private readonly now: () => Date = () => new Date(),
  ) {}

  async getProfile(principal: Principal): Promise<UserProfile> {
    await this.requireActiveProfile(principal);
    return {
      userId: principal.sub,
      ...(principal.displayName ? { displayName: principal.displayName } : {}),
      ...(principal.email ? { email: principal.email } : {}),
    };
  }

  async listHouseholds(principal: Principal, limit: number, cursor?: string) {
    await this.requireActiveProfile(principal);
    return this.repository.listHouseholds(principal, limit, cursor);
  }

  async createHousehold(principal: Principal, rawName: unknown): Promise<HouseholdWithMembership> {
    await this.requireActiveProfile(principal);
    requireVerifiedEmail(principal);
    const name = parseName(rawName);
    return this.repository.createHousehold(
      principal,
      randomUUID(),
      name,
      this.now().toISOString(),
    );
  }

  async getHousehold(principal: Principal, householdId: string): Promise<Household> {
    await this.authoriseHousehold(principal, householdId);
    const household = await this.repository.getHousehold(householdId);
    if (!household || household.status !== "ACTIVE") {
      throw notFound();
    }
    return household;
  }

  async renameHousehold(principal: Principal, householdId: string, rawName: unknown): Promise<Household> {
    await this.authoriseHousehold(principal, householdId, "OWNER");
    return this.repository.renameHousehold(
      principal,
      householdId,
      parseName(rawName),
      this.now().toISOString(),
    );
  }

  async listMembers(principal: Principal, householdId: string, limit: number, cursor?: string) {
    await this.authoriseHousehold(principal, householdId);
    return this.repository.listMembers(householdId, limit, cursor);
  }

  async listInvitations(principal: Principal, householdId: string, limit: number, cursor?: string) {
    await this.authoriseHousehold(principal, householdId, "OWNER");
    return this.repository.listInvitations(householdId, limit, cursor);
  }

  async invite(
    principal: Principal,
    householdId: string,
    rawEmail: unknown,
    rawRole: unknown,
  ): Promise<Invitation> {
    await this.authoriseHousehold(principal, householdId, "OWNER");
    if (typeof rawEmail !== "string") {
      throw badRequest("Check the email address.", { email: "Enter a valid email address." });
    }
    const email = normaliseEmail(rawEmail);
    const role = parseInvitationRole(rawRole);
    const token = randomBytes(32).toString("base64url");
    const tokenDigest = createHash("sha256").update(token).digest("hex");
    const emailKey = createHmac("sha256", await this.emailKeyProvider.getSecret())
      .update(email)
      .digest("hex");
    const now = this.now();
    const invitation = await this.repository.createInvitation(principal, {
      invitationId: randomUUID(),
      tokenDigest,
      emailKey,
      normalisedEmail: email,
      householdId,
      email,
      role,
      inviterUserId: principal.sub,
      createdAt: now.toISOString(),
      expiresAt: new Date(now.getTime() + INVITATION_LIFETIME_MS).toISOString(),
    });
    const household = await this.repository.getHousehold(householdId);
    if (!household || household.status !== "ACTIVE") {
      await this.repository.revokeInvitation(
        principal,
        householdId,
        invitation.invitationId,
        this.now().toISOString(),
        tokenDigest,
      );
      throw notFound();
    }
    const baseUrl = this.config.publicBaseUrl.replace(/\/+$/, "");
    const invitationUrl = `${baseUrl}/invitations/accept#token=${token}`;
    try {
      await this.mailer.sendInvitation(email, household.name, invitationUrl);
    } catch {
      await this.repository.revokeInvitation(
        principal,
        householdId,
        invitation.invitationId,
        this.now().toISOString(),
        tokenDigest,
      );
      throw serviceUnavailable("INVITATION_DELIVERY_FAILED", "The invitation could not be sent. Please try again.");
    }
    return invitation;
  }

  async revokeInvitation(principal: Principal, householdId: string, invitationId: string): Promise<void> {
    await this.authoriseHousehold(principal, householdId, "OWNER");
    await this.repository.revokeInvitation(principal, householdId, invitationId, this.now().toISOString());
  }

  async acceptInvitation(principal: Principal, rawToken: string) {
    await this.requireActiveProfile(principal);
    const email = requireVerifiedEmail(principal);
    const tokenDigest = createHash("sha256").update(rawToken).digest("hex");
    const invitation = await this.repository.findInvitationByDigest(tokenDigest);
    if (!invitation) {
      throw notFound();
    }
    if (invitation.status !== "PENDING" || Date.parse(invitation.expiresAt) <= this.now().getTime()) {
      throw gone();
    }
    if (invitation.normalisedEmail !== email) {
      throw forbidden("This invitation is for a different verified email address.");
    }
    return this.repository.acceptInvitation(principal, tokenDigest, this.now().toISOString());
  }

  async changeMemberRole(
    principal: Principal,
    householdId: string,
    targetUserId: string,
    rawRole: unknown,
  ): Promise<Membership> {
    await this.authoriseHousehold(principal, householdId, "OWNER");
    if (targetUserId === principal.sub) {
      throw conflict("SELF_ROLE_CHANGE_USE_TRANSFER", "Use ownership transfer to change your own role.");
    }
    const role = parseRole(rawRole);
    return this.repository.changeMemberRole(
      principal,
      householdId,
      targetUserId,
      role,
      this.now().toISOString(),
    );
  }

  async removeMember(principal: Principal, householdId: string, targetUserId: string): Promise<void> {
    await this.authoriseHousehold(principal, householdId, "OWNER");
    if (targetUserId === principal.sub) {
      throw conflict("SELF_REMOVAL_USE_LEAVE", "Use the leave-household action to remove yourself.");
    }
    await this.repository.removeMember(principal, householdId, targetUserId, this.now().toISOString());
  }

  async leaveHousehold(principal: Principal, householdId: string): Promise<void> {
    await this.authoriseHousehold(principal, householdId);
    await this.repository.leaveHousehold(principal, householdId, this.now().toISOString());
  }

  async deleteHousehold(
    principal: Principal,
    householdId: string,
    householdName: string,
  ): Promise<{ householdId: string; deletionRequestedAt: string; deletionExpiresAt: string; message: string }> {
    await this.authoriseHousehold(principal, householdId, "OWNER");
    const household = await this.repository.getHousehold(householdId);
    if (!household || household.status !== "ACTIVE") {
      throw notFound();
    }
    if (household.name !== householdName) {
      throw badRequest("Household name does not match", { householdName: "The name you entered does not match." });
    }
    
    const now = this.now();
    const deletionRequestedAt = now.toISOString();
    const thirtyDaysMs = 30 * 24 * 60 * 60 * 1000;
    const deletionExpiresAt = new Date(now.getTime() + thirtyDaysMs).toISOString();
    
    try {
      await this.repository.markHouseholdDeletionPending(principal, householdId, deletionRequestedAt);
    } catch (issue) {
      if (issue instanceof Error && "code" in issue && issue.code === "DELETION_CONFLICT") {
        throw issue;
      }
      throw issue;
    }
    
    return {
      householdId,
      deletionRequestedAt,
      deletionExpiresAt,
      message: "Deletion requested. The household will be permanently deleted after 30 days unless you cancel.",
    };
  }

  async transferOwnership(
    principal: Principal,
    householdId: string,
    targetUserId: string,
    rawActorNextRole: unknown,
  ): Promise<OwnershipTransfer> {
    await this.authoriseHousehold(principal, householdId, "OWNER");
    if (targetUserId === principal.sub) {
      throw conflict("INVALID_TRANSFER_TARGET", "Choose another active household member.");
    }
    const actorNextRole = parseActorNextRole(rawActorNextRole);
    return this.repository.transferOwnership(
      principal,
      householdId,
      targetUserId,
      actorNextRole,
      this.now().toISOString(),
    );
  }

  private async requireActiveProfile(principal: Principal): Promise<void> {
    const profile = await this.repository.ensureProfile(principal);
    if (profile.status !== "ACTIVE") {
      throw forbidden("This account is not active.");
    }
  }

  async authoriseHousehold(
    principal: Principal,
    householdId: string,
    requiredRole?: HouseholdRole,
  ): Promise<Membership> {
    await this.requireActiveProfile(principal);
    const [membership, household] = await Promise.all([
      this.repository.getMembership(principal.sub, householdId),
      this.repository.getHousehold(householdId),
    ]);
    if (!membership || membership.status !== "ACTIVE" || !household || household.status !== "ACTIVE") {
      throw notFound();
    }
    if (requiredRole === "OWNER" && membership.role !== "OWNER") {
      throw forbidden();
    }
    return membership;
  }
}

