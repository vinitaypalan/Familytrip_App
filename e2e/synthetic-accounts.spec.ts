import { expect, test, type Page, type Request, type Route } from "@playwright/test";

type HouseholdRole = "OWNER" | "MEMBER" | "VIEWER";

interface SyntheticAccount {
  userId: string;
  name: string;
  email: string;
  role: HouseholdRole;
}

interface HouseholdEntry {
  household: {
    householdId: string;
    name: string;
    status: "ACTIVE";
    createdAt: string;
    updatedAt: string;
  };
  membership: {
    householdId: string;
    userId: string;
    role: HouseholdRole;
    status: "ACTIVE";
    joinedAt: string;
    displayName: string;
  };
}

interface SyntheticInvitation {
  invitationId: string;
  householdId: string;
  email: string;
  role: "MEMBER" | "VIEWER";
  status: "PENDING";
  expiresAt: string;
}

const cognitoDomain = "https://familytrip-test.auth.eu-west-2.amazoncognito.com";
const apiDomain = "https://familytrip-api.example.test";
const testOrigin = "http://127.0.0.1:4173";
const householdId = "household-synthetic";

test("synthetic Owner signs in, creates a household, invites a Viewer and signs out", async ({ page }) => {
  const account: SyntheticAccount = {
    userId: "owner-synthetic",
    name: "Owner Synthetic",
    email: "owner@example.test",
    role: "OWNER",
  };
  await configureSyntheticServices(page, account, false);

  await signIn(page);
  await page.getByRole("link", { name: "Households", exact: true }).click();
  await page.getByLabel("Household name").fill("Synthetic household");
  await page.getByRole("button", { name: "Create household" }).click();
  await expect(page.getByRole("heading", { name: "Welcome to Synthetic household." })).toBeVisible();

  await page.getByRole("link", { name: "Members", exact: true }).click();
  await expect(page.getByRole("heading", { name: "Invite someone" })).toBeVisible();
  await page.getByLabel("Their email address").fill("viewer@example.test");
  await page.getByLabel("Household role").selectOption("VIEWER");
  await page.getByRole("button", { name: "Create invitation" }).click();
  await expect(page.getByText("viewer@example.test", { exact: true })).toBeVisible();
  await expect(page.locator(".toast")).toContainText("Invitation created for viewer@example.test.");

  await page.setViewportSize({ width: 390, height: 844 });
  expect(await hasNoHorizontalOverflow(page)).toBe(true);

  await page.getByRole("button", { name: "Account menu for Owner Synthetic" }).click();
  await expect(page).toHaveURL(`${testOrigin}/`);
  await expect(page.getByRole("link", { name: "I already have an account" })).toBeVisible();
});

test("synthetic Member accepts an invitation after signing in", async ({ page }) => {
  const account: SyntheticAccount = {
    userId: "member-synthetic",
    name: "Member Synthetic",
    email: "member@example.test",
    role: "MEMBER",
  };
  await configureSyntheticServices(page, account, false);
  await page.goto("/invitations/accept#token=synthetic-invitation-token");
  await page.getByRole("button", { name: "Sign in to accept" }).click();
  await page.getByRole("button", { name: "Continue with FamilyTrip" }).click();
  await expect(page.getByRole("button", { name: "Accept invitation" })).toBeVisible();
  await page.getByRole("button", { name: "Accept invitation" }).click();
  await expect(page.locator(".toast")).toContainText("You’ve joined Synthetic household.");
  await expect(page.getByRole("heading", { name: "Welcome to Synthetic household." })).toBeVisible();
  await expect(page.getByRole("banner").getByText("MEMBER", { exact: true })).toBeVisible();
});

for (const role of ["MEMBER", "VIEWER"] as const) {
  test(`synthetic ${role} cannot see Owner invitation controls`, async ({ page }) => {
    const account: SyntheticAccount = {
      userId: `${role.toLowerCase()}-synthetic`,
      name: `${role === "MEMBER" ? "Member" : "Viewer"} Synthetic`,
      email: `${role.toLowerCase()}@example.test`,
      role,
    };
    await configureSyntheticServices(page, account, true);

    await signIn(page);
    await page.getByRole("link", { name: "Members", exact: true }).click();
    await expect(page.getByText("Only a household Owner can manage invitations or change roles.")).toBeVisible();
    await expect(page.getByRole("heading", { name: "Invite someone" })).toHaveCount(0);
    await expect(page.getByRole("button", { name: "Create invitation" })).toHaveCount(0);
  });
}

test("trip planning and document routes report their current unavailable state", async ({ page }) => {
  const account: SyntheticAccount = {
    userId: "owner-synthetic",
    name: "Owner Synthetic",
    email: "owner@example.test",
    role: "OWNER",
  };
  await configureSyntheticServices(page, account, true);
  await signIn(page);

  for (const path of [
    "/trips",
    "/trips/new",
    `/trips/${householdId}/itinerary`,
    `/trips/${householdId}/budget`,
    `/trips/${householdId}/packing`,
    "/documents",
  ]) {
    await page.goto(path);
    await expect(page.getByRole("heading", { name: "This area isn’t connected yet" })).toBeVisible();
  }
});

async function signIn(page: Page): Promise<void> {
  await page.goto("/login");
  await page.getByRole("button", { name: "Continue with FamilyTrip" }).click();
  await expect(page.getByRole("main")).toBeVisible();
  await expect(page.getByRole("heading", { name: /Good things are on the way|Welcome to Synthetic household/ })).toBeVisible();
}

async function configureSyntheticServices(
  page: Page,
  account: SyntheticAccount,
  initiallyHasHousehold: boolean,
): Promise<void> {
  let household: HouseholdEntry | undefined = initiallyHasHousehold
    ? makeHouseholdEntry("Synthetic household", account)
    : undefined;
  const invitations: SyntheticInvitation[] = [];

  await page.route(`${cognitoDomain}/oauth2/authorize**`, async (route) => {
    const authorization = new URL(route.request().url());
    const redirectUri = authorization.searchParams.get("redirect_uri");
    const state = authorization.searchParams.get("state");
    if (!redirectUri || !state) {
      await route.fulfill({ status: 400, body: "Invalid synthetic OAuth request." });
      return;
    }
    const callback = new URL(redirectUri);
    callback.searchParams.set("code", "synthetic-authorization-code");
    callback.searchParams.set("state", state);
    await route.fulfill({ status: 302, headers: { location: callback.toString() } });
  });

  await page.route(`${cognitoDomain}/oauth2/token`, async (route) => {
    await route.fulfill({
      status: 200,
      contentType: "application/json",
      headers: { "access-control-allow-origin": testOrigin },
      body: JSON.stringify({
        id_token: "synthetic-id-token",
        access_token: "synthetic-access-token",
        refresh_token: "synthetic-refresh-token",
        token_type: "Bearer",
        expires_in: 3600,
      }),
    });
  });

  await page.route(`${cognitoDomain}/oauth2/revoke`, async (route) => {
    await route.fulfill({
      status: 200,
      headers: { "access-control-allow-origin": testOrigin },
      body: "",
    });
  });

  await page.route(`${cognitoDomain}/logout**`, async (route) => {
    const logoutUrl = new URL(route.request().url());
    await route.fulfill({
      status: 302,
      headers: { location: logoutUrl.searchParams.get("logout_uri") ?? `${testOrigin}/` },
    });
  });

  await page.route(`${apiDomain}/**`, async (route) => {
    const request = route.request();
    if (request.method() === "OPTIONS") {
      await route.fulfill({
        status: 204,
        headers: {
          "access-control-allow-origin": testOrigin,
          "access-control-allow-headers": "authorization,accept,content-type",
          "access-control-allow-methods": "GET,POST,PATCH,DELETE,OPTIONS",
        },
      });
      return;
    }
    if (request.headers().authorization !== "Bearer synthetic-id-token") {
      await respond(route, 401, { error: { code: "UNAUTHENTICATED" } });
      return;
    }

    const path = new URL(request.url()).pathname;
    if (request.method() === "GET" && path === "/v1/me") {
      await respond(route, 200, {
        userId: account.userId,
        displayName: account.name,
        email: account.email,
      });
      return;
    }
    if (request.method() === "GET" && path === "/v1/me/households") {
      await respond(route, 200, { items: household ? [household] : [] });
      return;
    }
    if (request.method() === "POST" && path === "/v1/households") {
      const body = requestBody(request);
      household = makeHouseholdEntry(
        typeof body.name === "string" ? body.name : "Synthetic household",
        account,
      );
      await respond(route, 201, household);
      return;
    }
    if (request.method() === "GET" && path === `/v1/households/${householdId}/members`) {
      await respond(route, 200, { items: syntheticMembers(account, household?.membership.role ?? account.role) });
      return;
    }
    if (request.method() === "GET" && path === `/v1/households/${householdId}/invitations`) {
      await respond(route, 200, { items: invitations });
      return;
    }
    if (request.method() === "POST" && path === `/v1/households/${householdId}/invitations`) {
      const body = requestBody(request);
      const invitation: SyntheticInvitation = {
        invitationId: "invitation-synthetic",
        householdId,
        email: typeof body.email === "string" ? body.email : "guest@example.test",
        role: body.role === "VIEWER" ? "VIEWER" : "MEMBER",
        status: "PENDING",
        expiresAt: "2026-12-14T00:00:00.000Z",
      };
      invitations.push(invitation);
      await respond(route, 201, invitation);
      return;
    }
    if (request.method() === "POST" && path === "/v1/invitations/accept") {
      const body = requestBody(request);
      if (body.token !== "synthetic-invitation-token") {
        await respond(route, 410, { error: { code: "INVITATION_UNAVAILABLE" } });
        return;
      }
      household = makeHouseholdEntry("Synthetic household", account, "MEMBER");
      await respond(route, 200, household);
      return;
    }
    await respond(route, 404, { error: { code: "NOT_FOUND" } });
  });
}

function makeHouseholdEntry(
  name: string,
  account: SyntheticAccount,
  role: HouseholdRole = account.role,
): HouseholdEntry {
  const now = "2026-12-07T00:00:00.000Z";
  return {
    household: {
      householdId,
      name,
      status: "ACTIVE",
      createdAt: now,
      updatedAt: now,
    },
    membership: {
      householdId,
      userId: account.userId,
      role,
      status: "ACTIVE",
      joinedAt: now,
      displayName: account.name,
    },
  };
}

function syntheticMembers(account: SyntheticAccount, activeRole: HouseholdRole) {
  return [
    { userId: "owner-synthetic", displayName: "Owner Synthetic", role: "OWNER" as const },
    { userId: "member-synthetic", displayName: "Member Synthetic", role: "MEMBER" as const },
    { userId: "viewer-synthetic", displayName: "Viewer Synthetic", role: "VIEWER" as const },
  ].map((member) => ({
    householdId,
    status: "ACTIVE" as const,
    joinedAt: "2026-12-07T00:00:00.000Z",
    ...member,
    ...(member.userId === account.userId ? { role: activeRole } : {}),
  }));
}

function requestBody(request: Request): Record<string, unknown> {
  const rawBody: unknown = JSON.parse(request.postData() ?? "{}");
  if (typeof rawBody !== "object" || rawBody === null || Array.isArray(rawBody)) {
    return {};
  }
  return rawBody as Record<string, unknown>;
}

async function respond(route: Route, status: number, body: unknown): Promise<void> {
  await route.fulfill({
    status,
    contentType: "application/json",
    headers: {
      "access-control-allow-origin": testOrigin,
      "access-control-allow-headers": "authorization,accept,content-type",
      "access-control-allow-methods": "GET,POST,PATCH,DELETE,OPTIONS",
    },
    body: JSON.stringify(body),
  });
}

async function hasNoHorizontalOverflow(page: Page): Promise<boolean> {
  return page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth);
}
