interface CognitoConfig {
  region: string;
  clientId: string;
  domain: string;
  callbackPath: string;
  logoutPath: string;
}

interface StorageLike {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
}

interface TokenResponse {
  id_token: string;
  access_token: string;
  refresh_token?: string;
  expires_in: number;
  token_type: string;
}

const STORAGE_KEYS = {
  refreshToken: "familytrip.auth.refresh",
  state: "familytrip.auth.state",
  verifier: "familytrip.auth.verifier",
  returnTo: "familytrip.auth.returnTo",
  pendingEmail: "familytrip.auth.pendingEmail",
  recoveryEmail: "familytrip.auth.recoveryEmail",
  invitationToken: "familytrip.invitation.pending",
} as const;

export class AuthService {
  private apiToken: string | null = null;
  private apiTokenExpiresAt = 0;
  private readonly config: CognitoConfig;
  private readonly storage: StorageLike;
  private readonly fetcher: typeof fetch;
  private readonly cryptoProvider: Crypto;
  private readonly now: () => number;
  private readonly redirect: (url: string) => void;
  private readonly scrubUrl: () => void;

  constructor(
    config: CognitoConfig,
    storage: StorageLike,
    fetcher: typeof fetch = (input, init) => fetch(input, init),
    cryptoProvider: Crypto = crypto,
    now: () => number = Date.now,
    redirect: (url: string) => void = (url) => window.location.assign(url),
    scrubUrl: () => void = () => window.history.replaceState({}, "", window.location.pathname),
  ) {
    this.config = config;
    this.storage = storage;
    this.fetcher = fetcher;
    this.cryptoProvider = cryptoProvider;
    this.now = now;
    this.redirect = redirect;
    this.scrubUrl = scrubUrl;
  }

  getInvitationToken(): string | null {
    const fragment = window.location.hash;
    const token = new URLSearchParams(fragment.replace(/^#/, "")).get("token");
    if (token) {
      this.storage.setItem(STORAGE_KEYS.invitationToken, token);
      this.scrubUrl();
    }
    return this.storage.getItem(STORAGE_KEYS.invitationToken);
  }

  consumeInvitationToken(): string | null {
    const token = this.getInvitationToken();
    this.storage.removeItem(STORAGE_KEYS.invitationToken);
    return token;
  }

  async signUp(name: string, email: string, password: string): Promise<void> {
    const normalisedEmail = email.trim();
    await this.cognitoRequest("SignUp", {
      ClientId: this.requireClientId(),
      Username: normalisedEmail,
      Password: password,
      UserAttributes: [
        { Name: "email", Value: normalisedEmail },
        { Name: "name", Value: name.trim() },
      ],
    });
    this.storage.setItem(STORAGE_KEYS.pendingEmail, normalisedEmail);
  }

  async confirmSignUp(email: string, code: string): Promise<void> {
    await this.cognitoRequest("ConfirmSignUp", {
      ClientId: this.requireClientId(),
      Username: email.trim(),
      ConfirmationCode: code.trim(),
    });
    this.storage.removeItem(STORAGE_KEYS.pendingEmail);
  }

  async requestPasswordReset(email: string): Promise<void> {
    const normalisedEmail = email.trim();
    await this.cognitoRequest("ForgotPassword", {
      ClientId: this.requireClientId(),
      Username: normalisedEmail,
    });
    this.storage.setItem(STORAGE_KEYS.recoveryEmail, normalisedEmail);
  }

  async confirmPasswordReset(email: string, code: string, newPassword: string): Promise<void> {
    await this.cognitoRequest("ConfirmForgotPassword", {
      ClientId: this.requireClientId(),
      Username: email.trim(),
      ConfirmationCode: code.trim(),
      Password: newPassword,
    });
    this.storage.removeItem(STORAGE_KEYS.recoveryEmail);
  }

  getPendingEmail(): string {
    return this.storage.getItem(STORAGE_KEYS.pendingEmail) ?? "";
  }

  getRecoveryEmail(): string {
    return this.storage.getItem(STORAGE_KEYS.recoveryEmail) ?? "";
  }

  async createAuthorisationUrl(returnTo?: string): Promise<string> {
    this.assertConfigured();
    const state = randomBase64Url(this.cryptoProvider, 32);
    const verifier = randomBase64Url(this.cryptoProvider, 64);
    const challenge = await this.pkceChallenge(verifier);
    this.storage.setItem(STORAGE_KEYS.state, state);
    this.storage.setItem(STORAGE_KEYS.verifier, verifier);
    this.storage.setItem(STORAGE_KEYS.returnTo, safeReturnPath(returnTo));

    const url = new URL(`${this.domain}/oauth2/authorize`);
    url.search = new URLSearchParams({
      response_type: "code",
      client_id: this.config.clientId,
      redirect_uri: this.callbackUrl(),
      scope: "openid email profile",
      state,
      code_challenge: challenge,
      code_challenge_method: "S256",
    }).toString();
    return url.toString();
  }

  async beginSignIn(returnTo?: string): Promise<void> {
    this.redirect(await this.createAuthorisationUrl(returnTo));
  }

  async completeSignIn(callbackUrl = window.location.href): Promise<string | null> {
    const callback = new URL(callbackUrl);
    const error = callback.searchParams.get("error");
    const code = callback.searchParams.get("code");
    const returnedState = callback.searchParams.get("state");
    if (!error && !code && !returnedState) {
      return null;
    }
    this.scrubUrl();
    if (error) {
      this.clearOAuthState();
      throw new Error(error === "access_denied" ? "Sign-in was cancelled." : "Sign-in could not be completed.");
    }
    const expectedState = this.storage.getItem(STORAGE_KEYS.state);
    const verifier = this.storage.getItem(STORAGE_KEYS.verifier);

    // Temporary diagnostic logging - remove after investigation
    console.log({
      authorizationCodePresent: !!code,
      returnedStatePresent: !!returnedState,
      expectedStatePresent: !!expectedState,
      verifierPresent: !!verifier,
      stateMatches: returnedState && expectedState ? returnedState === expectedState : null,
    });
    this.clearOAuthState();
    if (!code || !returnedState || !expectedState || returnedState !== expectedState || !verifier) {
      throw new Error("The sign-in response could not be verified. Please try again.");
    }

    const response = await this.fetcher(`${this.domain}/oauth2/token`, {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        grant_type: "authorization_code",
        client_id: this.config.clientId,
        code,
        redirect_uri: this.callbackUrl(),
        code_verifier: verifier,
      }),
    });
    const tokens = await readTokenResponse(response);
    this.saveTokens(tokens);
    return this.consumeReturnPath();
  }

  async getApiToken(): Promise<string | null> {
    if (this.apiToken && this.apiTokenExpiresAt > this.now() + 30_000) {
      return this.apiToken;
    }
    const refreshToken = this.storage.getItem(STORAGE_KEYS.refreshToken);
    if (!refreshToken) {
      this.clearLocalSession();
      return null;
    }
    const response = await this.fetcher(`${this.domain}/oauth2/token`, {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        grant_type: "refresh_token",
        client_id: this.config.clientId,
        refresh_token: refreshToken,
      }),
    });
    if (!response.ok) {
      this.clearLocalSession();
      throw new Error("Your session has expired. Please sign in again.");
    }
    const tokens = await readTokenResponse(response);
    this.saveTokens(tokens, false);
    return this.apiToken;
  }

  async signOut(): Promise<void> {
    const refreshToken = this.storage.getItem(STORAGE_KEYS.refreshToken);
    if (refreshToken) {
      const response = await this.fetcher(`${this.domain}/oauth2/revoke`, {
        method: "POST",
        headers: { "content-type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams({
          client_id: this.requireClientId(),
          token: refreshToken,
        }),
      });
      if (!response.ok) {
        throw new Error("Sign-out could not be completed. Please try again.");
      }
    }
    this.clearLocalSession();
    const logoutUrl = new URL(`${this.domain}/logout`);
    logoutUrl.search = new URLSearchParams({
      client_id: this.requireClientId(),
      logout_uri: this.logoutUrl(),
    }).toString();
    this.redirect(logoutUrl.toString());
  }

  clearLocalSession(): void {
    this.apiToken = null;
    this.apiTokenExpiresAt = 0;
    this.storage.removeItem(STORAGE_KEYS.refreshToken);
    this.clearOAuthState();
  }

  private async cognitoRequest(target: string, body: Record<string, unknown>): Promise<void> {
    const response = await this.fetcher(`https://cognito-idp.${this.config.region}.amazonaws.com/`, {
      method: "POST",
      headers: {
        "content-type": "application/x-amz-json-1.1",
        "x-amz-target": `AWSCognitoIdentityProviderService.${target}`,
      },
      body: JSON.stringify(body),
    });
    if (response.ok) {
      return;
    }
    let responseBody: Record<string, unknown> = {};
    try {
      const value: unknown = await response.json();
      if (typeof value === "object" && value !== null) {
        responseBody = value as Record<string, unknown>;
      }
    } catch {
      throw new Error("The identity service returned an invalid response.");
    }
    throw new Error(cognitoMessage(responseBody.__type ?? responseBody.code));
  }

  private async pkceChallenge(verifier: string): Promise<string> {
    const digest = await this.cryptoProvider.subtle.digest(
      "SHA-256",
      new TextEncoder().encode(verifier),
    );
    return base64Url(new Uint8Array(digest));
  }

  private saveTokens(tokens: TokenResponse, saveRefreshToken = true): void {
    if (!tokens.id_token || tokens.token_type.toLowerCase() !== "bearer" ||
        !Number.isFinite(tokens.expires_in) || tokens.expires_in <= 0) {
      throw new Error("The identity service returned an invalid token response.");
    }
    if (saveRefreshToken && !tokens.refresh_token) {
      throw new Error("The sign-in response did not include a session refresh token.");
    }
    this.apiToken = tokens.id_token;
    this.apiTokenExpiresAt = this.now() + tokens.expires_in * 1000;
    if (tokens.refresh_token) {
      this.storage.setItem(STORAGE_KEYS.refreshToken, tokens.refresh_token);
    }
  }

  private consumeReturnPath(): string {
    const destination = this.storage.getItem(STORAGE_KEYS.returnTo);
    this.storage.removeItem(STORAGE_KEYS.returnTo);
    return safeReturnPath(destination);
  }

  private clearOAuthState(): void {
    this.storage.removeItem(STORAGE_KEYS.state);
    this.storage.removeItem(STORAGE_KEYS.verifier);
  }

  private assertConfigured(): void {
    if (!this.config.clientId || !this.config.region || !this.config.domain) {
      throw new Error("Authentication is not configured for this environment.");
    }
  }

  private requireClientId(): string {
    this.assertConfigured();
    return this.config.clientId;
  }

  private get domain(): string {
    const value = this.config.domain.replace(/\/+$/, "");
    return value.startsWith("https://") ? value : `https://${value}`;
  }

  private callbackUrl(): string {
    return new URL(this.config.callbackPath, window.location.origin).toString();
  }

  private logoutUrl(): string {
    return new URL(this.config.logoutPath, window.location.origin).toString();
  }
}

export function safeReturnPath(value: string | null | undefined): string {
  if (!value || !value.startsWith("/") || value.startsWith("//")) {
    return "/dashboard";
  }
  try {
    const url = new URL(value, "https://familytrip.invalid");
    if (url.origin !== "https://familytrip.invalid") {
      return "/dashboard";
    }
    return `${url.pathname}${url.search}${url.hash}`;
  } catch {
    return "/dashboard";
  }
}

async function readTokenResponse(response: Response): Promise<TokenResponse> {
  let value: unknown;
  try {
    value = await response.json();
  } catch {
    throw new Error("The identity service returned an invalid response.");
  }
  if (!response.ok) {
    throw new Error("Sign-in could not be completed. Please try again.");
  }
  if (typeof value !== "object" || value === null ||
      typeof (value as Record<string, unknown>).access_token !== "string" ||
      typeof (value as Record<string, unknown>).id_token !== "string" ||
      typeof (value as Record<string, unknown>).expires_in !== "number" ||
      typeof (value as Record<string, unknown>).token_type !== "string") {
    throw new Error("The identity service returned an invalid token response.");
  }
  return value as TokenResponse;
}

function cognitoMessage(errorType: unknown): string {
  const code = typeof errorType === "string" ? errorType.split("#").pop() : "";
  switch (code) {
    case "InvalidPasswordException":
      return "Choose a stronger password that meets the password requirements.";
    case "CodeMismatchException":
      return "That verification code is incorrect.";
    case "ExpiredCodeException":
      return "That verification code has expired. Request a new one.";
    case "LimitExceededException":
    case "TooManyRequestsException":
      return "Too many attempts. Wait a little while and try again.";
    case "UsernameExistsException":
      return "An account could not be created with those details.";
    case "UserNotFoundException":
    case "NotAuthorizedException":
      return "Those details could not be verified.";
    default:
      return "The identity service could not complete your request.";
  }
}

function randomBase64Url(cryptoProvider: Crypto, byteLength: number): string {
  const bytes = new Uint8Array(byteLength);
  cryptoProvider.getRandomValues(bytes);
  return base64Url(bytes);
}

function base64Url(bytes: Uint8Array): string {
  let binary = "";
  for (const byte of bytes) {
    binary += String.fromCharCode(byte);
  }
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

const browserConfig: CognitoConfig = {
  region: import.meta.env.VITE_COGNITO_REGION ?? "",
  clientId: import.meta.env.VITE_COGNITO_CLIENT_ID ?? "",
  domain: import.meta.env.VITE_COGNITO_DOMAIN ?? "",
  callbackPath: "/auth/callback",
  logoutPath: "/",
};

export const authService = new AuthService(
  browserConfig,
  window.sessionStorage,
);


