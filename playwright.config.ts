import { defineConfig, devices } from "@playwright/test";

export default defineConfig({
  testDir: "./e2e",
  fullyParallel: true,
  reporter: "list",
  use: {
    baseURL: "http://127.0.0.1:4173",
    trace: "retain-on-failure",
  },
  projects: [
    {
      name: "chromium",
      use: { ...devices["Desktop Chrome"] },
    },
  ],
  webServer: {
    command: "npm run dev -- --host 127.0.0.1 --port 4173 --strictPort",
    url: "http://127.0.0.1:4173",
    reuseExistingServer: !process.env.CI,
    timeout: 60_000,
    env: {
      VITE_COGNITO_REGION: "eu-west-2",
      VITE_COGNITO_CLIENT_ID: "playwright-public-client",
      VITE_COGNITO_DOMAIN: "https://familytrip-test.auth.eu-west-2.amazoncognito.com",
      VITE_API_BASE_URL: "https://familytrip-api.example.test",
    },
  },
});
