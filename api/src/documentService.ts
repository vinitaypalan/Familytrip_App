import { randomUUID } from "node:crypto";
import { badRequest, conflict, forbidden, gone, notFound, payloadTooLarge, serviceUnavailable, unsupportedMediaType } from "./errors.js";
import type { DocumentObjectStorage } from "./documentStorage.js";
import type { HouseholdService } from "./householdService.js";
import type { HouseholdRepository } from "./repository.js";
import type { DocumentMetadata, DocumentRecord, Principal } from "./types.js";
import { MAX_DOCUMENT_SIZE_BYTES, parseDocumentUpload } from "./validation.js";

const DOCUMENT_URL_LIFETIME_SECONDS = 300;

export interface DocumentServiceConfig {
  maxSizeBytes: number;
}

export class DocumentService {
  constructor(
    private readonly repository: HouseholdRepository,
    private readonly households: HouseholdService,
    private readonly storage: DocumentObjectStorage,
    private readonly config: DocumentServiceConfig = { maxSizeBytes: MAX_DOCUMENT_SIZE_BYTES },
    private readonly now: () => Date = () => new Date(),
  ) {}

  async createUpload(
    principal: Principal,
    householdId: string,
    rawInput: Record<string, unknown>,
  ) {
    await this.authoriseWrite(principal, householdId);
    const input = parseDocumentUpload(rawInput, this.config.maxSizeBytes);
    if (input.tripId && !await this.repository.tripBelongsToHousehold(householdId, input.tripId)) {
      throw notFound();
    }

    const now = this.now();
    const documentId = randomUUID();
    const objectKey = `documents/${randomUUID()}`;
    let uploadPost;
    try {
      uploadPost = await this.storage.createUploadPost(objectKey, input.contentType, input.sizeBytes);
    } catch {
      throw serviceUnavailable("DOCUMENT_STORAGE_UNAVAILABLE", "The document upload could not be prepared. Please try again.");
    }
    const record = await this.repository.createDocument(principal, {
      documentId,
      householdId,
      ...(input.tripId ? { tripId: input.tripId } : {}),
      fileName: input.fileName,
      contentType: input.contentType,
      sizeBytes: input.sizeBytes,
      objectKey,
      uploadedBy: principal.sub,
      createdAt: now.toISOString(),
      uploadExpiresAt: new Date(now.getTime() + DOCUMENT_URL_LIFETIME_SECONDS * 1000).toISOString(),
    });
    return {
      document: publicMetadata(record),
      method: "POST" as const,
      uploadUrl: uploadPost.url,
      fields: uploadPost.fields,
      expiresAt: record.uploadExpiresAt,
    };
  }

  async list(
    principal: Principal,
    householdId: string,
    tripId: string | undefined,
    limit: number,
    cursor?: string,
  ) {
    const membership = await this.households.authoriseHousehold(principal, householdId);
    if (tripId && !await this.repository.tripBelongsToHousehold(householdId, tripId)) {
      throw notFound();
    }
    return this.repository.listDocuments(
      householdId,
      tripId,
      limit,
      membership.role !== "VIEWER",
      cursor,
    );
  }

  async completeUpload(principal: Principal, householdId: string, documentId: string): Promise<DocumentMetadata> {
    await this.authoriseWrite(principal, householdId);
    const record = await this.requireDocument(householdId, documentId);
    if (record.status === "AVAILABLE") {
      return publicMetadata(record);
    }
    if (record.status !== "PENDING_UPLOAD") {
      throw conflict("DOCUMENT_STATE_CONFLICT", "This document upload is no longer available.");
    }
    if (Date.parse(record.uploadExpiresAt) <= this.now().getTime()) {
      await this.deleteStoredObject(principal, householdId, record);
      throw gone("UPLOAD_EXPIRED", "This upload has expired. Start a new upload.");
    }

    let storedObject;
    try {
      storedObject = await this.storage.headObject(record.objectKey);
    } catch {
      throw serviceUnavailable("DOCUMENT_STORAGE_UNAVAILABLE", "The uploaded document could not be checked. Please try again.");
    }
    if (!storedObject) {
      throw conflict("UPLOAD_NOT_FOUND", "The document has not been uploaded yet.");
    }
    if (storedObject.contentType !== record.contentType) {
      await this.deleteStoredObject(principal, householdId, record);
      throw unsupportedMediaType();
    }
    if (storedObject.sizeBytes !== record.sizeBytes || storedObject.sizeBytes > this.config.maxSizeBytes) {
      await this.deleteStoredObject(principal, householdId, record);
      if (storedObject.sizeBytes > this.config.maxSizeBytes) {
        throw payloadTooLarge();
      }
      throw badRequest("The uploaded file does not match the declared size.", {
        sizeBytes: "Upload the file using the exact size provided when the upload was created.",
      });
    }

    const available = await this.repository.markDocumentAvailable(
      principal,
      householdId,
      documentId,
      this.now().toISOString(),
      storedObject.versionId,
    );
    return publicMetadata(available);
  }

  async createDownload(principal: Principal, householdId: string, documentId: string) {
    await this.authoriseWrite(principal, householdId);
    const record = await this.requireDocument(householdId, documentId);
    if (record.status !== "AVAILABLE") {
      throw conflict("DOCUMENT_NOT_AVAILABLE", "This document is not available for download.");
    }
    let storedObject;
    try {
      storedObject = await this.storage.headObject(record.objectKey, record.versionId);
    } catch {
      throw serviceUnavailable("DOCUMENT_STORAGE_UNAVAILABLE", "The document could not be checked. Please try again.");
    }
    if (
      !storedObject ||
      storedObject.contentType !== record.contentType ||
      storedObject.sizeBytes !== record.sizeBytes
    ) {
      await this.deleteStoredObject(principal, householdId, record);
      throw notFound();
    }
    let downloadUrl: string;
    try {
      downloadUrl = await this.storage.createDownloadUrl(
        record.objectKey,
        record.versionId,
        record.contentType,
      );
    } catch {
      throw serviceUnavailable("DOCUMENT_STORAGE_UNAVAILABLE", "The document download could not be prepared. Please try again.");
    }
    return {
      downloadUrl,
      expiresAt: new Date(this.now().getTime() + DOCUMENT_URL_LIFETIME_SECONDS * 1000).toISOString(),
    };
  }

  async delete(principal: Principal, householdId: string, documentId: string): Promise<void> {
    await this.authoriseWrite(principal, householdId);
    const record = await this.requireDocument(householdId, documentId);
    if (record.status === "DELETED") {
      return;
    }
    await this.deleteStoredObject(principal, householdId, record);
  }

  private async authoriseWrite(principal: Principal, householdId: string): Promise<void> {
    const membership = await this.households.authoriseHousehold(principal, householdId);
    if (membership.role === "VIEWER") {
      throw forbidden();
    }
  }

  private async requireDocument(householdId: string, documentId: string): Promise<DocumentRecord> {
    const record = await this.repository.getDocument(documentId);
    if (!record || record.householdId !== householdId) {
      throw notFound();
    }
    return record;
  }

  private async deleteStoredObject(
    principal: Principal,
    householdId: string,
    record: DocumentRecord,
  ): Promise<void> {
    if (record.status === "DELETED") {
      return;
    }
    const pending = await this.repository.markDocumentDeletePending(
      principal,
      householdId,
      record.documentId,
      this.now().toISOString(),
    );
    try {
      await this.storage.deleteObject(pending.objectKey);
    } catch {
      throw serviceUnavailable("DOCUMENT_DELETE_PENDING", "The document is no longer available and deletion will need to be retried.");
    }
    await this.repository.markDocumentDeleted(pending.documentId, this.now().toISOString());
  }
}

function publicMetadata(record: DocumentRecord): DocumentMetadata {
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
