import { expect, test } from "@playwright/test";

test("home keeps incomplete GPS coverage distinct from an empty complete response", async ({ page, context }) => {
  await context.grantPermissions(["geolocation"]);
  await context.setGeolocation({ latitude: 37.5, longitude: 127 });
  let coverageLimited = true;
  let found = true;
  await page.route(/\/api\/nearby\?/, async (route) => {
    const qs = new URL(route.request().url()).searchParams;
    await route.fulfill({
      json: {
        items: qs.has("lat") && found ? [{ hpid: "test-coverage", name: "검증 약국", address: "서울 테스트 주소", distanceKm: 0.2 }] : [],
        total: qs.has("lat") && found ? 1 : 0,
        coverageLimited: qs.has("lat") && coverageLimited,
      },
    });
  });
  await page.goto("/");
  const locate = page.getByRole("button", { name: "현재 위치로 찾기", exact: true });
  await locate.click();
  await expect(page.getByText(/일부 약국만 확인했습니다/)).toBeVisible();
  await expect(page.getByRole("link", { name: "검증 약국", exact: true })).toBeVisible();

  found = false;
  await locate.click();
  await expect(page.getByText(/약국이 없다고 판단할 수 없습니다/)).toBeVisible();
  await expect(page.getByText(/반경 3km 내 약국을 찾지 못했습니다/)).toHaveCount(0);

  coverageLimited = false;
  await locate.click();
  await expect(page.getByText(/반경 3km 내 약국을 찾지 못했습니다/)).toBeVisible();
  await expect(page.getByText(/약국이 없다고 판단할 수 없습니다/)).toHaveCount(0);
});
