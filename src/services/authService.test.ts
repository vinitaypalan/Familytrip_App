import { describe, expect, it, vi } from "vitest";
import { AuthService, safeReturnPath } from "./authService";

class TestStorage {
  private readonly values = new Map<string, string>();

  getItem(key: string): string | null {
    return this.values.get(key) ?? null;
  }

  setItem(key: string, value: string): void {
    this.values.set(key, value);
  }

  removeItem(key: string): void {
    this.values.delete(key);
  }
}

const config = {
  region: "eu-west-2",
  clientId: "public-client-id",
  domain: "https://familytrip.auth.eu-west-2.amazoncognito.com",
  callbackPath: "/auth/callback",
  logoutPath: "/",
};

describe("Cognito OAuth service", () => {
  it("uses state and an S256 PKCE challenge without a browser client secret", async () => {
    const storage = new TestStorage();
    const service = new AuthService(config, storage, fetch, window.crypto);
    const url = new URL(await service.createAuthorisationUrl("/invitations/accept"));

    expect(url.searchParams.get("response_type")).toBe("code");
    expect(url.searchParams.get("code_challenge_method")).toBe("S256");
    expect(url.searchParams.get("code_challenge")).toMatch(/^[A-Za-z0-9_-]+$/);
    expect(url.searchParams.get("state")).toBe(storage.getItem("familytrip.auth.state"));
    expect(url.searchParams.has("client_secret")).toBe(false);
    expect(storage.getItem("familytrip.auth.verifier")).toMatch(/^[A-Za-z0-9_-]+$/);
    expect(storage.getItem("familytrip.auth.returnTo")).toBe("/invitations/accept");
  });

  it("rejects a mismatched OAuth state before exchanging the code", async () => {
    const fetcher = vi.fn<typeof fetch>();
    const service = new AuthService(config, new TestStorage(), fetcher, window.crypto, Date.now, () => {}, () => {});

    await expect(service.completeSignIn("https://familytrip.test/auth/callback?code=abc&state=wrong"))
      .rejects.toThrow("The sign-in response could not be verified.");
    expect(fetcher).not.toHaveBeenCalled();
  });

  it("exchanges a valid code with its PKCE verifier and restores only a safe local path", async () => {
    const storage = new TestStorage();
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue({
      ok: true,
      json: async () => ({
        id_token: "identity-token",
        access_token: "access-token",
        refresh_token: "refresh-token",
        token_type: "Bearer",
        expires_in: 3600,
      }),
    } as Response);
    const service = new AuthService(config, storage, fetcher, window.crypto, Date.now, () => {}, () => {});
    await service.createAuthorisationUrl("/invitations/accept");
    const state = storage.getItem("familytrip.auth.state");
    const verifier = storage.getItem("familytrip.auth.verifier");

    const returnTo = await service.completeSignIn(
      `https://familytrip.test/auth/callback?code=one-time-code&state=${state}`,
    );

    expect(returnTo).toBe("/invitations/accept");
    expect(fetcher).toHaveBeenCalledTimes(1);
    const requestBody = fetcher.mock.calls[0]?.[1]?.body;
    expect(requestBody).toBeInstanceOf(URLSearchParams);
    expect((requestBody as URLSearchParams).get("code_verifier")).toBe(verifier);
    expect((requestBody as URLSearchParams).get("client_secret")).toBeNull();
    expect(storage.getItem("familytrip.auth.refresh")).toBe("refresh-token");
    expect(await service.getApiToken()).toBe("identity-token");
  });

  it("rejects external or protocol-relative post-login return paths", () => {
    expect(safeReturnPath("https://attacker.example")).toBe("/dashboard");
    expect(safeReturnPath("//attacker.example")).toBe("/dashboard");
    expect(safeReturnPath("/households?next=1")).toBe("/households?next=1");
  });
});
