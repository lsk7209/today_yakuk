import { expect, test, type Page } from "@playwright/test";

const oldPharmacy = {
  hpid: "REQUEST-OLD", name: "이전결과약국", address: "서울특별시 중구 표본로 1",
  tel: "02-123-4567", province: "서울", city: "중구", distanceKm: 0.3,
  operating_hours: { mon: { open: "2200", close: "0200" }, tue: { open: "0900", close: "1800" } },
};

function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>((done) => { resolve = done; });
  return { promise, resolve };
}

async function immediateLocation(page: Page) {
  await page.addInitScript(() => {
    Object.defineProperty(navigator, "geolocation", { value: {
      getCurrentPosition: (success: (value: unknown) => void) => success({ coords: { latitude: 37.5, longitude: 127 } }),
    } });
  });
}

test.beforeEach(async ({ page }) => {
  await page.route("**/*", (route) => ["localhost", "127.0.0.1"].includes(new URL(route.request().url()).hostname)
    ? route.continue() : route.abort());
});

test("invalid keyword submission invalidates an older held response", async ({ page }) => {
  const arrived = deferred();
  const release = deferred();
  await page.route("**/api/nearby?**", async (route) => {
    arrived.resolve();
    await release.promise;
    await route.fulfill({ json: { total: 1, items: [oldPharmacy] } });
  });
  await page.goto("/");
  await page.getByPlaceholder("지역 또는 약국명 검색").fill("서울");
  await page.getByRole("button", { name: "검색하기", exact: true }).click();
  await arrived.promise;
  await page.getByPlaceholder("지역 또는 약국명 검색").fill("");
  await page.getByRole("button", { name: "검색하기", exact: true }).click();
  const response = page.waitForResponse((res) => res.url().includes("/api/nearby?"));
  release.resolve();
  await (await response).finished();
  await page.waitForLoadState("networkidle");
  await expect(page.getByText("검색어는 2글자 이상 입력해주세요.", { exact: true })).toBeVisible();
  await expect(page.getByRole("link", { name: "이전결과약국", exact: true })).toHaveCount(0);
});

test("replacement keyword loading and failure do not retain previous phone targets", async ({ page }) => {
  const arrived = deferred();
  const release = deferred();
  await page.route("**/api/nearby?**", async (route) => {
    if (new URL(route.request().url()).searchParams.get("q") === "서울") {
      await route.fulfill({ json: { total: 1, items: [oldPharmacy] } });
      return;
    }
    arrived.resolve();
    await release.promise;
    await route.fulfill({ status: 503, json: { message: "unavailable" } });
  });
  await page.goto("/");
  const search = page.getByPlaceholder("지역 또는 약국명 검색");
  await search.fill("서울");
  await page.getByRole("button", { name: "검색하기", exact: true }).click();
  const phone = page.getByRole("link", { name: "이전결과약국에 전화하기", exact: true });
  await expect(phone).toBeVisible();
  await search.fill("부산");
  await page.getByRole("button", { name: "검색하기", exact: true }).click();
  await arrived.promise;
  await expect(phone).toHaveCount(0);
  release.resolve();
  await expect(page.getByText("검색 중 오류가 발생했습니다. 현재 위치로 다시 시도해 주세요.", { exact: true })).toBeVisible();
  await expect(phone).toHaveCount(0);
});

test("replacement nearby request clears the previous result before a held API failure", async ({ page }) => {
  await immediateLocation(page);
  const arrived = deferred();
  const release = deferred();
  let requests = 0;
  await page.route("**/api/nearby?**", async (route) => {
    requests += 1;
    if (requests === 1) {
      await route.fulfill({ json: { total: 1, items: [oldPharmacy] } });
      return;
    }
    arrived.resolve();
    await release.promise;
    await route.fulfill({ status: 503, json: { message: "unavailable" } });
  });
  await page.goto("/nearby");
  await page.getByRole("button", { name: "현재 위치로 찾기", exact: true }).click();
  const phone = page.getByRole("link", { name: "이전결과약국에 전화하기", exact: true });
  await expect(phone).toBeVisible();
  await page.getByRole("button", { name: "현재 위치로 찾기", exact: true }).click();
  await arrived.promise;
  await expect(phone).toHaveCount(0);
  release.resolve();
  await expect(page.getByText("약국 검색 서비스를 일시적으로 사용할 수 없습니다. 잠시 후 다시 시도해 주세요.", { exact: true })).toBeVisible();
  await expect(page.getByText("반경 3km 내에서 찾은 등록 약국이 없습니다.", { exact: true })).toHaveCount(0);
  await expect(phone).toHaveCount(0);
});

test("overnight result displays the previous schedule that explains its open status", async ({ page }) => {
  await page.clock.install({ time: new Date("2026-11-02T16:00:00Z") });
  await immediateLocation(page);
  await page.route("**/api/nearby?**", (route) => route.fulfill({ json: { total: 1, items: [oldPharmacy] } }));
  await page.goto("/nearby");
  await page.getByRole("button", { name: "현재 위치로 찾기", exact: true }).click();
  const card = page.locator("article[data-pharmacy-id='REQUEST-OLD']");
  await expect(card.locator("[data-pharmacy-status]")).toContainText("02:00 종료");
  await expect(card).toContainText("전날 시작한 영업 22:00 - 익일 02:00");
  await expect(card).not.toContainText("오늘 09:00 - 18:00");
});

for (const sample of [
  { name: "complete empty result", items: [], coverageLimited: false,
    expected: "반경 3km 내에서 찾은 등록 약국이 없습니다." },
  { name: "limited empty result", items: [], coverageLimited: true,
    expected: "반경 3km 내 검색 범위의 일부만 확인했습니다. 확인한 범위에서 표시할 약국이 없습니다." },
  { name: "limited nonempty result", items: [oldPharmacy], coverageLimited: true,
    expected: "반경 3km 내 검색 범위의 일부만 확인했습니다. 지역별 목록도 참고해 주세요." },
]) {
  test(`nearby distinguishes ${sample.name} from absence of open pharmacies`, async ({ page }) => {
    await immediateLocation(page);
    await page.route("**/api/nearby?**", (route) => route.fulfill({
      json: { total: sample.items.length, items: sample.items, coverageLimited: sample.coverageLimited },
    }));
    await page.goto("/nearby");
    await page.getByRole("button", { name: "현재 위치로 찾기", exact: true }).click();
    await expect(page.getByText(sample.expected, { exact: true })).toBeVisible();
    await expect(page.getByText("반경 3km 내 영업 약국이 없습니다.", { exact: true })).toHaveCount(0);
    await expect(page.locator("article[data-pharmacy-id='REQUEST-OLD']")).toHaveCount(sample.items.length);
  });
}

test("denied location offers keyword search without another GPS request", async ({ page }) => {
  await page.addInitScript(() => {
    Object.defineProperty(navigator, "geolocation", { value: {
      getCurrentPosition: (_success: unknown, fail: (error: unknown) => void) =>
        fail({ code: 1, PERMISSION_DENIED: 1 }),
    } });
  });
  let requests = 0;
  await page.route("**/api/nearby?**", (route) => {
    requests += 1;
    return route.fulfill({ json: { total: 0, items: [] } });
  });
  await page.goto("/nearby");
  await page.getByRole("button", { name: "현재 위치로 찾기", exact: true }).click();
  await expect(page.getByText("권한이 거부되었습니다. 지역별 찾기를 이용해 주세요.", { exact: true })).toBeVisible();
  const fallback = page.getByRole("link", { name: "지역·약국명으로 검색", exact: true });
  await expect(fallback).toHaveAttribute("href", "/#city-home-query");
  await fallback.click();
  await expect(page.getByPlaceholder("지역 또는 약국명 검색")).toBeVisible();
  expect(requests).toBe(0);
});
