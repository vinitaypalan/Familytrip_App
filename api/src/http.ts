import type { APIGatewayProxyEventV2, APIGatewayProxyStructuredResultV2 } from "aws-lambda";
import { HttpError, notFound, unauthorised, badRequest } from "./errors.js";
import type { DocumentService } from "./documentService.js";
import type { HouseholdService } from "./householdService.js";
import { assertBodyKeys, parseActorNextRole, parseCursor, parseConfirmation, parseId, parseInvitationToken, parseName, parseObjectBody, parsePageLimit, parseRole, principalFromClaims, normaliseEmail } from "./validation.js";

export interface ApiDependencies {
  households: HouseholdService;
  documents: DocumentService;
}

export async function handleRequest(
  event: APIGatewayProxyEventV2,
  dependencies: ApiDependencies,
): Promise<APIGatewayProxyStructuredResultV2> {
  const requestId = event.requestContext.requestId ?? "unknown";

  // Handle CORS preflight OPTIONS requests without authentication
  const method = event.requestContext.http.method.toUpperCase();
  if (method === "OPTIONS") {
    return { statusCode: 204, headers: corsResponseHeaders(requestId) };
  }

  try {
    let principal;
    try {
      const requestContext = event.requestContext as typeof event.requestContext & {
        authorizer?: { jwt?: { claims?: unknown } };
      };
      principal = principalFromClaims(requestContext.authorizer?.jwt?.claims);
    } catch {
      throw unauthorised();
    }

    const result = await dispatch(event, principal, dependencies.households, dependencies.documents);
    if (result.statusCode === 204) {
      return { statusCode: 204, headers: responseHeaders(requestId) };
    }
    return {
      statusCode: result.statusCode,
      headers: responseHeaders(requestId),
      body: JSON.stringify(result.body),
    };
  } catch (issue) {
    if (issue instanceof HttpError) {
      return {
        statusCode: issue.statusCode,
        headers: responseHeaders(requestId),
        body: JSON.stringify({
          error: {
            code: issue.code,
            message: issue.message,
            requestId,
            ...(issue.fieldErrors ? { fieldErrors: issue.fieldErrors } : {}),
          },
        }),
      };
    }
    console.error(JSON.stringify({
      requestId,
      operation: event.requestContext.routeKey ?? "unmatched",
      errorName: issue instanceof Error ? issue.name : "UnknownError",
    }));
    return {
      statusCode: 500,
      headers: responseHeaders(requestId),
      body: JSON.stringify({
        error: {
          code: "INTERNAL_ERROR",
          message: "Something went wrong. Please try again.",
          requestId,
        },
      }),
    };
  }
}

async function dispatch(
  event: APIGatewayProxyEventV2,
  principal: ReturnType<typeof principalFromClaims>,
  service: HouseholdService,
  documents: DocumentService,
): Promise<{ statusCode: number; body?: unknown }> {
  const method = event.requestContext.http.method.toUpperCase();
  const path = event.rawPath;

  if (method === "GET" && path === "/v1/me") {
    return { statusCode: 200, body: await service.getProfile(principal) };
  }
  if (method === "GET" && path === "/v1/me/households") {
    return {
      statusCode: 200,
      body: await service.listHouseholds(
        principal,
        parsePageLimit(event.queryStringParameters?.limit),
        parseCursor(event.queryStringParameters?.cursor),
      ),
    };
  }
  if (method === "POST" && path === "/v1/households") {
    const body = requestBody(event);
    assertBodyKeys(body, ["name"]);
    return { statusCode: 201, body: await service.createHousehold(principal, parseName(body.name)) };
  }
  if (method === "POST" && path === "/v1/invitations/accept") {
    const body = requestBody(event);
    assertBodyKeys(body, ["token"]);
    return { statusCode: 200, body: await service.acceptInvitation(principal, parseInvitationToken(body.token)) };
  }

  const pathMatch = path.match(/^\/v1\/households\/([^/]+)(?:\/(.*))?$/);
  if (!pathMatch) {
    throw notFound();
  }
  const householdId = parseId(decodePathSegment(pathMatch[1]), "householdId");
  const remainder = pathMatch[2] ?? "";

  if (method === "GET" && remainder === "") {
    return { statusCode: 200, body: await service.getHousehold(principal, householdId) };
  }
  if (method === "PATCH" && remainder === "") {
    const body = requestBody(event);
    assertBodyKeys(body, ["name"]);
    return { statusCode: 200, body: await service.renameHousehold(principal, householdId, body.name) };
  }
  if (method === "DELETE" && remainder === "") {
    const body = requestBody(event);
    assertBodyKeys(body, ["householdName", "confirmed"]);
    const householdName = parseName(body.householdName, "householdName");
    parseConfirmation(body.confirmed);
    const deletion = await service.deleteHousehold(principal, householdId, householdName);
    return { statusCode: 200, body: deletion };
  }
  if (method === "GET" && remainder === "members") {
    return {
      statusCode: 200,
      body: await service.listMembers(
        principal,
        householdId,
        parsePageLimit(event.queryStringParameters?.limit),
        parseCursor(event.queryStringParameters?.cursor),
      ),
    };
  }
  if (method === "DELETE" && remainder === "members/me") {
    await service.leaveHousehold(principal, householdId);
    return { statusCode: 204 };
  }
  if (method === "PATCH" && remainder.startsWith("members/")) {
    const targetUserId = parseId(decodePathSegment(remainder.slice("members/".length)), "userId");
    const body = requestBody(event);
    assertBodyKeys(body, ["role"]);
    return {
      statusCode: 200,
      body: await service.changeMemberRole(principal, householdId, targetUserId, parseRole(body.role)),
    };
  }
  if (method === "DELETE" && remainder.startsWith("members/")) {
    const targetUserId = parseId(decodePathSegment(remainder.slice("members/".length)), "userId");
    await service.removeMember(principal, householdId, targetUserId);
    return { statusCode: 204 };
  }
  if (method === "POST" && remainder === "ownership-transfers") {
    const body = requestBody(event);
    assertBodyKeys(body, ["targetUserId", "actorNextRole"]);
    return {
      statusCode: 200,
      body: await service.transferOwnership(
        principal,
        householdId,
        parseId(typeof body.targetUserId === "string" ? body.targetUserId : undefined, "targetUserId"),
        parseActorNextRole(body.actorNextRole),
      ),
    };
  }
  if (method === "GET" && remainder === "invitations") {
    return {
      statusCode: 200,
      body: await service.listInvitations(
        principal,
        householdId,
        parsePageLimit(event.queryStringParameters?.limit),
        parseCursor(event.queryStringParameters?.cursor),
      ),
    };
  }
  if (method === "POST" && remainder === "invitations") {
    const body = requestBody(event);
    assertBodyKeys(body, ["email", "role"]);
    return {
      statusCode: 201,
      body: await service.invite(principal, householdId, body.email, body.role),
    };
  }
  if (method === "POST" && remainder === "documents/uploads") {
    const body = requestBody(event);
    assertBodyKeys(body, ["fileName", "contentType", "sizeBytes", "tripId"]);
    return {
      statusCode: 201,
      body: await documents.createUpload(principal, householdId, body),
    };
  }
  if (method === "GET" && remainder === "documents") {
    const tripId = event.queryStringParameters?.tripId;
    return {
      statusCode: 200,
      body: await documents.list(
        principal,
        householdId,
        tripId === undefined ? undefined : parseId(tripId, "tripId"),
        parsePageLimit(event.queryStringParameters?.limit),
        parseCursor(event.queryStringParameters?.cursor),
      ),
    };
  }
  const documentMatch = remainder.match(/^documents\/([^/]+)(?:\/(complete|download))?$/);
  if (documentMatch) {
    const documentId = parseId(decodePathSegment(documentMatch[1]), "documentId");
    const action = documentMatch[2];
    if (method === "POST" && action === "complete") {
      return {
        statusCode: 200,
        body: await documents.completeUpload(principal, householdId, documentId),
      };
    }
    if (method === "POST" && action === "download") {
      return {
        statusCode: 200,
        body: await documents.createDownload(principal, householdId, documentId),
      };
    }
    if (method === "DELETE" && !action) {
      await documents.delete(principal, householdId, documentId);
      return { statusCode: 204 };
    }
  }
  if (method === "DELETE" && remainder.startsWith("invitations/")) {
    const invitationId = parseId(decodePathSegment(remainder.slice("invitations/".length)), "invitationId");
    await service.revokeInvitation(principal, householdId, invitationId);
    return { statusCode: 204 };
  }
  if (method === "DELETE" && remainder.startsWith("pending-members/")) {
    const rawEmail = decodePathSegment(remainder.slice("pending-members/".length));
    if (!rawEmail) {
      throw badRequest("Invalid email in URL path.", { email: "Email is required." });
    }
    const normalisedEmail = normaliseEmail(rawEmail);
    await service.revokePendingMembership(principal, householdId, normalisedEmail);
    return { statusCode: 204 };
  }
  throw notFound();
}

function requestBody(event: APIGatewayProxyEventV2): Record<string, unknown> {
  let body = event.body;
  if (event.isBase64Encoded && body) {
    body = Buffer.from(body, "base64").toString("utf8");
  }
  return parseObjectBody(body);
}

function decodePathSegment(value: string | undefined): string | undefined {
  if (!value) {
    return undefined;
  }
  try {
    return decodeURIComponent(value);
  } catch {
    return undefined;
  }
}

function responseHeaders(requestId: string): Record<string, string> {
  return {
    "content-type": "application/json; charset=utf-8",
    "cache-control": "no-store",
    "x-request-id": requestId,
  };
}

function corsResponseHeaders(requestId: string): Record<string, string> {
  return {
    "access-control-allow-origin": "https://drkoujojzbhjw.cloudfront.net",
    "access-control-allow-methods": "DELETE,GET,OPTIONS,PATCH,POST",
    "access-control-allow-headers": "authorization,content-type",
    "access-control-max-age": "600",
    "x-request-id": requestId,
  };
}


