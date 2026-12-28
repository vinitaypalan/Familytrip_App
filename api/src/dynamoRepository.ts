import {
  DynamoDBDocumentClient,
  GetCommand,
  PutCommand,
  QueryCommand,
  TransactWriteCommand,
  UpdateCommand,
  type QueryCommandInput,
  type TransactWriteCommandInput,
} from "@aws-sdk/lib-dynamodb";
import { badRequest, conflict, gone, notFound, serviceUnavailable } from "./errors.js";
import type { HouseholdRepository } from "./repository.js";
import { normaliseEmail } from "./validation.js";
import type {
  CreateInvitationInput,
  CreateDocumentInput,
  CreatePendingMembershipInput,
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
  PendingMembership,
  Principal,
  UserProfile,
} from "./types.js";

type Item = Record<string, unknown> & { PK: string; SK: string };

const PROFILE_SK = "PROFILE";
const HOUSEHOLD_META_SK = "META";
const ACTIVE = "ACTIVE";

export class DynamoHouseholdRepository implements HouseholdRepository {
  constructor(
    private readonly client: DynamoDBDocumentClient,
    private readonly tableName: string,
    private readonly now: () => Date = () => new Date(),
  ) {}

  async ensureProfile(principal: Principal): Promise<UserProfile & {
    status: "ACTIVE" | "DELETION_PENDING" | "DELETED";
  }> {
    const key = { PK: userPk(principal.sub), SK: PROFILE_SK };
    const existing = await this.get(key.PK, key.SK);
    if (existing) {
      return profileFromItem(existing);
    }

    const item: Item = {
      ...key,
      entityType: "USER_PROFILE",
      status: ACTIVE,
      createdAt: this.now().toISOString(),
      updatedAt: this.now().toISOString(),
      ...(principal.displayName ? { displayName: principal.displayName } : {}),
    };
    try {
      await this.client.send(new PutCommand({
        TableName: this.tableName,
        Item: item,
        ConditionExpression: "attribute_not_exists(PK)",
      }));
      return profileFromItem(item);
    } catch (issue) {
      if (!isConditionalFailure(issue)) {
        throw issue;
      }
      const raced = await this.get(key.PK, key.SK);
      if (!raced) {
        throw serviceUnavailable();
      }
      return profileFromItem(raced);
    }
  }

  async listHouseholds(principal: Principal, limit: number, cursor?: string): Promise<Page<HouseholdWithMembership>> {
    const query = await this.query({
      KeyConditionExpression: "PK = :pk AND begins_with(SK, :sk)",
      ExpressionAttributeValues: { ":pk": userPk(principal.sub), ":sk": "HOUSEHOLD#" },
      ConsistentRead: true,
      Limit: limit,
      ...(cursor ? { ExclusiveStartKey: decodeCursor(cursor, userPk(principal.sub), "HOUSEHOLD#") } : {}),
    });
    const memberships = (query.Items ?? []).filter((item) => item.status === ACTIVE);
    const results: HouseholdWithMembership[] = [];
    for (const membershipItem of memberships) {
      const householdId = stringValue(membershipItem.householdId);
      if (!householdId) {
        continue;
      }
      const householdItem = await this.get(householdPk(householdId), HOUSEHOLD_META_SK);
      if (!householdItem || householdItem.status !== ACTIVE) {
        continue;
      }
      results.push({
        household: householdFromItem(householdItem),
        membership: membershipFromItem(membershipItem as Item),
      });
    }
    return {
      items: results,
      ...(query.LastEvaluatedKey ? { nextCursor: encodeCursor(query.LastEvaluatedKey) } : {}),
    };
  }

  async createHousehold(
    principal: Principal,
    householdId: string,
    name: string,
    now: string,
  ): Promise<HouseholdWithMembership> {
    const household: Item = {
      PK: householdPk(householdId),
      SK: HOUSEHOLD_META_SK,
      entityType: "HOUSEHOLD",
      householdId,
      name,
      status: ACTIVE,
      createdAt: now,
      updatedAt: now,
      createdBy: principal.sub,
    };
    const membership = membershipItem(principal, householdId, "OWNER", now);
    const ownerCount: Item = {
      PK: householdPk(householdId),
      SK: "OWNERCOUNT",
      entityType: "OWNER_COUNT",
      ownerCount: 1,
      version: 1,
      updatedAt: now,
    };
    await this.transact([
      {
        ConditionCheck: {
          TableName: this.tableName,
          Key: { PK: userPk(principal.sub), SK: PROFILE_SK },
          ConditionExpression: "#status = :active",
          ExpressionAttributeNames: { "#status": "status" },
          ExpressionAttributeValues: { ":active": ACTIVE },
        },
      },
      putIfAbsent(this.tableName, household),
      putIfAbsent(this.tableName, ownerCount),
      putIfAbsent(this.tableName, membership),
    ], "HOUSEHOLD_CREATE_CONFLICT");
    return {
      household: householdFromItem(household),
      membership: membershipFromItem(membership),
    };
  }

  async getHousehold(householdId: string): Promise<Household | undefined> {
    const item = await this.get(householdPk(householdId), HOUSEHOLD_META_SK);
    return item ? householdFromItem(item) : undefined;
  }

  async getMembership(userId: string, householdId: string): Promise<Membership | undefined> {
    const item = await this.get(userPk(userId), membershipSk(householdId));
    return item ? membershipFromItem(item) : undefined;
  }

  async renameHousehold(principal: Principal, householdId: string, name: string, now: string): Promise<Household> {
    await this.transact([
      ownerCondition(this.tableName, principal.sub, householdId),
      profileActiveCondition(this.tableName, principal.sub),
      {
        Update: {
          TableName: this.tableName,
          Key: { PK: householdPk(householdId), SK: HOUSEHOLD_META_SK },
          UpdateExpression: "SET #name = :name, updatedAt = :now",
          ConditionExpression: "#status = :active",
          ExpressionAttributeNames: { "#name": "name", "#status": "status" },
          ExpressionAttributeValues: { ":name": name, ":now": now, ":active": ACTIVE },
        },
      },
    ], "HOUSEHOLD_UPDATE_CONFLICT");
    const updated = await this.getHousehold(householdId);
    if (!updated) {
      throw notFound();
    }
    return updated;
  }

  async listMembers(householdId: string, limit: number, cursor?: string): Promise<Page<Membership>> {
    const result = await this.queryIndex(
      householdId,
      "MEMBER#",
      limit,
      cursor,
    );
    const members = await this.hydrate(result.Items ?? []);
    return {
      items: members
        .filter((item) => item.status === ACTIVE && item.entityType === "MEMBERSHIP")
        .map(membershipFromItem),
      ...(result.LastEvaluatedKey ? { nextCursor: encodeCursor(result.LastEvaluatedKey) } : {}),
    };
  }

  async listInvitations(householdId: string, limit: number, cursor?: string): Promise<Page<Invitation>> {
    const result = await this.queryIndex(householdId, "INVITE#", limit, cursor);
    const now = this.now().getTime();
    const invitations = await this.hydrate(result.Items ?? []);
    return {
      items: invitations
        .filter((item) => item.status === "PENDING" && epoch(item.expiresAt) > now)
        .map(invitationFromItem),
      ...(result.LastEvaluatedKey ? { nextCursor: encodeCursor(result.LastEvaluatedKey) } : {}),
    };
  }

  async createInvitation(principal: Principal, input: CreateInvitationInput): Promise<Invitation> {
    let memberCursor: string | undefined;
    do {
      const memberRows = await this.queryIndex(input.householdId, "MEMBER#", 100, memberCursor);
      const members = await this.hydrate(memberRows.Items ?? []);
      if (members.some((item) => item.status === ACTIVE && normalisedStoredEmail(item.email) === input.normalisedEmail)) {
        throw conflict("ALREADY_A_MEMBER", "This person is already a household member.");
      }
      memberCursor = memberRows.LastEvaluatedKey ? encodeCursor(memberRows.LastEvaluatedKey) : undefined;
    } while (memberCursor);

    const lockKey = {
      PK: householdPk(input.householdId),
      SK: `INVITEEMAIL#${input.emailKey}`,
    };
    const existingLock = await this.get(lockKey.PK, lockKey.SK);
    const previousDigest = stringValue(existingLock?.invitationDigest);
    const previousInvitation = previousDigest
      ? await this.get(invitationPk(previousDigest), "META")
      : undefined;
    const invitation = invitationItem(input);
    const items: TransactWriteCommandInput["TransactItems"] = [
      ownerCondition(this.tableName, principal.sub, input.householdId),
      householdActiveCondition(this.tableName, input.householdId),
      profileActiveCondition(this.tableName, principal.sub),
      putIfAbsent(this.tableName, invitation),
    ];
    if (existingLock && previousDigest) {
      if (previousInvitation?.status === "PENDING") {
        items.push({
          Update: {
            TableName: this.tableName,
            Key: { PK: invitationPk(previousDigest), SK: "META" },
            UpdateExpression: "SET #status = :revoked, updatedAt = :now, ttlAt = :ttl REMOVE GSI1PK, GSI1SK, GSI2PK, GSI2SK",
            ConditionExpression: "#status = :pending AND householdId = :householdId",
            ExpressionAttributeNames: { "#status": "status" },
            ExpressionAttributeValues: {
              ":revoked": "REVOKED",
              ":pending": "PENDING",
              ":now": input.createdAt,
              ":ttl": Math.floor(Date.parse(input.createdAt) / 1000) + 30 * 24 * 60 * 60,
              ":householdId": input.householdId,
            },
          },
        });
      }
      items.push({
        Update: {
          TableName: this.tableName,
          Key: lockKey,
          UpdateExpression: "SET invitationDigest = :digest, invitationId = :invitationId, updatedAt = :now",
          ConditionExpression: "invitationDigest = :previousDigest",
          ExpressionAttributeValues: {
            ":digest": input.tokenDigest,
            ":invitationId": input.invitationId,
            ":now": input.createdAt,
            ":previousDigest": previousDigest,
          },
        },
      });
    } else {
      items.push(putIfAbsent(this.tableName, {
        ...lockKey,
        entityType: "INVITATION_EMAIL_LOCK",
        invitationDigest: input.tokenDigest,
        invitationId: input.invitationId,
        updatedAt: input.createdAt,
      }));
    }
    try {
      await this.client.send(new TransactWriteCommand({ TransactItems: items }));
    } catch (issue) {
      if (isTransactionConflict(issue)) {
        throw conflict("INVITATION_CONFLICT", "A pending invitation already exists or household state changed.");
      }
      throw issue;
    }
    return invitationFromItem(invitation);
  }

  async revokeInvitation(
    principal: Principal,
    householdId: string,
    invitationId: string,
    now: string,
    tokenDigest?: string,
  ): Promise<void> {
    let record: Item | undefined;
    if (tokenDigest) {
      record = await this.get(invitationPk(tokenDigest), "META");
    } else {
      const indexResult = await this.query({
        IndexName: "HouseholdResourceIndex",
        KeyConditionExpression: "GSI1PK = :pk AND GSI1SK = :sk",
        ExpressionAttributeValues: { ":pk": householdPk(householdId), ":sk": `INVITE#${invitationId}` },
        Limit: 1,
      });
      const indexKey = indexResult.Items?.[0];
      if (indexKey) {
        record = await this.get(stringValue(indexKey.PK) ?? "", stringValue(indexKey.SK) ?? "");
      }
    }
    if (!record || record.householdId !== householdId || record.invitationId !== invitationId) {
      throw notFound();
    }
    if (record.status !== "PENDING") {
      throw conflict("INVITATION_NOT_PENDING", "This invitation is no longer pending.");
    }
    const digest = stringValue(record.tokenDigest);
    const emailKey = stringValue(record.emailKey);
    const items: NonNullable<TransactWriteCommandInput["TransactItems"]> = [
      ownerCondition(this.tableName, principal.sub, householdId),
      profileActiveCondition(this.tableName, principal.sub),
      householdActiveCondition(this.tableName, householdId),
      {
        Update: {
          TableName: this.tableName,
          Key: { PK: stringValue(record.PK), SK: "META" },
          UpdateExpression: "SET #status = :revoked, updatedAt = :now, ttlAt = :ttl REMOVE GSI1PK, GSI1SK, GSI2PK, GSI2SK",
          ConditionExpression: "#status = :pending AND householdId = :householdId",
          ExpressionAttributeNames: { "#status": "status" },
          ExpressionAttributeValues: {
            ":revoked": "REVOKED",
            ":pending": "PENDING",
            ":now": now,
            ":ttl": Math.floor(Date.parse(now) / 1000) + 30 * 24 * 60 * 60,
            ":householdId": householdId,
          },
        },
      },
    ];
    if (digest && emailKey) {
      items.push({
        Delete: {
          TableName: this.tableName,
          Key: { PK: householdPk(householdId), SK: `INVITEEMAIL#${emailKey}` },
          ConditionExpression: "invitationDigest = :digest",
          ExpressionAttributeValues: { ":digest": digest },
        },
      });
    }
    await this.transact(items, "INVITATION_REVOKE_CONFLICT");
  }

  async findInvitationByDigest(tokenDigest: string): Promise<InvitationRecord | undefined> {
    const item = await this.get(invitationPk(tokenDigest), "META");
    return item ? invitationRecordFromItem(item) : undefined;
  }

  async acceptInvitation(
    principal: Principal,
    tokenDigest: string,
    now: string,
  ): Promise<{ household: Household; membership: Membership }> {
    const record = await this.findInvitationByDigest(tokenDigest);
    if (!record) {
      throw notFound();
    }
    if (record.status !== "PENDING" || Date.parse(record.expiresAt) <= Date.parse(now)) {
      throw gone();
    }
    const accountEmail = normalisedStoredEmail(principal.email);
    if (!accountEmail || accountEmail !== record.normalisedEmail || !principal.emailVerified) {
      throw conflict("INVITATION_EMAIL_MISMATCH", "This invitation is for a different verified email address.");
    }
    const household = await this.getHousehold(record.householdId);
    if (!household || household.status !== ACTIVE) {
      throw notFound();
    }
    const currentMembership = await this.getMembership(principal.sub, record.householdId);
    if (currentMembership?.status === ACTIVE) {
      throw conflict("ALREADY_A_MEMBER", "You are already a member of this household.");
    }
    const inviterProfile = await this.get(userPk(record.inviterUserId), PROFILE_SK);
    if (!inviterProfile || inviterProfile.status !== ACTIVE) {
      throw gone();
    }
    const profileCondition = profileActiveCondition(this.tableName, principal.sub);
    const invitationUpdate = {
      Update: {
        TableName: this.tableName,
        Key: { PK: invitationPk(tokenDigest), SK: "META" },
        UpdateExpression: "SET #status = :accepted, acceptedBy = :userId, updatedAt = :now, ttlAt = :ttl REMOVE GSI1PK, GSI1SK, GSI2PK, GSI2SK",
        ConditionExpression: "#status = :pending AND expiresAt > :now AND normalisedEmail = :email AND householdId = :householdId",
        ExpressionAttributeNames: { "#status": "status" },
        ExpressionAttributeValues: {
          ":accepted": "ACCEPTED",
          ":pending": "PENDING",
          ":userId": principal.sub,
          ":now": now,
          ":ttl": Math.floor(Date.parse(now) / 1000) + 30 * 24 * 60 * 60,
          ":email": accountEmail,
          ":householdId": record.householdId,
        },
      },
    };
    const membership = membershipItem(principal, record.householdId, record.role, now);
    const membershipWrite = currentMembership
      ? {
          Update: {
            TableName: this.tableName,
            Key: { PK: userPk(principal.sub), SK: membershipSk(record.householdId) },
            UpdateExpression: "SET #role = :role, #status = :active, joinedAt = :now, updatedAt = :now, GSI1PK = :gsi1pk, GSI1SK = :gsi1sk, displayName = :displayName, email = :email",
            ConditionExpression: "#status = :removed",
            ExpressionAttributeNames: { "#role": "role", "#status": "status" },
            ExpressionAttributeValues: {
              ":role": record.role,
              ":active": ACTIVE,
              ":removed": "REMOVED",
              ":now": now,
              ":gsi1pk": membership.GSI1PK,
              ":gsi1sk": membership.GSI1SK,
              ":displayName": principal.displayName ?? "",
              ":email": accountEmail,
            },
          },
        }
      : putIfAbsent(this.tableName, membership);
    const lockKey = record.emailKey
      ? { PK: householdPk(record.householdId), SK: `INVITEEMAIL#${record.emailKey}` }
      : undefined;
    const actions: NonNullable<TransactWriteCommandInput["TransactItems"]> = [
      profileCondition,
      householdActiveCondition(this.tableName, record.householdId),
      invitationUpdate,
      membershipWrite,
    ];
    if (record.inviterUserId !== principal.sub) {
      actions.push(profileActiveCondition(this.tableName, record.inviterUserId));
    }
    if (lockKey) {
      actions.push({
        Delete: {
          TableName: this.tableName,
          Key: lockKey,
          ConditionExpression: "invitationDigest = :digest",
          ExpressionAttributeValues: { ":digest": tokenDigest },
        },
      });
    }
    await this.transact(actions, "INVITATION_ACCEPT_CONFLICT");
    return {
      household,
      membership: membershipFromItem(membership),
    };
  }

  async changeMemberRole(
    principal: Principal,
    householdId: string,
    targetUserId: string,
    role: HouseholdRole,
    now: string,
  ): Promise<Membership> {
    const target = await this.getMembership(targetUserId, householdId);
    if (!target || target.status !== ACTIVE) {
      throw notFound();
    }
    if (target.role === role) {
      return target;
    }
    const actions: NonNullable<TransactWriteCommandInput["TransactItems"]> = [
      ownerCondition(this.tableName, principal.sub, householdId),
      profileActiveCondition(this.tableName, principal.sub),
      householdActiveCondition(this.tableName, householdId),
      membershipRoleUpdate(this.tableName, targetUserId, householdId, role, target.role, now),
    ];
    if (role === "OWNER") {
      actions.push(profileActiveCondition(this.tableName, targetUserId));
    }
    const delta = ownerDelta(target.role, role);
    if (delta !== 0) {
      actions.push(ownerCountUpdate(this.tableName, householdId, delta, now));
    }
    try {
      await this.client.send(new TransactWriteCommand({ TransactItems: actions }));
    } catch (issue) {
      if (delta === -1 && isTransactionConflict(issue) && await this.getOwnerCount(householdId) < 2) {
        throw conflict("LAST_OWNER", "The household must keep at least one Owner.");
      }
      if (isTransactionConflict(issue)) {
        throw conflict("MEMBERSHIP_CONFLICT", "Membership changed. Refresh and try again.");
      }
      throw issue;
    }
    const updated = await this.getMembership(targetUserId, householdId);
    if (!updated) {
      throw serviceUnavailable();
    }
    return updated;
  }

  async removeMember(principal: Principal, householdId: string, targetUserId: string, now: string): Promise<void> {
    const target = await this.getMembership(targetUserId, householdId);
    if (!target || target.status !== ACTIVE) {
      throw notFound();
    }
    const actions: NonNullable<TransactWriteCommandInput["TransactItems"]> = [
      ownerCondition(this.tableName, principal.sub, householdId),
      profileActiveCondition(this.tableName, principal.sub),
      householdActiveCondition(this.tableName, householdId),
      membershipRemoval(this.tableName, targetUserId, householdId, target.role, now),
    ];
    if (target.role === "OWNER") {
      actions.push(ownerCountUpdate(this.tableName, householdId, -1, now));
    }
    try {
      await this.client.send(new TransactWriteCommand({ TransactItems: actions }));
    } catch (issue) {
      if (target.role === "OWNER" && isTransactionConflict(issue) && await this.getOwnerCount(householdId) < 2) {
        throw conflict("LAST_OWNER", "The household must keep at least one Owner.");
      }
      if (isTransactionConflict(issue)) {
        throw conflict("MEMBERSHIP_CONFLICT", "Membership changed. Refresh and try again.");
      }
      throw issue;
    }
  }

  async leaveHousehold(principal: Principal, householdId: string, now: string): Promise<void> {
    const membership = await this.getMembership(principal.sub, householdId);
    if (!membership || membership.status !== ACTIVE) {
      throw notFound();
    }
    const actions: NonNullable<TransactWriteCommandInput["TransactItems"]> = [
      {
        ConditionCheck: {
          TableName: this.tableName,
          Key: { PK: userPk(principal.sub), SK: PROFILE_SK },
          ConditionExpression: "#status = :active",
          ExpressionAttributeNames: { "#status": "status" },
          ExpressionAttributeValues: { ":active": ACTIVE },
        },
      },
      householdActiveCondition(this.tableName, householdId),
      membershipRemoval(this.tableName, principal.sub, householdId, membership.role, now),
    ];
    if (membership.role === "OWNER") {
      actions.push(ownerCountUpdate(this.tableName, householdId, -1, now));
    }
    try {
      await this.client.send(new TransactWriteCommand({ TransactItems: actions }));
    } catch (issue) {
      if (membership.role === "OWNER" && isTransactionConflict(issue) && await this.getOwnerCount(householdId) < 2) {
        throw conflict("LAST_OWNER", "Transfer ownership before leaving this household.");
      }
      if (isTransactionConflict(issue)) {
        throw conflict("MEMBERSHIP_CONFLICT", "Membership changed. Refresh and try again.");
      }
      throw issue;
    }
  }

  async markHouseholdDeletionPending(
    principal: Principal,
    householdId: string,
    now: string,
  ): Promise<void> {
    const thirtyDaysMs = 30 * 24 * 60 * 60 * 1000;
    const expiresAt = new Date(Date.parse(now) + thirtyDaysMs).toISOString();
    const pk = householdPk(householdId);
    const sk = HOUSEHOLD_META_SK;

    try {
      await this.transact([
        {
          Update: {
            TableName: this.tableName,
            Key: { PK: pk, SK: sk },
            UpdateExpression: `
              SET #status = :deletionPending,
                  #deletionRequestedAt = :now,
                  #deletionExpiresAt = :expiresAt,
                  #deletionRequestedBy = :sub,
                  #DeletionExpiryMarker = :marker,
                  #updatedAt = :now
            `,
            ConditionExpression: "attribute_exists(#pk) AND #status = :activeStatus",
            ExpressionAttributeNames: {
              "#pk": "PK",
              "#status": "status",
              "#deletionRequestedAt": "deletionRequestedAt",
              "#deletionExpiresAt": "deletionExpiresAt",
              "#deletionRequestedBy": "deletionRequestedBy",
              "#DeletionExpiryMarker": "DeletionExpiryMarker",
              "#updatedAt": "updatedAt",
            },
            ExpressionAttributeValues: {
              ":deletionPending": "DELETION_PENDING",
              ":now": now,
              ":expiresAt": expiresAt,
              ":sub": principal.sub,
              ":marker": "PENDING_DELETION",
              ":activeStatus": ACTIVE,
            },
          },
        },
      ], "DELETION_MARKING_CONFLICT");
    } catch (issue) {
      if (isConditionalFailure(issue)) {
        // Household is not ACTIVE (already deleted, or state changed)
        throw conflict("DELETION_CONFLICT", "The household state changed. Please try again.");
      }
      throw issue;
    }
  }

  async deleteHouseholdImmediately(
    principal: Principal,
    householdId: string,
    now: string,
  ): Promise<void> {
    const pk = householdPk(householdId);
    const sk = HOUSEHOLD_META_SK;

    try {
      await this.transact([
        {
          Update: {
            TableName: this.tableName,
            Key: { PK: pk, SK: sk },
            UpdateExpression: `
              SET #status = :deleted,
                  #deletedAt = :now,
                  #updatedAt = :now
            `,
            ConditionExpression: "attribute_exists(#pk) AND #status = :activeStatus",
            ExpressionAttributeNames: {
              "#pk": "PK",
              "#status": "status",
              "#deletedAt": "deletedAt",
              "#updatedAt": "updatedAt",
            },
            ExpressionAttributeValues: {
              ":deleted": "DELETED",
              ":now": now,
              ":activeStatus": ACTIVE,
            },
          },
        },
      ], "DELETION_CONFLICT");
    } catch (issue) {
      if (isConditionalFailure(issue)) {
        // Household is not ACTIVE (already deleted, or state changed)
        throw conflict("DELETION_CONFLICT", "The household state changed. Please try again.");
      }
      throw issue;
    }
  }

  async transferOwnership(
    principal: Principal,
    householdId: string,
    targetUserId: string,
    actorNextRole: "OWNER" | "MEMBER",
    now: string,
  ): Promise<OwnershipTransfer> {
    const [actor, target] = await Promise.all([
      this.getMembership(principal.sub, householdId),
      this.getMembership(targetUserId, householdId),
    ]);
    if (!actor || actor.status !== ACTIVE || actor.role !== "OWNER" || !target || target.status !== ACTIVE) {
      throw notFound();
    }
    if (target.role === "OWNER") {
      throw conflict("TARGET_ALREADY_OWNER", "Choose a member who is not already an Owner.");
    }
    const actions: NonNullable<TransactWriteCommandInput["TransactItems"]> = [
      profileActiveCondition(this.tableName, principal.sub),
      profileActiveCondition(this.tableName, targetUserId),
      householdActiveCondition(this.tableName, householdId),
      membershipRoleUpdate(this.tableName, targetUserId, householdId, "OWNER", target.role, now),
      membershipRoleUpdate(this.tableName, principal.sub, householdId, actorNextRole, "OWNER", now),
    ];
    if (actorNextRole === "OWNER") {
      actions.push(ownerCountUpdate(this.tableName, householdId, 1, now));
    } else {
      actions.push({
        ConditionCheck: {
          TableName: this.tableName,
          Key: { PK: householdPk(householdId), SK: "OWNERCOUNT" },
          ConditionExpression: "ownerCount >= :one",
          ExpressionAttributeValues: { ":one": 1 },
        },
      });
    }
    await this.transact(actions, "OWNERSHIP_TRANSFER_CONFLICT");
    const [targetMembership, actorMembership] = await Promise.all([
      this.getMembership(targetUserId, householdId),
      this.getMembership(principal.sub, householdId),
    ]);
    if (!targetMembership || !actorMembership) {
      throw serviceUnavailable();
    }
    return { targetMembership, actorMembership };
  }

  async getDocument(documentId: string): Promise<DocumentRecord | undefined> {
    const item = await this.get(documentPk(documentId), "META");
    return item ? documentRecordFromItem(item) : undefined;
  }

  /**
   * Create a pending membership for email-based invitation without SES.
   * Uses the existing email lock pattern to prevent concurrent duplicates.
   * PK=HOUSEHOLD#{householdId}, SK=PENDING#{normalisedEmail}
   * Query cost: one per invite operation (negligible).
   */
  async createPendingMembership(
    principal: Principal,
    input: CreatePendingMembershipInput,
  ): Promise<PendingMembership> {
    // Check no active membership exists
    let memberCursor: string | undefined;
    do {
      const memberRows = await this.queryIndex(input.householdId, "MEMBER#", 100, memberCursor);
      const members = await this.hydrate(memberRows.Items ?? []);
      if (members.some((item) => item.status === ACTIVE && normalisedStoredEmail(item.email) === input.normalisedEmail)) {
        throw conflict("ALREADY_A_MEMBER", "This person is already a household member.");
      }
      memberCursor = memberRows.LastEvaluatedKey ? encodeCursor(memberRows.LastEvaluatedKey) : undefined;
    } while (memberCursor);

    const lockKey = {
      PK: householdPk(input.householdId),
      SK: `INVITEEMAIL#${input.emailKey}`,
    };
    const existingLock = await this.get(lockKey.PK, lockKey.SK);

    // Create pending membership record with PK=HOUSEHOLD#{id}, SK=PENDING#{normalisedEmail}
    const pendingKey = {
      PK: householdPk(input.householdId),
      SK: `PENDING#${input.normalisedEmail}`,
    };

    const pendingItem: Item = {
      ...pendingKey,
      entityType: "PENDING_MEMBERSHIP",
      householdId: input.householdId,
      email: input.email,
      normalisedEmail: input.normalisedEmail,
      role: input.role,
      status: "PENDING",
      createdAt: input.createdAt,
      updatedAt: input.createdAt,
      emailKey: input.emailKey,
    };

    // Create reverse lookup item for email-based discovery: GLOBALEMAIL#{email} -> HOUSEHOLD#{id}
    const reverseLookupItem: Item = {
      PK: `GLOBALEMAIL#${input.normalisedEmail}`,
      SK: `HOUSEHOLD#${input.householdId}`,
      entityType: "PENDING_MEMBERSHIP_REVERSE",
      householdId: input.householdId,
      normalisedEmail: input.normalisedEmail,
      status: "PENDING",
      createdAt: input.createdAt,
      updatedAt: input.createdAt,
    };

    // Conditionally update or create the email lock
    const items: NonNullable<TransactWriteCommandInput["TransactItems"]> = [
      ownerCondition(this.tableName, principal.sub, input.householdId),
      householdActiveCondition(this.tableName, input.householdId),
      profileActiveCondition(this.tableName, principal.sub),
      putIfAbsent(this.tableName, pendingItem),
      putIfAbsent(this.tableName, reverseLookupItem),
    ];

    if (existingLock) {
      items.push({
        Update: {
          TableName: this.tableName,
          Key: lockKey,
          UpdateExpression: "SET pendingMembershipEmail = :email, updatedAt = :now",
          ConditionExpression: "attribute_exists(PK)",
          ExpressionAttributeValues: {
            ":email": input.normalisedEmail,
            ":now": input.createdAt,
          },
        },
      });
    } else {
      items.push(putIfAbsent(this.tableName, {
        ...lockKey,
        entityType: "INVITATION_EMAIL_LOCK",
        pendingMembershipEmail: input.normalisedEmail,
        updatedAt: input.createdAt,
      }));
    }

    try {
      await this.client.send(new TransactWriteCommand({ TransactItems: items }));
    } catch (issue) {
      if (isTransactionConflict(issue)) {
        throw conflict("PENDING_MEMBERSHIP_CONFLICT", "A pending membership already exists or household state changed.");
      }
      throw issue;
    }

    return {
      householdId: input.householdId,
      email: input.email,
      normalisedEmail: input.normalisedEmail,
      role: input.role,
      status: "PENDING",
      createdAt: input.createdAt,
      updatedAt: input.createdAt,
    };
  }

  /**
   * Activate all pending memberships matching the principal's verified email.
   * Called on every ensureProfile() after email verification.
   * This is stateless and idempotent: repeated calls find no pending records.
   *
   * Discovery strategy:
   * 1. Query reverse lookup items: PK=GLOBALEMAIL#{email}, SK=HOUSEHOLD#*
   *    This finds all households with pending memberships for the email.
   * 2. Query user's existing households (from active memberships)
   *    for existing users (fast path, avoids full activation if already there)
   * 3. For each discovered household, activate matching pending membership atomically
   * 4. Clean up reverse lookup and email lock items on successful activation
   */
  async activatePendingMemberships(principal: Principal, now: string): Promise<void> {
    if (!principal.emailVerified || !principal.email) {
      return;
    }

    const activationEmail = normaliseEmail(principal.email);
    const householdIds = new Set<string>();

    // Strategy 1: Query reverse lookup to find all households with pending memberships for this email
    // This works for completely new users (zero existing memberships)
    const reverseLookupResult = await this.query({
      KeyConditionExpression: "PK = :pk AND begins_with(SK, :sk)",
      ExpressionAttributeValues: {
        ":pk": `GLOBALEMAIL#${activationEmail}`,
        ":sk": "HOUSEHOLD#",
      },
      ConsistentRead: true,
      Limit: 100,
    });

    for (const item of reverseLookupResult.Items ?? []) {
      const householdId = stringValue(item.householdId);
      if (householdId) {
        householdIds.add(householdId);
      }
    }

    // Strategy 2: Also get households user is already a member of (for performance on existing users)
    const householdsResult = await this.query({
      KeyConditionExpression: "PK = :pk AND begins_with(SK, :sk)",
      ExpressionAttributeValues: { ":pk": userPk(principal.sub), ":sk": "HOUSEHOLD#" },
      ConsistentRead: true,
      Limit: 100,
    });

    for (const item of householdsResult.Items ?? []) {
      const householdId = stringValue(item.householdId);
      if (householdId) {
        householdIds.add(householdId);
      }
    }

    // Activate pending memberships for each discovered household
    for (const householdId of householdIds) {
      const pendingKey = {
        PK: householdPk(householdId),
        SK: `PENDING#${activationEmail}`,
      };

      const pending = await this.get(pendingKey.PK, pendingKey.SK);
      if (!pending || pending.status !== "PENDING") {
        continue;
      }

      // Verify household is still active
      const household = await this.getHousehold(householdId);
      if (!household || household.status !== ACTIVE) {
        continue;
      }

      // Check user not already a member
      const existing = await this.getMembership(principal.sub, householdId);
      if (existing?.status === ACTIVE) {
        // Already activated, clean up pending and reverse lookup
        const reverseLookupKey = {
          PK: `GLOBALEMAIL#${activationEmail}`,
          SK: `HOUSEHOLD#${householdId}`,
        };
        await this.client.send(new UpdateCommand({
          TableName: this.tableName,
          Key: pendingKey,
          UpdateExpression: "SET #status = :activated, updatedAt = :now",
          ConditionExpression: "#status = :pending",
          ExpressionAttributeNames: { "#status": "status" },
          ExpressionAttributeValues: {
            ":activated": "ACTIVATED",
            ":pending": "PENDING",
            ":now": now,
          },
        })).catch(() => {
          // Ignore if already activated
        });
        await this.client.send(new UpdateCommand({
          TableName: this.tableName,
          Key: reverseLookupKey,
          UpdateExpression: "SET #status = :activated, updatedAt = :now",
          ConditionExpression: "attribute_exists(PK)",
          ExpressionAttributeNames: { "#status": "status" },
          ExpressionAttributeValues: {
            ":activated": "ACTIVATED",
            ":now": now,
          },
        })).catch(() => {
          // Ignore if already cleaned up
        });
        continue;
      }

      // Activate the pending membership
      const role = stringValue(pending.role) as "MEMBER" | "VIEWER" ?? "MEMBER";
      const newMembershipItem = membershipItem(principal, householdId, role, now);
      const emailKey = stringValue(pending.emailKey);
      const reverseLookupKey = {
        PK: `GLOBALEMAIL#${activationEmail}`,
        SK: `HOUSEHOLD#${householdId}`,
      };

      const actions: NonNullable<TransactWriteCommandInput["TransactItems"]> = [
        profileActiveCondition(this.tableName, principal.sub),
        householdActiveCondition(this.tableName, householdId),
        {
          Update: {
            TableName: this.tableName,
            Key: pendingKey,
            UpdateExpression: "SET #status = :activated, activatedBy = :userId, updatedAt = :now",
            ConditionExpression: "#status = :pending AND normalisedEmail = :email",
            ExpressionAttributeNames: { "#status": "status" },
            ExpressionAttributeValues: {
              ":activated": "ACTIVATED",
              ":pending": "PENDING",
              ":email": activationEmail,
              ":userId": principal.sub,
              ":now": now,
            },
          },
        },
        {
          Update: {
            TableName: this.tableName,
            Key: reverseLookupKey,
            UpdateExpression: "SET #status = :activated, updatedAt = :now",
            ConditionExpression: "attribute_exists(PK)",
            ExpressionAttributeNames: { "#status": "status" },
            ExpressionAttributeValues: {
              ":activated": "ACTIVATED",
              ":now": now,
            },
          },
        },
      ];

      if (existing) {
        // Reactivate removed membership
        actions.push({
          Update: {
            TableName: this.tableName,
            Key: { PK: userPk(principal.sub), SK: membershipSk(householdId) },
            UpdateExpression: "SET #role = :role, #status = :active, joinedAt = :now, updatedAt = :now, GSI1PK = :gsi1pk, GSI1SK = :gsi1sk, displayName = :displayName, email = :email",
            ConditionExpression: "#status = :removed",
            ExpressionAttributeNames: { "#role": "role", "#status": "status" },
            ExpressionAttributeValues: {
              ":role": role,
              ":active": ACTIVE,
              ":removed": "REMOVED",
              ":now": now,
              ":gsi1pk": newMembershipItem.GSI1PK,
              ":gsi1sk": newMembershipItem.GSI1SK,
              ":displayName": principal.displayName ?? "",
              ":email": activationEmail,
            },
          },
        });
      } else {
        // Create new membership
        actions.push(putIfAbsent(this.tableName, newMembershipItem));
      }

      // Delete email lock if it exists
      if (emailKey) {
        actions.push({
          Delete: {
            TableName: this.tableName,
            Key: { PK: householdPk(householdId), SK: `INVITEEMAIL#${emailKey}` },
            ConditionExpression: "attribute_exists(PK)",
          },
        });
      }

      try {
        await this.client.send(new TransactWriteCommand({ TransactItems: actions }));
      } catch (issue) {
        if (isTransactionConflict(issue)) {
          // Another request activated first, or state changed - silently continue
          continue;
        }
        throw issue;
      }
    }
  }

  /**
   * Revoke a pending membership and its email lock and reverse lookup atomically.
   */
  async revokePendingMembership(
    principal: Principal,
    householdId: string,
    normalisedEmail: string,
    emailKey: string,
    now: string,
  ): Promise<void> {
    const pendingKey = {
      PK: householdPk(householdId),
      SK: `PENDING#${normalisedEmail}`,
    };

    const pending = await this.get(pendingKey.PK, pendingKey.SK);
    if (!pending || pending.status !== "PENDING") {
      throw notFound();
    }

    const reverseLookupKey = {
      PK: `GLOBALEMAIL#${normalisedEmail}`,
      SK: `HOUSEHOLD#${householdId}`,
    };

    const items: NonNullable<TransactWriteCommandInput["TransactItems"]> = [
      ownerCondition(this.tableName, principal.sub, householdId),
      profileActiveCondition(this.tableName, principal.sub),
      householdActiveCondition(this.tableName, householdId),
      {
        Update: {
          TableName: this.tableName,
          Key: pendingKey,
          UpdateExpression: "SET #status = :revoked, updatedAt = :now",
          ConditionExpression: "#status = :pending",
          ExpressionAttributeNames: { "#status": "status" },
          ExpressionAttributeValues: {
            ":revoked": "REVOKED",
            ":pending": "PENDING",
            ":now": now,
          },
        },
      },
      {
        Update: {
          TableName: this.tableName,
          Key: reverseLookupKey,
          UpdateExpression: "SET #status = :revoked, updatedAt = :now",
          ConditionExpression: "attribute_exists(PK)",
          ExpressionAttributeNames: { "#status": "status" },
          ExpressionAttributeValues: {
            ":revoked": "REVOKED",
            ":now": now,
          },
        },
      },
    ];

    if (emailKey) {
      items.push({
        Delete: {
          TableName: this.tableName,
          Key: { PK: householdPk(householdId), SK: `INVITEEMAIL#${emailKey}` },
          ConditionExpression: "attribute_exists(PK)",
        },
      });
    }

    await this.transact(items, "PENDING_MEMBERSHIP_REVOKE_CONFLICT");
  }

  /**
   * List pending memberships for a household.
   */
  async listPendingMemberships(
    householdId: string,
    limit: number,
    cursor?: string,
  ): Promise<Page<PendingMembership>> {
    const result = await this.query({
      KeyConditionExpression: "PK = :pk AND begins_with(SK, :prefix)",
      ExpressionAttributeValues: {
        ":pk": householdPk(householdId),
        ":prefix": "PENDING#",
      },
      ConsistentRead: true,
      Limit: limit,
      ...(cursor ? { ExclusiveStartKey: decodeCursor(cursor, householdPk(householdId), "PENDING#") } : {}),
    });

    const pending = (result.Items ?? [])
      .filter((item) => item.status === "PENDING")
      .map((item) => ({
        householdId: stringValue(item.householdId) ?? householdId,
        email: stringValue(item.email) ?? "",
        normalisedEmail: stringValue(item.normalisedEmail) ?? "",
        role: (item.role === "VIEWER" ? "VIEWER" : "MEMBER") as "MEMBER" | "VIEWER",
        status: "PENDING" as const,
        createdAt: stringValue(item.createdAt) ?? "",
        updatedAt: stringValue(item.updatedAt) ?? "",
      }));

    return {
      items: pending,
      ...(result.LastEvaluatedKey ? { nextCursor: encodeCursor(result.LastEvaluatedKey) } : {}),
    };
  }

  async tripBelongsToHousehold(householdId: string, tripId: string): Promise<boolean> {
    const item = await this.get(`TRIP#${tripId}`, "META");
    return item?.householdId === householdId && item.status === ACTIVE;
  }

  async createDocument(principal: Principal, input: CreateDocumentInput): Promise<DocumentRecord> {
    const item = documentItem(input);
    const actions: NonNullable<TransactWriteCommandInput["TransactItems"]> = [
      profileActiveCondition(this.tableName, principal.sub),
      householdMemberWriteCondition(this.tableName, principal.sub, input.householdId),
      householdActiveCondition(this.tableName, input.householdId),
      putIfAbsent(this.tableName, item),
    ];
    if (input.tripId) {
      actions.push(tripActiveCondition(this.tableName, input.householdId, input.tripId));
    }
    await this.transact(actions, "DOCUMENT_CREATE_CONFLICT");
    return documentRecordFromItem(item);
  }

  async listDocuments(
    householdId: string,
    tripId: string | undefined,
    limit: number,
    includeUnresolved: boolean,
    cursor?: string,
  ): Promise<Page<DocumentMetadata>> {
    const prefix = tripId ? `DOCUMENT#TRIP#${tripId}#` : "DOCUMENT#";
    const result = await this.query({
      IndexName: "HouseholdResourceIndex",
      KeyConditionExpression: "GSI1PK = :pk AND begins_with(GSI1SK, :prefix)",
      ExpressionAttributeValues: { ":pk": householdPk(householdId), ":prefix": prefix },
      Limit: limit,
      ...(cursor ? {
        ExclusiveStartKey: decodeCursor(cursor, householdPk(householdId), prefix),
      } : {}),
    });
    const documents = await this.hydrate(result.Items ?? []);
    const items = documents
      .filter((item) => item.entityType === "DOCUMENT" &&
        item.householdId === householdId &&
        (tripId === undefined || item.tripId === tripId) &&
        (item.status === "AVAILABLE" ||
          (includeUnresolved && (item.status === "PENDING_UPLOAD" || item.status === "DELETE_PENDING"))))
      .map(documentMetadataFromItem);
    return {
      items,
      ...(result.LastEvaluatedKey ? { nextCursor: encodeCursor(result.LastEvaluatedKey) } : {}),
    };
  }

  async markDocumentAvailable(
    principal: Principal,
    householdId: string,
    documentId: string,
    now: string,
    versionId?: string,
  ): Promise<DocumentRecord> {
    const current = await this.getDocument(documentId);
    if (!current || current.householdId !== householdId) {
      throw notFound();
    }
    if (current.status === "AVAILABLE") {
      return current;
    }
    if (current.status !== "PENDING_UPLOAD") {
      throw conflict("DOCUMENT_STATE_CONFLICT", "This document upload is no longer available.");
    }
    const actions: NonNullable<TransactWriteCommandInput["TransactItems"]> = [
      profileActiveCondition(this.tableName, principal.sub),
      householdMemberWriteCondition(this.tableName, principal.sub, householdId),
      householdActiveCondition(this.tableName, householdId),
      {
        Update: {
          TableName: this.tableName,
          Key: { PK: documentPk(documentId), SK: "META" },
          UpdateExpression: versionId
            ? "SET #status = :available, updatedAt = :now, versionId = :versionId"
            : "SET #status = :available, updatedAt = :now",
          ConditionExpression: "#status = :pending AND householdId = :householdId AND uploadExpiresAt > :now",
          ExpressionAttributeNames: { "#status": "status" },
          ExpressionAttributeValues: {
            ":available": "AVAILABLE",
            ":pending": "PENDING_UPLOAD",
            ":householdId": householdId,
            ":now": now,
            ...(versionId ? { ":versionId": versionId } : {}),
          },
        },
      },
    ];
    if (current.tripId) {
      actions.push(tripActiveCondition(this.tableName, householdId, current.tripId));
    }
    await this.transact(actions, "DOCUMENT_COMPLETE_CONFLICT");
    const updated = await this.getDocument(documentId);
    if (!updated) {
      throw serviceUnavailable();
    }
    return updated;
  }

  async markDocumentDeletePending(
    principal: Principal,
    householdId: string,
    documentId: string,
    now: string,
  ): Promise<DocumentRecord> {
    const current = await this.getDocument(documentId);
    if (!current || current.householdId !== householdId) {
      throw notFound();
    }
    if (current.status === "DELETED" || current.status === "DELETE_PENDING") {
      return current;
    }
    const actions: NonNullable<TransactWriteCommandInput["TransactItems"]> = [
      profileActiveCondition(this.tableName, principal.sub),
      householdMemberWriteCondition(this.tableName, principal.sub, householdId),
      householdActiveCondition(this.tableName, householdId),
      {
        Update: {
          TableName: this.tableName,
          Key: { PK: documentPk(documentId), SK: "META" },
          UpdateExpression: "SET #status = :deletePending, updatedAt = :now REMOVE GSI1PK, GSI1SK",
          ConditionExpression: "#status IN (:pending, :available) AND householdId = :householdId",
          ExpressionAttributeNames: { "#status": "status" },
          ExpressionAttributeValues: {
            ":deletePending": "DELETE_PENDING",
            ":pending": "PENDING_UPLOAD",
            ":available": "AVAILABLE",
            ":householdId": householdId,
            ":now": now,
          },
        },
      },
    ];
    if (current.tripId) {
      actions.push(tripActiveCondition(this.tableName, householdId, current.tripId));
    }
    await this.transact(actions, "DOCUMENT_DELETE_CONFLICT");
    const updated = await this.getDocument(documentId);
    if (!updated) {
      throw serviceUnavailable();
    }
    return updated;
  }

  async markDocumentDeleted(documentId: string, now: string): Promise<void> {
    try {
      await this.client.send(new UpdateCommand({
        TableName: this.tableName,
        Key: { PK: documentPk(documentId), SK: "META" },
        UpdateExpression: "SET #status = :deleted, updatedAt = :now REMOVE GSI1PK, GSI1SK",
        ConditionExpression: "#status = :deletePending",
        ExpressionAttributeNames: { "#status": "status" },
        ExpressionAttributeValues: {
          ":deleted": "DELETED",
          ":deletePending": "DELETE_PENDING",
          ":now": now,
        },
      }));
    } catch (issue) {
      if (!isConditionalFailure(issue)) {
        throw issue;
      }
      const current = await this.getDocument(documentId);
      if (current?.status !== "DELETED") {
        throw conflict("DOCUMENT_DELETE_CONFLICT", "The document changed while it was being deleted.");
      }
    }
  }

  private async get(pk: string, sk: string): Promise<Item | undefined> {
    const result = await this.client.send(new GetCommand({
      TableName: this.tableName,
      Key: { PK: pk, SK: sk },
      ConsistentRead: true,
    }));
    return result.Item as Item | undefined;
  }

  private async query(input: Omit<QueryCommandInput, "TableName">) {
    return this.client.send(new QueryCommand({ TableName: this.tableName, ...input }));
  }

  private async queryIndex(householdId: string, prefix: string, limit: number, cursor?: string) {
    return this.query({
      IndexName: "HouseholdResourceIndex",
      KeyConditionExpression: "GSI1PK = :pk AND begins_with(GSI1SK, :prefix)",
      ExpressionAttributeValues: { ":pk": householdPk(householdId), ":prefix": prefix },
      Limit: limit,
      ...(cursor ? { ExclusiveStartKey: decodeCursor(cursor, householdPk(householdId), prefix) } : {}),
    });
  }

  private async hydrate(keys: Record<string, unknown>[]): Promise<Item[]> {
    const items = await Promise.all(keys.map(async (key) => {
      const pk = stringValue(key.PK);
      const sk = stringValue(key.SK);
      return pk && sk ? this.get(pk, sk) : undefined;
    }));
    return items.filter((item): item is Item => item !== undefined);
  }

  private async getOwnerCount(householdId: string): Promise<number> {
    const item = await this.get(householdPk(householdId), "OWNERCOUNT");
    return typeof item?.ownerCount === "number" ? item.ownerCount : 0;
  }

  private async transact(
    items: NonNullable<TransactWriteCommandInput["TransactItems"]>,
    code: string,
  ): Promise<void> {
    try {
      await this.client.send(new TransactWriteCommand({ TransactItems: items }));
    } catch (issue) {
      if (isTransactionConflict(issue)) {
        throw conflict(code, "The household changed while you were making this request. Refresh and try again.");
      }
      throw issue;
    }
  }
}

function userPk(userId: string): string {
  return `USER#${userId}`;
}

function householdPk(householdId: string): string {
  return `HOUSEHOLD#${householdId}`;
}

function membershipSk(householdId: string): string {
  return `HOUSEHOLD#${householdId}`;
}

function invitationPk(tokenDigest: string): string {
  return `INVITE#${tokenDigest}`;
}

function documentPk(documentId: string): string {
  return `DOCUMENT#${documentId}`;
}

function documentItem(input: CreateDocumentInput): Item {
  return {
    PK: documentPk(input.documentId),
    SK: "META",
    entityType: "DOCUMENT",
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
    GSI1PK: householdPk(input.householdId),
    GSI1SK: input.tripId
      ? `DOCUMENT#TRIP#${input.tripId}#${input.documentId}`
      : `DOCUMENT#HOUSEHOLD#${input.documentId}`,
  };
}

function membershipItem(principal: Principal, householdId: string, role: HouseholdRole, now: string): Item {
  return {
    PK: userPk(principal.sub),
    SK: membershipSk(householdId),
    entityType: "MEMBERSHIP",
    householdId,
    userId: principal.sub,
    role,
    status: ACTIVE,
    joinedAt: now,
    updatedAt: now,
    ...(principal.displayName ? { displayName: principal.displayName } : {}),
    ...(principal.email ? { email: principal.email.trim().toLocaleLowerCase("en-US") } : {}),
    GSI1PK: householdPk(householdId),
    GSI1SK: `MEMBER#${principal.sub}`,
  };
}

function invitationItem(input: CreateInvitationInput): Item {
  return {
    PK: invitationPk(input.tokenDigest),
    SK: "META",
    entityType: "INVITATION",
    tokenDigest: input.tokenDigest,
    invitationId: input.invitationId,
    householdId: input.householdId,
    email: input.email,
    normalisedEmail: input.normalisedEmail,
    emailKey: input.emailKey,
    role: input.role,
    inviterUserId: input.inviterUserId,
    status: "PENDING",
    createdAt: input.createdAt,
    updatedAt: input.createdAt,
    expiresAt: input.expiresAt,
    expiresAtEpoch: Math.floor(Date.parse(input.expiresAt) / 1000),
    ttlAt: Math.floor(Date.parse(input.expiresAt) / 1000) + 30 * 24 * 60 * 60,
    GSI1PK: householdPk(input.householdId),
    GSI1SK: `INVITE#${input.invitationId}`,
    GSI2PK: userPk(input.inviterUserId),
    GSI2SK: `INVITE#PENDING#${input.createdAt}#${input.invitationId}`,
  };
}

function putIfAbsent(tableName: string, item: Item) {
  return {
    Put: {
      TableName: tableName,
      Item: item,
      ConditionExpression: "attribute_not_exists(PK)",
    },
  };
}

function ownerCondition(tableName: string, userId: string, householdId: string) {
  return {
    ConditionCheck: {
      TableName: tableName,
      Key: { PK: userPk(userId), SK: membershipSk(householdId) },
      ConditionExpression: "#status = :active AND #role = :owner",
      ExpressionAttributeNames: { "#status": "status", "#role": "role" },
      ExpressionAttributeValues: { ":active": ACTIVE, ":owner": "OWNER" },
    },
  };
}

function profileActiveCondition(tableName: string, userId: string) {
  return {
    ConditionCheck: {
      TableName: tableName,
      Key: { PK: userPk(userId), SK: PROFILE_SK },
      ConditionExpression: "#status = :active",
      ExpressionAttributeNames: { "#status": "status" },
      ExpressionAttributeValues: { ":active": ACTIVE },
    },
  };
}

function householdActiveCondition(tableName: string, householdId: string) {
  return {
    ConditionCheck: {
      TableName: tableName,
      Key: { PK: householdPk(householdId), SK: HOUSEHOLD_META_SK },
      ConditionExpression: "#status = :active",
      ExpressionAttributeNames: { "#status": "status" },
      ExpressionAttributeValues: { ":active": ACTIVE },
    },
  };
}

function householdMemberWriteCondition(tableName: string, userId: string, householdId: string) {
  return {
    ConditionCheck: {
      TableName: tableName,
      Key: { PK: userPk(userId), SK: membershipSk(householdId) },
      ConditionExpression: "#status = :active AND #role IN (:owner, :member)",
      ExpressionAttributeNames: { "#status": "status", "#role": "role" },
      ExpressionAttributeValues: { ":active": ACTIVE, ":owner": "OWNER", ":member": "MEMBER" },
    },
  };
}

function tripActiveCondition(tableName: string, householdId: string, tripId: string) {
  return {
    ConditionCheck: {
      TableName: tableName,
      Key: { PK: `TRIP#${tripId}`, SK: "META" },
      ConditionExpression: "#status = :active AND householdId = :householdId",
      ExpressionAttributeNames: { "#status": "status" },
      ExpressionAttributeValues: { ":active": ACTIVE, ":householdId": householdId },
    },
  };
}

function ownerCountUpdate(tableName: string, householdId: string, delta: number, now: string) {
  return {
    Update: {
      TableName: tableName,
      Key: { PK: householdPk(householdId), SK: "OWNERCOUNT" },
      UpdateExpression: "SET updatedAt = :now ADD ownerCount :delta, version :one",
      ConditionExpression: "ownerCount >= :minimum",
      ExpressionAttributeValues: {
        ":delta": delta,
        ":minimum": delta < 0 ? 2 : 1,
        ":one": 1,
        ":now": now,
      },
    },
  };
}

function membershipRoleUpdate(
  tableName: string,
  userId: string,
  householdId: string,
  newRole: HouseholdRole,
  expectedRole: HouseholdRole,
  now: string,
) {
  return {
    Update: {
      TableName: tableName,
      Key: { PK: userPk(userId), SK: membershipSk(householdId) },
      UpdateExpression: "SET #role = :newRole, updatedAt = :now",
      ConditionExpression: "#status = :active AND #role = :expectedRole",
      ExpressionAttributeNames: { "#role": "role", "#status": "status" },
      ExpressionAttributeValues: {
        ":newRole": newRole,
        ":expectedRole": expectedRole,
        ":active": ACTIVE,
        ":now": now,
      },
    },
  };
}

function membershipRemoval(
  tableName: string,
  userId: string,
  householdId: string,
  expectedRole: HouseholdRole,
  now: string,
) {
  return {
    Update: {
      TableName: tableName,
      Key: { PK: userPk(userId), SK: membershipSk(householdId) },
      UpdateExpression: "SET #status = :removed, updatedAt = :now REMOVE GSI1PK, GSI1SK",
      ConditionExpression: "#status = :active AND #role = :expectedRole",
      ExpressionAttributeNames: { "#status": "status", "#role": "role" },
      ExpressionAttributeValues: {
        ":removed": "REMOVED",
        ":active": ACTIVE,
        ":expectedRole": expectedRole,
        ":now": now,
      },
    },
  };
}

function profileFromItem(item: Item): UserProfile & {
  status: "ACTIVE" | "DELETION_PENDING" | "DELETED";
} {
  return {
    userId: stringValue(item.userId) ?? stringValue(item.PK)?.slice("USER#".length) ?? "",
    status: item.status === "DELETION_PENDING" || item.status === "DELETED" ? item.status : ACTIVE,
    ...(stringValue(item.displayName) ? { displayName: stringValue(item.displayName) } : {}),
  };
}

function householdFromItem(item: Item): Household {
  return {
    householdId: stringValue(item.householdId) ?? stringValue(item.PK)?.slice("HOUSEHOLD#".length) ?? "",
    name: stringValue(item.name) ?? "",
    status: item.status === "DELETION_PENDING" ? "DELETION_PENDING" : item.status === "DELETED" ? "DELETED" : "ACTIVE",
    createdAt: stringValue(item.createdAt) ?? "",
    updatedAt: stringValue(item.updatedAt) ?? "",
    ...(stringValue(item.deletionRequestedAt) ? { deletionRequestedAt: stringValue(item.deletionRequestedAt) } : {}),
    ...(stringValue(item.deletionExpiresAt) ? { deletionExpiresAt: stringValue(item.deletionExpiresAt) } : {}),
    ...(stringValue(item.deletionRequestedBy) ? { deletionRequestedBy: stringValue(item.deletionRequestedBy) } : {}),
    ...(stringValue(item.deletedAt) ? { deletedAt: stringValue(item.deletedAt) } : {}),
    ...(stringValue(item.DeletionExpiryMarker) ? { DeletionExpiryMarker: stringValue(item.DeletionExpiryMarker) } : {}),
    ...(stringValue(item.DeletionCleanupPhase) ? {
      DeletionCleanupPhase: stringValue(item.DeletionCleanupPhase) as "STARTED" | "DYNAMODB_CLEANED" | "S3_CLEANED" | "COMPLETED",
    } : {}),
  };
}

function membershipFromItem(item: Item): Membership {
  const role = item.role === "OWNER" || item.role === "VIEWER" ? item.role : "MEMBER";
  return {
    householdId: stringValue(item.householdId) ?? "",
    userId: stringValue(item.userId) ?? stringValue(item.PK)?.slice("USER#".length) ?? "",
    role,
    status: item.status === "REMOVED" ? "REMOVED" : "ACTIVE",
    joinedAt: stringValue(item.joinedAt) ?? "",
    ...(stringValue(item.displayName) ? { displayName: stringValue(item.displayName) } : {}),
  };
}

function invitationFromItem(item: Item): Invitation {
  return {
    invitationId: stringValue(item.invitationId) ?? "",
    householdId: stringValue(item.householdId) ?? "",
    email: stringValue(item.email) ?? "",
    role: item.role === "VIEWER" ? "VIEWER" : "MEMBER",
    status: "PENDING",
    expiresAt: stringValue(item.expiresAt) ?? "",
  };
}

function invitationRecordFromItem(item: Item): InvitationRecord {
  return {
    ...invitationFromItem(item),
    tokenDigest: stringValue(item.tokenDigest) ?? "",
    emailKey: stringValue(item.emailKey) ?? "",
    normalisedEmail: stringValue(item.normalisedEmail) ?? "",
    inviterUserId: stringValue(item.inviterUserId) ?? "",
    createdAt: stringValue(item.createdAt) ?? "",
    updatedAt: stringValue(item.updatedAt) ?? "",
    status: item.status as InvitationRecord["status"],
  };
}

function documentMetadataFromItem(item: Item): DocumentMetadata {
  return {
    documentId: stringValue(item.documentId) ?? "",
    householdId: stringValue(item.householdId) ?? "",
    ...(stringValue(item.tripId) ? { tripId: stringValue(item.tripId) } : {}),
    fileName: stringValue(item.fileName) ?? "",
    contentType: stringValue(item.contentType) ?? "",
    sizeBytes: typeof item.sizeBytes === "number" ? item.sizeBytes : 0,
    status: documentStatus(item.status),
    uploadedBy: stringValue(item.uploadedBy) ?? "",
    createdAt: stringValue(item.createdAt) ?? "",
    updatedAt: stringValue(item.updatedAt) ?? "",
  };
}

function documentRecordFromItem(item: Item): DocumentRecord {
  return {
    ...documentMetadataFromItem(item),
    objectKey: stringValue(item.objectKey) ?? "",
    uploadExpiresAt: stringValue(item.uploadExpiresAt) ?? "",
    ...(stringValue(item.versionId) ? { versionId: stringValue(item.versionId) } : {}),
  };
}

function documentStatus(value: unknown): DocumentMetadata["status"] {
  return value === "AVAILABLE" || value === "DELETE_PENDING" || value === "DELETED"
    ? value
    : "PENDING_UPLOAD";
}

function stringValue(value: unknown): string | undefined {
  return typeof value === "string" ? value : undefined;
}

function epoch(value: unknown): number {
  return typeof value === "string" ? Date.parse(value) : 0;
}

function normalisedStoredEmail(value: unknown): string | undefined {
  return typeof value === "string" ? value.trim().toLocaleLowerCase("en-US") : undefined;
}

function ownerDelta(oldRole: HouseholdRole, newRole: HouseholdRole): number {
  if (oldRole !== "OWNER" && newRole === "OWNER") {
    return 1;
  }
  if (oldRole === "OWNER" && newRole !== "OWNER") {
    return -1;
  }
  return 0;
}

function encodeCursor(key: Record<string, unknown>): string {
  return Buffer.from(JSON.stringify(key)).toString("base64url");
}

function decodeCursor(
  cursor: string,
  expectedPk?: string,
  expectedSortPrefix?: string,
): Record<string, unknown> {
  try {
    const decoded: unknown = JSON.parse(Buffer.from(cursor, "base64url").toString("utf8"));
    if (typeof decoded !== "object" || decoded === null || Array.isArray(decoded)) {
      throw new Error("not an object");
    }
    const key = decoded as Record<string, unknown>;
    if (typeof key.PK !== "string" || typeof key.SK !== "string") {
      throw new Error("missing keys");
    }
    const partition = key.PK === expectedPk ? key.PK : key.GSI1PK;
    const sortKey = partition === key.PK ? key.SK : key.GSI1SK;
    if (expectedPk && partition !== expectedPk) {
      throw new Error("wrong partition");
    }
    if (expectedSortPrefix && (typeof sortKey !== "string" || !sortKey.startsWith(expectedSortPrefix))) {
      throw new Error("wrong partition");
    }
    return key;
  } catch {
    throw badRequest("The page cursor is invalid.");
  }
}

function isConditionalFailure(issue: unknown): boolean {
  return issue instanceof Error && issue.name === "ConditionalCheckFailedException";
}

function isTransactionConflict(issue: unknown): boolean {
  return issue instanceof Error && issue.name === "TransactionCanceledException";
}

