import { DynamoDBClient } from "@aws-sdk/client-dynamodb";
import {
  DynamoDBDocumentClient,
  GetCommand,
  QueryCommand,
  TransactWriteCommand,
} from "@aws-sdk/lib-dynamodb";
import { afterEach, describe, expect, it, vi } from "vitest";
import { DynamoHouseholdRepository } from "../src/dynamoRepository.js";
import type { Principal } from "../src/types.js";

describe("DynamoHouseholdRepository transaction construction", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("uses distinct item actions when transferring ownership and updates the owner count atomically", async () => {
    const client = DynamoDBDocumentClient.from(new DynamoDBClient({ region: "eu-west-2" }));
    const actor: Principal = { sub: "owner-a", emailVerified: true };
    const memberships = new Map([
      ["USER#owner-a|HOUSEHOLD#house-a", membership("owner-a", "OWNER")],
      ["USER#member-a|HOUSEHOLD#house-a", membership("member-a", "MEMBER")],
      ["USER#owner-b|HOUSEHOLD#house-a", membership("owner-b", "OWNER")],
    ]);
    const transactions: Array<NonNullable<TransactWriteCommand["input"]["TransactItems"]>> = [];
    vi.spyOn(client, "send").mockImplementation(async (command) => {
      if (command instanceof GetCommand) {
        const key = command.input.Key as { PK: string; SK: string };
        return { Item: memberships.get(`${key.PK}|${key.SK}`), $metadata: {} };
      }
      if (command instanceof TransactWriteCommand) {
        transactions.push(command.input.TransactItems ?? []);
        return { $metadata: {} };
      }
      throw new Error("Unexpected DynamoDB command in test.");
    });

    const repository = new DynamoHouseholdRepository(client, "test-table");
    await repository.transferOwnership(actor, "house-a", "member-a", "OWNER", "2026-03-01T00:00:00.000Z");
    await repository.changeMemberRole(actor, "house-a", "owner-b", "MEMBER", "2026-03-01T00:00:00.000Z");

    const actions = transactions[0];
    expect(actions).toBeDefined();
    const itemKeys = actions?.map((action) => {
      const key = transactionKey(action);
      return `${key.PK}|${key.SK}`;
    });
    expect(new Set(itemKeys).size).toBe(actions?.length);
    const ownerCountUpdate = actions?.find(
      (action) => "Update" in action && action.Update?.Key?.SK === "OWNERCOUNT",
    );
    const ownerCountExpression = ownerCountUpdate && "Update" in ownerCountUpdate
      ? ownerCountUpdate.Update?.UpdateExpression ?? ""
      : "";
    expect(ownerCountExpression).toContain("ADD ownerCount :delta");
    const ownerRemovalCountUpdate = transactions[1]?.find(
      (action) => "Update" in action && action.Update?.Key?.SK === "OWNERCOUNT",
    );
    const ownerRemovalCondition = ownerRemovalCountUpdate && "Update" in ownerRemovalCountUpdate
      ? ownerRemovalCountUpdate.Update?.ConditionExpression ?? ""
      : "";
    const ownerRemovalMinimum = ownerRemovalCountUpdate && "Update" in ownerRemovalCountUpdate
      ? ownerRemovalCountUpdate.Update?.ExpressionAttributeValues?.[":minimum"]
      : undefined;
    expect(ownerRemovalCondition).toContain("ownerCount >= :minimum");
    expect(ownerRemovalMinimum).toBe(2);
  });

  it("rolls back a newly created invitation by its strong base key, not an eventually consistent index", async () => {
    const client = DynamoDBDocumentClient.from(new DynamoDBClient({ region: "eu-west-2" }));
    const commands: unknown[] = [];
    vi.spyOn(client, "send").mockImplementation(async (command) => {
      commands.push(command);
      if (command instanceof GetCommand) {
        return {
          Item: {
            PK: "INVITE#token-digest",
            SK: "META",
            invitationId: "invite-a",
            householdId: "house-a",
            status: "PENDING",
            tokenDigest: "token-digest",
            emailKey: "email-digest",
          },
          $metadata: {},
        };
      }
      if (command instanceof TransactWriteCommand) {
        return { $metadata: {} };
      }
      throw new Error("Unexpected DynamoDB command in test.");
    });

    await new DynamoHouseholdRepository(client, "test-table").revokeInvitation(
      { sub: "owner-a", emailVerified: true },
      "house-a",
      "invite-a",
      "2026-03-01T00:00:00.000Z",
      "token-digest",
    );

    expect(commands[0]).toBeInstanceOf(GetCommand);
    expect(commands.some((command) => command instanceof QueryCommand)).toBe(false);
    expect(commands.some((command) => command instanceof TransactWriteCommand)).toBe(true);
  });

  it("conditions a document upload on active household write access and its exact trip parent", async () => {
    const client = DynamoDBDocumentClient.from(new DynamoDBClient({ region: "eu-west-2" }));
    let actions: NonNullable<TransactWriteCommand["input"]["TransactItems"]> = [];
    vi.spyOn(client, "send").mockImplementation(async (command) => {
      if (command instanceof TransactWriteCommand) {
        actions = command.input.TransactItems ?? [];
        return { $metadata: {} };
      }
      throw new Error("Unexpected DynamoDB command in test.");
    });

    await new DynamoHouseholdRepository(client, "test-table").createDocument(
      { sub: "member-a", emailVerified: true },
      {
        documentId: "document-a",
        householdId: "house-a",
        tripId: "trip-a",
        fileName: "booking.pdf",
        contentType: "application/pdf",
        sizeBytes: 16,
        objectKey: "documents/random-object-key",
        uploadedBy: "member-a",
        createdAt: "2026-03-01T12:00:00.000Z",
        uploadExpiresAt: "2026-03-01T12:05:00.000Z",
      },
    );

    const membershipCheck = actions.find(
      (action) => "ConditionCheck" in action &&
        action.ConditionCheck?.Key?.SK === "HOUSEHOLD#house-a",
    );
    const tripCheck = actions.find(
      (action) => "ConditionCheck" in action &&
        action.ConditionCheck?.Key?.PK === "TRIP#trip-a",
    );
    const documentPut = actions.find(
      (action) => "Put" in action && action.Put?.Item?.PK === "DOCUMENT#document-a",
    );
    expect(membershipCheck && "ConditionCheck" in membershipCheck
      ? membershipCheck.ConditionCheck?.ConditionExpression
      : "").toContain("#role IN (:owner, :member)");
    expect(tripCheck && "ConditionCheck" in tripCheck
      ? tripCheck.ConditionCheck?.ExpressionAttributeValues
      : {}).toMatchObject({ ":householdId": "house-a", ":active": "ACTIVE" });
    expect(documentPut && "Put" in documentPut ? documentPut.Put?.Item : {})
      .toMatchObject({
        status: "PENDING_UPLOAD",
        GSI1PK: "HOUSEHOLD#house-a",
        GSI1SK: "DOCUMENT#TRIP#trip-a#document-a",
      });
  });

  it("stores the verified S3 version when making document metadata available", async () => {
    const client = DynamoDBDocumentClient.from(new DynamoDBClient({ region: "eu-west-2" }));
    const actions: Array<NonNullable<TransactWriteCommand["input"]["TransactItems"]>> = [];
    let updated = false;
    vi.spyOn(client, "send").mockImplementation(async (command) => {
      if (command instanceof GetCommand) {
        return {
          Item: {
            PK: "DOCUMENT#document-a",
            SK: "META",
            documentId: "document-a",
            householdId: "house-a",
            status: updated ? "AVAILABLE" : "PENDING_UPLOAD",
            objectKey: "documents/random-object-key",
            uploadExpiresAt: "2026-03-01T12:05:00.000Z",
            ...(updated ? { versionId: "s3-version-a" } : {}),
          },
          $metadata: {},
        };
      }
      if (command instanceof TransactWriteCommand) {
        actions.push(command.input.TransactItems ?? []);
        updated = true;
        return { $metadata: {} };
      }
      throw new Error("Unexpected DynamoDB command in test.");
    });

    const document = await new DynamoHouseholdRepository(client, "test-table").markDocumentAvailable(
      { sub: "member-a", emailVerified: true },
      "house-a",
      "document-a",
      "2026-03-01T12:01:00.000Z",
      "s3-version-a",
    );
    const documentUpdate = actions[0]?.find(
      (action) => "Update" in action && action.Update?.Key?.PK === "DOCUMENT#document-a",
    );

    expect(document.versionId).toBe("s3-version-a");
    expect(documentUpdate && "Update" in documentUpdate
      ? documentUpdate.Update?.ExpressionAttributeValues
      : {}).toMatchObject({ ":versionId": "s3-version-a" });
  });

  it("includes unresolved uploads only when the caller's role permits cleanup", async () => {
    const client = DynamoDBDocumentClient.from(new DynamoDBClient({ region: "eu-west-2" }));
    const documents = [
      documentItem("available-a", "AVAILABLE"),
      documentItem("pending-a", "PENDING_UPLOAD"),
      documentItem("delete-pending-a", "DELETE_PENDING"),
    ];
    vi.spyOn(client, "send").mockImplementation(async (command) => {
      if (command instanceof QueryCommand) {
        return {
          Items: documents.map(({ PK, SK }) => ({ PK, SK })),
          $metadata: {},
        };
      }
      if (command instanceof GetCommand) {
        const key = command.input.Key as { PK: string; SK: string };
        return {
          Item: documents.find((item) => item.PK === key.PK && item.SK === key.SK),
          $metadata: {},
        };
      }
      throw new Error("Unexpected DynamoDB command in test.");
    });

    const repository = new DynamoHouseholdRepository(client, "test-table");
    const ownerPage = await repository.listDocuments("house-a", undefined, 10, true);
    const viewerPage = await repository.listDocuments("house-a", undefined, 10, false);

    expect(ownerPage.items.map((item) => item.status)).toEqual([
      "AVAILABLE",
      "PENDING_UPLOAD",
      "DELETE_PENDING",
    ]);
    expect(viewerPage.items.map((item) => item.status)).toEqual(["AVAILABLE"]);
  });
});

function transactionKey(action: NonNullable<TransactWriteCommand["input"]["TransactItems"]>[number]) {
  if ("ConditionCheck" in action) {
    return action.ConditionCheck?.Key ?? {};
  }
  if ("Update" in action) {
    return action.Update?.Key ?? {};
  }
  if ("Put" in action) {
    return {
      PK: String(action.Put?.Item?.PK ?? ""),
      SK: String(action.Put?.Item?.SK ?? ""),
    };
  }
  return action.Delete?.Key ?? {};
}

function membership(userId: string, role: "OWNER" | "MEMBER") {
  return {
    PK: `USER#${userId}`,
    SK: "HOUSEHOLD#house-a",
    entityType: "MEMBERSHIP",
    userId,
    householdId: "house-a",
    role,
    status: "ACTIVE",
    joinedAt: "2026-02-01T00:00:00.000Z",
  };
}

function documentItem(documentId: string, status: string) {
  return {
    PK: `DOCUMENT#${documentId}`,
    SK: "META",
    entityType: "DOCUMENT",
    documentId,
    householdId: "house-a",
    fileName: `${documentId}.pdf`,
    contentType: "application/pdf",
    sizeBytes: 16,
    status,
    uploadedBy: "owner-a",
    createdAt: "2026-03-01T12:00:00.000Z",
    updatedAt: "2026-03-01T12:00:00.000Z",
    objectKey: `documents/${documentId}`,
    uploadExpiresAt: "2026-03-01T12:05:00.000Z",
    GSI1PK: "HOUSEHOLD#house-a",
    GSI1SK: `DOCUMENT#${documentId}`,
  };
}
