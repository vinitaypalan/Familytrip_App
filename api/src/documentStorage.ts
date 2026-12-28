import {
  DeleteObjectsCommand,
  GetObjectCommand,
  HeadObjectCommand,
  ListObjectVersionsCommand,
  S3Client,
} from "@aws-sdk/client-s3";
import { createPresignedPost } from "@aws-sdk/s3-presigned-post";
import { getSignedUrl } from "@aws-sdk/s3-request-presigner";

export interface UploadPost {
  url: string;
  fields: Record<string, string>;
}

export interface StoredObjectMetadata {
  sizeBytes: number;
  contentType: string;
  versionId?: string;
}

export interface DocumentObjectStorage {
  createUploadPost(objectKey: string, contentType: string, sizeBytes: number): Promise<UploadPost>;
  headObject(objectKey: string, versionId?: string): Promise<StoredObjectMetadata | undefined>;
  createDownloadUrl(objectKey: string, versionId: string | undefined, contentType: string): Promise<string>;
  deleteObject(objectKey: string): Promise<void>;
}

export class S3DocumentObjectStorage implements DocumentObjectStorage {
  constructor(
    private readonly client: S3Client,
    private readonly bucketName: string,
  ) {}

  async createUploadPost(objectKey: string, contentType: string, sizeBytes: number): Promise<UploadPost> {
    const result = await createPresignedPost(this.client, {
      Bucket: this.bucketName,
      Key: objectKey,
      Expires: 300,
      Fields: {
        "Content-Type": contentType,
        "x-amz-server-side-encryption": "AES256",
      },
      Conditions: [
        ["eq", "$Content-Type", contentType],
        ["eq", "$x-amz-server-side-encryption", "AES256"],
        ["content-length-range", sizeBytes, sizeBytes],
      ],
    });
    return { url: result.url, fields: result.fields };
  }

  async headObject(objectKey: string, versionId?: string): Promise<StoredObjectMetadata | undefined> {
    try {
      const result = await this.client.send(new HeadObjectCommand({
        Bucket: this.bucketName,
        Key: objectKey,
        ...(versionId ? { VersionId: versionId } : {}),
      }));
      if (typeof result.ContentLength !== "number" || !result.ContentType) {
        return undefined;
      }
      return {
        sizeBytes: result.ContentLength,
        contentType: result.ContentType,
        ...(result.VersionId ? { versionId: result.VersionId } : {}),
      };
    } catch (issue) {
      if (issue instanceof Error && (issue.name === "NotFound" || issue.name === "NoSuchKey")) {
        return undefined;
      }
      throw issue;
    }
  }

  async createDownloadUrl(
    objectKey: string,
    versionId: string | undefined,
    contentType: string,
  ): Promise<string> {
    return getSignedUrl(
      this.client,
      new GetObjectCommand({
        Bucket: this.bucketName,
        Key: objectKey,
        ...(versionId ? { VersionId: versionId } : {}),
        ResponseContentType: contentType,
        ResponseContentDisposition: "attachment; filename=\"download\"",
      }),
      { expiresIn: 300 },
    );
  }

  async deleteObject(objectKey: string): Promise<void> {
    let keyMarker: string | undefined;
    let versionIdMarker: string | undefined;
    let truncated: boolean;
    do {
      const result = await this.client.send(new ListObjectVersionsCommand({
        Bucket: this.bucketName,
        Prefix: objectKey,
        ...(keyMarker ? { KeyMarker: keyMarker } : {}),
        ...(versionIdMarker ? { VersionIdMarker: versionIdMarker } : {}),
      }));
      const versions = [
        ...(result.Versions ?? []),
        ...(result.DeleteMarkers ?? []),
      ]
        .filter((version) => version.Key === objectKey && version.VersionId)
        .map((version) => ({ Key: objectKey, VersionId: version.VersionId }));
      if (versions.length > 0) {
        const deletion = await this.client.send(new DeleteObjectsCommand({
          Bucket: this.bucketName,
          Delete: { Objects: versions, Quiet: true },
        }));
        if (deletion.Errors?.length) {
          throw new Error("One or more private document versions could not be deleted.");
        }
      }
      truncated = result.IsTruncated === true;
      keyMarker = result.NextKeyMarker;
      versionIdMarker = result.NextVersionIdMarker;
      if (truncated && !keyMarker) {
        throw new Error("S3 returned an incomplete document-version page.");
      }
    } while (truncated);
  }
}
