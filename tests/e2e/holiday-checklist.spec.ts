import { expect, test } from "@playwright/test";

test("holiday checklist puts official lookups and phone verification first", async ({ page }) => {
  const response = await page.goto("/guide/holiday-checklist");
  expect(response?.ok()).toBeTruthy();

  const official = page.getByRole("group", { name: "공식 공휴일 약국 검색" });
  await expect(official.getByRole("link", { name: "E-GEN에서 약국 찾기" }))
    .toHaveAttribute("href", "https://www.e-gen.or.kr/egen/holiday_medical.do");
  await expect(official.getByRole("link", { name: "대한약사회 휴일지킴이약국에서 찾기" }))
    .toHaveAttribute("href", "https://www.pharm114.or.kr/");
  await expect(page.getByText(/출발 전에 약국에 전화해 도착 예정 시각에도 운영하는지/)).toBeVisible();
  await expect(page.getByText(/당일에 갱신되거나 실제로 영업 중임을 보장하지 않습니다/)).toBeVisible();
  await expect(page.getByText(/공휴일 필터|매일 동기화/)).toHaveCount(0);
  await expect(page.locator('link[rel="canonical"]')).toHaveAttribute("href", "https://todaypharm.kr/guide/holiday-checklist");
});
