import { expect, test } from "@playwright/test";

test("the public landing page exposes account actions", async ({ page }) => {
  await page.goto("/");

  await expect(page.getByRole("main")).toBeVisible();
  await expect(page.getByRole("heading", {
    name: /More daydreaming\.\s*Less group-chat scrolling\./,
  })).toBeVisible();
  await expect(page.getByRole("link", { name: "Plan your first trip" })).toHaveAttribute("href", "/signup");
  await expect(page.getByRole("link", { name: "I already have an account" })).toHaveAttribute("href", "/login");
});

test("a visitor can complete sign-up and email verification against a mocked Cognito endpoint", async ({ page }) => {
  await page.route("https://cognito-idp.eu-west-2.amazonaws.com/", async (route) => {
    await route.fulfill({
      status: 200,
      contentType: "application/json",
      body: "{}",
    });
  });
  await page.goto("/signup");

  await page.getByLabel("Your name").fill("Taylor Morgan");
  await page.getByLabel("Email address").fill("taylor@example.test");
  await page.getByLabel("Create a password").fill("Test-password-123!");
  await page.getByRole("button", { name: "Continue" }).click();

  await expect(page).toHaveURL(/\/verify-email$/);
  await expect(page.getByRole("heading", { name: "Check your inbox" })).toBeVisible();
  await page.getByLabel("Verification code").fill("123456");
  await page.getByRole("button", { name: "Verify email" }).click();

  await expect(page).toHaveURL(/\/login\?verified=1$/);
  await expect(page.getByText("Your email is verified. You can now sign in.")).toBeVisible();
});

test("public and authentication pages fit a narrow mobile viewport", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });

  for (const path of ["/", "/signup", "/login"]) {
    await page.goto(path);
    await expect(page.getByRole("main")).toBeVisible();
    expect(await page.evaluate(() =>
      document.documentElement.scrollWidth <= window.innerWidth,
    )).toBe(true);
  }
});
