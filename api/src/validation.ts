import { badRequest, forbiddenUnverified, payloadTooLarge, unsupportedMediaType } from "./errors.js";
import type { HouseholdRole, InvitationRole, Principal } from "./types.js";

const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const ID_PATTERN = /^[A-Za-z0-9_-]{1,128}$/;
export const MAX_DOCUMENT_SIZE_BYTES = 10 * 1024 * 1024;
const DOCUMENT_TYPES: Record<string, string[]> = {
  "application/pdf": [".pdf"],
  "image/jpeg": [".jpg", ".jpeg"],
  "image/png": [".png"],
  "application/vnd.openxmlformats-officedocument.wordprocessingml.document": [".docx"],
};

export function principalFromClaims(value: unknown): Principal {
  if (!isRecord(value)) {
    throw new Error("Missing validated JWT claims.");
  }
  const sub = value.sub;
  if (typeof sub !== "string" || sub.length < 1 || sub.length > 128) {
    throw new Error("Missing validated JWT subject.");
  }
  const email = typeof value.email === "string" ? value.email.trim() : undefined;
  const emailVerified = value.email_verified === true || value.email_verified === "true";
  const displayName = typeof value.name === "string" ? value.name.trim().slice(0, 80) : undefined;
  return {
    sub,
    email: email || undefined,
    emailVerified,
    displayName: displayName || undefined,
  };
}

export function requireVerifiedEmail(principal: Principal): string {
  if (!principal.email || !principal.emailVerified) {
    throw forbiddenUnverified();
  }
  return normaliseEmail(principal.email);
}

export function normaliseEmail(value: string): string {
  const email = value.trim().toLocaleLowerCase("en-US");
  if (email.length > 254 || !EMAIL_PATTERN.test(email)) {
    throw badRequest("Check the email address.", { email: "Enter a valid email address." });
  }
  return email;
}

export function parseName(value: unknown, field = "name"): string {
  if (typeof value !== "string") {
    throw badRequest("Check the highlighted fields.", { [field]: "Enter a name." });
  }
  const name = value.trim();
  if (name.length < 1 || name.length > 80 || hasControlCharacters(name)) {
    throw badRequest("Check the highlighted fields.", {
      [field]: "Name must be between 1 and 80 characters and contain no control characters.",
    });
  }
  return name;
}

function hasControlCharacters(value: string): boolean {
  for (const character of value) {
    const code = character.charCodeAt(0);
    if (code <= 0x1f || code === 0x7f) {
      return true;
    }
  }
  return false;
}

export function parseId(value: string | undefined, field: string): string {
  if (!value || !ID_PATTERN.test(value)) {
    throw badRequest("The request contains an invalid identifier.", {
      [field]: "Identifier is invalid.",
    });
  }
  return value;
}

export function parseRole(value: unknown): HouseholdRole {
  if (value !== "OWNER" && value !== "MEMBER" && value !== "VIEWER") {
    throw badRequest("Check the highlighted fields.", { role: "Choose a valid household role." });
  }
  return value;
}

export function parseInvitationRole(value: unknown): InvitationRole {
  if (value !== "MEMBER" && value !== "VIEWER") {
    throw badRequest("Check the highlighted fields.", { role: "Invitations can be for Members or Viewers." });
  }
  return value;
}

export function parseActorNextRole(value: unknown): "OWNER" | "MEMBER" {
  if (value !== "OWNER" && value !== "MEMBER") {
    throw badRequest("Check the highlighted fields.", {
      actorNextRole: "Choose Owner or Member.",
    });
  }
  return value;
}

export function parseInvitationToken(value: unknown): string {
  if (typeof value !== "string" || value.length < 32 || value.length > 256 || !/^[A-Za-z0-9_-]+$/.test(value)) {
    throw badRequest("The invitation token is invalid.", { token: "Enter a valid invitation token." });
  }
  return value;
}

export function parseConfirmation(value: unknown): boolean {
  if (value !== true) {
    throw badRequest("Check the highlighted fields.", {
      confirmed: "You must acknowledge this action to continue.",
    });
  }
  return true;
}

export function parseDocumentUpload(
  value: Record<string, unknown>,
  maxSizeBytes = MAX_DOCUMENT_SIZE_BYTES,
): {
  fileName: string;
  contentType: string;
  sizeBytes: number;
  tripId?: string;
} {
  const fileName = value.fileName;
  if (typeof fileName !== "string" || fileName.trim().length < 1 ||
      fileName.trim().length > 255 || /[\\/]/.test(fileName) || hasControlCharacters(fileName)) {
    throw badRequest("Check the highlighted fields.", {
      fileName: "Enter a file name up to 255 characters without path separators.",
    });
  }
  const contentType = value.contentType;
  if (typeof contentType !== "string" || !Object.hasOwn(DOCUMENT_TYPES, contentType)) {
    throw unsupportedMediaType();
  }
  const extension = fileName.trim().slice(fileName.lastIndexOf(".")).toLocaleLowerCase("en-US");
  if (!DOCUMENT_TYPES[contentType]?.includes(extension)) {
    throw unsupportedMediaType();
  }
  const sizeBytes = value.sizeBytes;
  if (typeof sizeBytes !== "number" || !Number.isSafeInteger(sizeBytes) || sizeBytes < 1) {
    throw badRequest("Check the highlighted fields.", {
      sizeBytes: "Enter a positive whole number of bytes.",
    });
  }
  if (sizeBytes > maxSizeBytes) {
    throw payloadTooLarge();
  }
  const tripId = value.tripId === undefined ? undefined : parseId(
    typeof value.tripId === "string" ? value.tripId : undefined,
    "tripId",
  );
  return {
    fileName: fileName.trim(),
    contentType,
    sizeBytes,
    ...(tripId ? { tripId } : {}),
  };
}

export function parsePageLimit(value: string | undefined): number {
  if (value === undefined) {
    return 25;
  }
  if (!/^\d+$/.test(value)) {
    throw badRequest("The page size is invalid.", { limit: "Use a number from 1 to 100." });
  }
  const limit = Number(value);
  if (!Number.isInteger(limit) || limit < 1 || limit > 100) {
    throw badRequest("The page size is invalid.", { limit: "Use a number from 1 to 100." });
  }
  return limit;
}

export function parseCursor(value: string | undefined): string | undefined {
  if (!value) {
    return undefined;
  }
  if (value.length > 2048 || !/^[A-Za-z0-9_-]+$/.test(value)) {
    throw badRequest("The page cursor is invalid.");
  }
  return value;
}

export function parseObjectBody(body: string | undefined): Record<string, unknown> {
  if (!body) {
    throw badRequest("A JSON request body is required.");
  }
  let value: unknown;
  try {
    value = JSON.parse(body);
  } catch {
    throw badRequest("The request body must be valid JSON.");
  }
  if (!isRecord(value)) {
    throw badRequest("The request body must be a JSON object.");
  }
  return value;
}

export function assertBodyKeys(body: Record<string, unknown>, allowed: string[]): void {
  const unknown = Object.keys(body).filter((key) => !allowed.includes(key));
  if (unknown.length > 0) {
    throw badRequest("The request contains unsupported fields.", {
      [unknown[0] ?? "body"]: "Remove unsupported fields.",
    });
  }
}

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
