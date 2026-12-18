import { authService, type AuthService } from "./authService";
import type { HouseholdRole } from "../domain/types";

export interface ApiUserProfile {
  userId: string;
  displayName?: string;
  email?: string;
}

export interface ApiHousehold {
  householdId: string;
  name: string;
  status: "ACTIVE" | "DELETION_PENDING" | "DELETED";
  createdAt: string;
  updatedAt: string;
}

export interface ApiMembership {
  householdId: string;
  userId: string;
  role: HouseholdRole;
  status: "ACTIVE" | "REMOVED";
  joinedAt: string;
  displayName?: string;
}

export interface ApiInvitation {
  invitationId: string;
  householdId: string;
  email: string;
  role: "MEMBER" | "VIEWER";
  status: "PENDING";
  expiresAt: string;
  token?: string;
  invitationUrl?: string;
}

export interface ApiHouseholdWithMembership {
  household: ApiHousehold;
  membership: ApiMembership;
}

export interface ApiPage<T> {
  items: T[];
  nextCursor?: string;
}

export interface ApiOwnershipTransfer {
  targetMembership: ApiMembership;
  actorMembership: ApiMembership;
}

export class ApiError extends Error {
  readonly statusCode: number;
  readonly code: string;

  constructor(
    statusCode: number,
    code: string,
    message: string,
  ) {
    super(message);
    this.name = "ApiError";
    this.statusCode = statusCode;
    this.code = code;
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export class HouseholdApi {
  private readonly baseUrl: string;
  private readonly auth: AuthService;
  private readonly fetcher: typeof fetch;

  constructor(
    baseUrl: string,
    auth: AuthService,
    fetcher: typeof fetch = (input, init) => fetch(input, init),
  ) {
    this.baseUrl = baseUrl;
    this.auth = auth;
    this.fetcher = fetcher;
  }

  getProfile(): Promise<ApiUserProfile> {
    return this.request("/me");
  }

  listHouseholds(): Promise<ApiPage<ApiHouseholdWithMembership>> {
    return this.request("/me/households");
  }

  createHousehold(name: string): Promise<ApiHouseholdWithMembership> {
    return this.request("/households", { method: "POST", body: { name } });
  }

  getHousehold(householdId: string): Promise<ApiHousehold> {
    return this.request(`/households/${encodeURIComponent(householdId)}`);
  }

  listMembers(householdId: string): Promise<ApiPage<ApiMembership>> {
    return this.request(`/households/${encodeURIComponent(householdId)}/members`);
  }

  listInvitations(householdId: string): Promise<ApiPage<ApiInvitation>> {
    return this.request(`/households/${encodeURIComponent(householdId)}/invitations`);
  }

  invite(householdId: string, email: string, role: "MEMBER" | "VIEWER"): Promise<ApiInvitation> {
    return this.request(`/households/${encodeURIComponent(householdId)}/invitations`, {
      method: "POST",
      body: { email, role },
    });
  }

  revokeInvitation(householdId: string, invitationId: string): Promise<void> {
    return this.request(`/households/${encodeURIComponent(householdId)}/invitations/${encodeURIComponent(invitationId)}`, {
      method: "DELETE",
    });
  }

  changeMemberRole(householdId: string, userId: string, role: HouseholdRole): Promise<ApiMembership> {
    return this.request(`/households/${encodeURIComponent(householdId)}/members/${encodeURIComponent(userId)}`, {
      method: "PATCH",
      body: { role },
    });
  }

  removeMember(householdId: string, userId: string): Promise<void> {
    return this.request(`/households/${encodeURIComponent(householdId)}/members/${encodeURIComponent(userId)}`, {
      method: "DELETE",
    });
  }

  leaveHousehold(householdId: string): Promise<void> {
    return this.request(`/households/${encodeURIComponent(householdId)}/members/me`, {
      method: "DELETE",
    });
  }

  transferOwnership(
    householdId: string,
    targetUserId: string,
    actorNextRole: "OWNER" | "MEMBER",
  ): Promise<ApiOwnershipTransfer> {
    return this.request(`/households/${encodeURIComponent(householdId)}/ownership-transfers`, {
      method: "POST",
      body: { targetUserId, actorNextRole },
    });
  }

  acceptInvitation(token: string): Promise<ApiHouseholdWithMembership> {
    return this.request("/invitations/accept", { method: "POST", body: { token } });
  }

  deleteHousehold(householdId: string, householdName: string): Promise<{ householdId: string; message: string }> {
    return this.request(`/households/${encodeURIComponent(householdId)}`, {
      method: "DELETE",
      body: { householdName, confirmed: true },
    });
  }

  private async request<T>(
    path: string,
    options: { method?: string; body?: unknown } = {},
  ): Promise<T> {
    if (!this.baseUrl) {
      throw new Error("The household API is not configured for this environment.");
    }
    const token = await this.auth.getApiToken();
    if (!token) {
      throw new ApiError(401, "UNAUTHENTICATED", "Please sign in to continue.");
    }
    const response = await this.fetcher(`${this.baseUrl.replace(/\/+$/, "")}/v1${path}`, {
      method: options.method ?? "GET",
      headers: {
        authorization: `Bearer ${token}`,
        accept: "application/json",
        ...(options.body === undefined ? {} : { "content-type": "application/json" }),
      },
      ...(options.body === undefined ? {} : { body: JSON.stringify(options.body) }),
      cache: "no-store",
    });
    if (response.status === 204) {
      return undefined as T;
    }
    let responseBody: unknown;
    try {
      responseBody = await response.json();
    } catch {
      throw new ApiError(response.status, "INVALID_RESPONSE", "The service returned an invalid response.");
    }
    if (!response.ok) {
      const error = isRecord(responseBody) && isRecord(responseBody.error) ? responseBody.error : {};
      if (response.status === 401) {
        this.auth.clearLocalSession();
      }
      throw new ApiError(
        response.status,
        typeof error.code === "string" ? error.code : "REQUEST_FAILED",
        typeof error.message === "string" ? error.message : "The request could not be completed.",
      );
    }
    return responseBody as T;
  }
}

const householdApiBaseUrl = import.meta.env.VITE_API_BASE_URL ?? "";

export const householdApi = new HouseholdApi(householdApiBaseUrl, authService);
