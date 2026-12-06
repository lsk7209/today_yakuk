import { expect, test } from "@playwright/test";

test("holiday checklist puts official lookups and phone verification first", async ({ page }) => {
  const response = await page.goto("/guide/holiday-checklist");
  expect(response?.ok()).toBeTruthy();

  await expect(page.getByRole("heading", { level: 1, name: "공휴일에 문 여는 약국 찾는 법: 공식 조회와 전화 확인" })).toBeVisible();
  const decisions = page.getByRole("region", { name: "검색 결과를 보고 어디로 갈지 정하는 법" });
  await expect(decisions.getByText(/평일 시간표로 공휴일 운영을 판단하지 마세요/)).toBeVisible();
  await expect(decisions.getByText(/주변 약국이 모두 쉰다는 뜻은 아닙니다/)).toBeVisible();
  await expect(decisions.getByText(/5시 50분쯤 도착하는데 그때도 방문 가능한가요/)).toBeVisible();
  await expect(decisions.getByRole("link", { name: "약국에 전화할 때 쓸 문장 더 보기" })).toHaveAttribute("href", "/guide/call-scripts");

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
