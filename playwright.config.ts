import { defineConfig, devices } from "@playwright/test";

const port = process.env.PORT || "3000";
if (!/^\d+$/.test(port) || Number(port) < 1 || Number(port) > 65535) {
    throw new Error("Playwright PORT must be a valid local TCP port.");
}

const localBaseURL = `http://127.0.0.1:${port}`;
const requestedBaseURL = process.env.PLAYWRIGHT_BASE_URL;
if (requestedBaseURL) {
    const requested = new URL(requestedBaseURL);
    if (
        requested.protocol !== "http:" ||
        !["127.0.0.1", "localhost", "[::1]"].includes(requested.hostname) ||
        requested.port !== port ||
        requested.pathname !== "/" ||
        requested.search || requested.hash || requested.username || requested.password
    ) {
        throw new Error("Playwright tests require this checkout's loopback web server; external PLAYWRIGHT_BASE_URL is not allowed.");
    }
}

// These values are sent only to the isolated Playwright child server.
export const TEST_ADMIN_PASSWORD = "playwright-layout-only-password";
const TEST_JWT_SECRET = "playwright-layout-only-jwt-secret";

/**
 * Playwright E2E Test Configuration
 * @see https://playwright.dev/docs/test-configuration
 */
export default defineConfig({
    testDir: "./tests/e2e",
    fullyParallel: true,
    forbidOnly: !!process.env.CI,
    retries: process.env.CI ? 2 : 0,
    workers: process.env.CI ? 1 : undefined,
    reporter: "html",
    use: {
        baseURL: localBaseURL,
        trace: "on-first-retry",
        screenshot: "only-on-failure",
    },

    projects: [
        {
            name: "chromium",
            use: { ...devices["Desktop Chrome"] },
        },
        {
            name: "Mobile Chrome",
            use: { ...devices["Pixel 5"] },
        },
    ],

    /* Run local dev server before tests */
    webServer: {
        command: `npm run dev -- -H 127.0.0.1 -p ${port}`,
        url: localBaseURL,
        env: {
            TURSO_DATABASE_URL: "",
            TURSO_AUTH_TOKEN: "",
            ADMIN_PASSWORD: TEST_ADMIN_PASSWORD,
            JWT_SECRET: TEST_JWT_SECRET,
        },
        reuseExistingServer: false,
        timeout: 120 * 1000,
    },
});
