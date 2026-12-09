import { expect, test } from "@playwright/test";
import { TEST_ADMIN_PASSWORD } from "../../playwright.config";

test("public pages keep their URLs and admin has a separate document", async ({ page }) => {
  await page.goto("/");
  await expect(page.locator("html")).toHaveAttribute("lang", "ko");
  await expect(page.locator("#main-content")).toBeVisible();
  await expect(page.locator("#website-schema")).toHaveCount(1);

  if (process.env.EXPECT_FLEET_WIDGET === "1") {
    await expect(page.locator('script#affiliate-os-fleet[src="https://dashboard.item79.com/fleet-widget.js"]')).toHaveCount(1);
  } else {
    await expect(page.locator("#affiliate-os-fleet")).toHaveCount(0);
  }

  await page.evaluate(() => {
    Object.assign(window, { publicDocumentMarker: true });
    const link = document.createElement("a");
    link.href = "/admin/login";
    link.textContent = "Admin login";
    document.body.append(link);
  });
  await page.getByRole("link", { name: "Admin login" }).click();
  await expect(page).toHaveURL(/\/admin\/login$/);
  await expect(page.getByRole("heading", { name: "관리자 로그인" })).toBeVisible();
  await expect(page.locator('input[type="password"]')).toBeVisible();
  await expect(page.locator("#affiliate-os-fleet, #website-schema, #org-schema")).toHaveCount(0);
  expect(await page.evaluate(() => "publicDocumentMarker" in window)).toBe(false);

  await page.goto("/blog");
  await expect(page.locator("#main-content")).toBeVisible();
  await expect(page).toHaveURL(/\/blog$/);

  const missing = await page.goto("/definitely-missing-page");
  expect(missing?.status()).toBe(404);
  await expect(page.getByRole("heading", { name: "페이지를 찾을 수 없습니다" })).toBeVisible();
  await expect(page.locator("#affiliate-os-fleet")).toHaveCount(0);
  await expect(page).toHaveTitle("페이지를 찾을 수 없습니다");
  await expect(page.locator('link[rel="canonical"]')).toHaveCount(0);
});

test("admin login and admin 404 never include the public widget", async ({ page }) => {
  const widgetRequests: string[] = [];
  page.on("request", (request) => {
    if (request.url().includes("/fleet-widget.js")) widgetRequests.push(request.url());
  });

  for (const route of ["/admin/login", "/admin/does-not-exist"]) {
    const response = await page.goto(route);
    expect(response).not.toBeNull();
    expect(await response!.text()).not.toContain("fleet-widget.js");
    await expect(page.locator("#affiliate-os-fleet")).toHaveCount(0);
  }
  await expect(page.locator("html")).toHaveCount(1);
  expect(widgetRequests).toEqual([]);
});

test("authenticated admin 404 stays in the admin layout", async ({ page }) => {
  const login = await page.request.post("/api/admin/login", { data: { password: TEST_ADMIN_PASSWORD } });
  expect(login.status()).toBe(200);

  const widgetRequests: string[] = [];
  page.on("request", (request) => {
    if (request.url().includes("/fleet-widget.js")) widgetRequests.push(request.url());
  });
  const response = await page.goto("/admin/does-not-exist");
  expect(response?.status()).toBe(404);
  expect(await response!.text()).not.toContain("fleet-widget.js");
  await expect(page.locator("#affiliate-os-fleet")).toHaveCount(0);
  await expect(page.locator('link[rel="canonical"]')).toHaveCount(0);
  const robots = await page.locator('meta[name="robots"]').evaluateAll((nodes) =>
    nodes.map((node) => node.getAttribute("content")),
  );
  expect(robots.length).toBeGreaterThan(0);
  expect(robots.every((value) => value?.includes("noindex"))).toBe(true);
  await expect(page).toHaveTitle("페이지를 찾을 수 없습니다 | 관리자");
  const rsc = await page.request.get("/admin/does-not-exist", { headers: { RSC: "1" } });
  expect(await rsc.text()).not.toContain("fleet-widget.js");
  expect(widgetRequests).toEqual([]);
});
