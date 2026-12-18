import {
  DeleteObjectsCommand,
  HeadObjectCommand,
  ListObjectVersionsCommand,
  S3Client,
} from "@aws-sdk/client-s3";
import { afterEach, describe, expect, it, vi } from "vitest";
import { S3DocumentObjectStorage } from "../src/documentStorage.js";

describe("S3DocumentObjectStorage", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("signs a POST restricted to the exact MIME type, size and private key", async () => {
    const client = new S3Client({
      region: "eu-west-2",
      credentials: { accessKeyId: "test-access-key", secretAccessKey: "test-secret-key" },
    });
    const intent = await new S3DocumentObjectStorage(client, "private-documents")
      .createUploadPost("documents/opaque-random-key", "application/pdf", 4096);
    const encodedPolicy = intent.fields.Policy;
    if (!encodedPolicy) {
      throw new Error("The presigned POST did not include its policy.");
    }
    const policy = JSON.parse(Buffer.from(encodedPolicy, "base64").toString("utf8")) as {
      conditions: unknown[];
    };

    expect(intent.fields.key).toBe("documents/opaque-random-key");
    expect(policy.conditions).toContainEqual(["eq", "$Content-Type", "application/pdf"]);
    expect(policy.conditions).toContainEqual(["content-length-range", 4096, 4096]);
    expect(policy.conditions).toContainEqual(["eq", "$x-amz-server-side-encryption", "AES256"]);
  });

  it("signs downloads for the verified S3 object version", async () => {
    const client = new S3Client({
      region: "eu-west-2",
      credentials: { accessKeyId: "test-access-key", secretAccessKey: "test-secret-key" },
    });
    const url = await new S3DocumentObjectStorage(client, "private-documents")
      .createDownloadUrl("documents/opaque-random-key", "s3-version-a", "application/pdf");

    expect(new URL(url).searchParams.get("versionId")).toBe("s3-version-a");
  });

  it("checks the exact stored version during download reconciliation", async () => {
    const client = new S3Client({
      region: "eu-west-2",
      credentials: { accessKeyId: "test-access-key", secretAccessKey: "test-secret-key" },
    });
    let headCommand: HeadObjectCommand | undefined;
    vi.spyOn(client, "send").mockImplementation(async (command) => {
      if (command instanceof HeadObjectCommand) {
        headCommand = command;
        return {
          ContentLength: 4096,
          ContentType: "application/pdf",
          VersionId: "s3-version-a",
          $metadata: {},
        };
      }
      throw new Error("Unexpected S3 command in test.");
    });

    const metadata = await new S3DocumentObjectStorage(client, "private-documents")
      .headObject("documents/opaque-random-key", "s3-version-a");

    expect(metadata).toEqual({
      sizeBytes: 4096,
      contentType: "application/pdf",
      versionId: "s3-version-a",
    });
    expect(headCommand).toBeInstanceOf(HeadObjectCommand);
    expect(headCommand?.input).toMatchObject({
      Key: "documents/opaque-random-key",
      VersionId: "s3-version-a",
    });
  });

  it("deletes every exact-key version and delete marker across S3 pages", async () => {
    const client = new S3Client({
      region: "eu-west-2",
      credentials: { accessKeyId: "test-access-key", secretAccessKey: "test-secret-key" },
    });
    const deleted: Array<Array<{ Key?: string; VersionId?: string }>> = [];
    const listCommands: ListObjectVersionsCommand[] = [];
    vi.spyOn(client, "send").mockImplementation(async (command) => {
      if (command instanceof ListObjectVersionsCommand) {
        listCommands.push(command);
        return listCommands.length === 1
          ? {
            Versions: [
              { Key: "documents/opaque-random-key", VersionId: "version-a" },
              { Key: "documents/opaque-random-key-extra", VersionId: "other-key-version" },
            ],
            DeleteMarkers: [{ Key: "documents/opaque-random-key", VersionId: "marker-a" }],
            IsTruncated: true,
            NextKeyMarker: "documents/opaque-random-key",
            NextVersionIdMarker: "marker-a",
            $metadata: {},
          }
          : {
            Versions: [{ Key: "documents/opaque-random-key", VersionId: "version-b" }],
            IsTruncated: false,
            $metadata: {},
          };
      }
      if (command instanceof DeleteObjectsCommand) {
        deleted.push(command.input.Delete?.Objects ?? []);
        return { $metadata: {} };
      }
      throw new Error("Unexpected S3 command in test.");
    });

    await new S3DocumentObjectStorage(client, "private-documents")
      .deleteObject("documents/opaque-random-key");

    expect(listCommands).toHaveLength(2);
    expect(listCommands[0]?.input.Prefix).toBe("documents/opaque-random-key");
    expect(listCommands[1]?.input).toMatchObject({
      KeyMarker: "documents/opaque-random-key",
      VersionIdMarker: "marker-a",
    });
    expect(deleted).toEqual([
      [
        { Key: "documents/opaque-random-key", VersionId: "version-a" },
        { Key: "documents/opaque-random-key", VersionId: "marker-a" },
      ],
      [{ Key: "documents/opaque-random-key", VersionId: "version-b" }],
    ]);
  });
});
