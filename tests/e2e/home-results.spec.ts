import { expect, test } from "@playwright/test";

test.beforeEach(async ({ page }) => {
  await page.route("**/*", route => ["localhost", "127.0.0.1"].includes(new URL(route.request().url()).hostname)
    ? route.continue() : route.abort());
});

test("keyword results keep API order and expose every returned phone target in groups of eight", async ({ page }) => {
  const items = Array.from({ length: 20 }, (_, i) => ({
    hpid: `TEST-${i + 1}`,
    name: `행복약국 ${i + 1}`,
    address: "서울특별시 중구 시험로 1",
    tel: "02-123-4567",
  }));
  await page.route("**/api/nearby?**", route => {
    const params = new URL(route.request().url()).searchParams;
    expect(params.get("limit")).toBe("20");
    const truncated = params.get("q") === "행복";
    return route.fulfill({ json: { items, total: items.length, hasMore: truncated } });
  });
  await page.goto("/");
  const input = page.getByPlaceholder("지역 또는 약국명 검색");
  await input.fill("행복");
  await input.press("Enter");
  const cards = page.locator('[data-source-surface="home_results"]');
  await expect(cards).toHaveCount(8);
  await expect(cards.first().getByRole("link", { name: "행복약국 1에 전화하기" })).toBeInViewport({ ratio: 1 });
  await expect(page.getByRole("button", { name: "관련도순" })).toHaveAttribute("aria-pressed", "true");
  await expect(page.getByRole("button", { name: "거리순" })).toHaveCount(0);
  await expect(page.getByText(/상위 20곳/)).toBeVisible();
  const more = page.getByRole("button", { name: /더 보기/ });
  await more.click();
  await expect(cards).toHaveCount(16);
  await expect(cards.nth(8)).toHaveAttribute("data-result-rank", "9");
  await expect(cards.nth(8).getByRole("link", { name: "행복약국 9", exact: true })).toBeFocused();
  await more.click();
  await expect(cards).toHaveCount(20);
  await expect(cards.last().getByRole("link", { name: /전화하기/ })).toHaveAttribute("href", "tel:02-123-4567");
  await expect(more).toHaveCount(0);
  await page.getByRole("button", { name: "종료 임박" }).click();
  await input.fill("행복약국");
  await input.press("Enter");
  await expect(cards).toHaveCount(8);
  await expect(page.getByText(/상위 20곳/)).toHaveCount(0);
  await expect(page.getByRole("button", { name: "관련도순" })).toHaveAttribute("aria-pressed", "true");
});

test("GPS and keyword searches reset sorting independently and allow a ninth match", async ({ page, context }) => {
  await context.grantPermissions(["geolocation"]);
  await context.setGeolocation({ latitude: 37.5, longitude: 127 });
  const items = Array.from({ length: 9 }, (_, i) => ({
    hpid: `TEST-${i}`, name: `별약국 ${i}`, address: "부산", distanceKm: (9 - i) / 10,
  }));
  await page.route("**/api/nearby?**", route => route.fulfill({ json: { items, total: 9 } }));
  await page.goto("/");
  await page.getByRole("button", { name: "현재 위치로 찾기" }).click();
  const cards = page.locator('[data-source-surface="home_results"]');
  await expect(cards.first()).toContainText("별약국 8");
  await expect(page.getByRole("button", { name: "거리순" })).toHaveAttribute("aria-pressed", "true");
  await page.getByRole("button", { name: /더 보기/ }).click();
  await expect(cards).toHaveCount(9);
  const input = page.getByPlaceholder("지역 또는 약국명 검색");
  await input.fill("별약국");
  await input.press("Enter");
  await expect(cards.first()).toContainText("별약국 0");
  await expect(cards).toHaveCount(8);
  await expect(page.getByRole("button", { name: "거리순" })).toHaveCount(0);
  await expect(cards.first()).not.toContainText("900m");
});

test("location denial gives direct access to all regions without defaulting to Seoul", async ({ page }) => {
  await page.addInitScript(() => {
    Object.defineProperty(navigator, "geolocation", { value: {
      getCurrentPosition: (_ok: unknown, fail: (error: unknown) => void) => fail({ code: 1, PERMISSION_DENIED: 1 }),
    } });
  });
  await page.goto("/");
  await page.getByRole("button", { name: "현재 위치로 찾기" }).click();
  await expect(page.getByText(/위치 권한이 거부되었습니다/)).toBeInViewport();
  await page.getByRole("link", { name: "지역별 목록", exact: true }).click();
  const regions = page.getByRole("region", { name: "지역별 바로 찾기" });
  await expect(regions).toBeInViewport();
  await expect(regions.getByRole("link")).toHaveCount(17);
  const busan = await regions.getByRole("link", { name: "부산" }).getAttribute("href");
  expect(decodeURIComponent(busan!)).toBe("/부산/전체");
});
