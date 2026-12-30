import { expect, test } from "@playwright/test";
import path from "node:path";

test("今日页完成率与时刻条可见", async ({ page }) => {
  await page.goto("/e2e/fixtures/today-mock.html");
  await expect(page.getByRole("heading", { name: "休息提醒" })).toBeVisible();
  await expect(page.locator(".kpi .v").first()).toHaveText("3");
  await expect(page.locator(".ratio-head strong")).toHaveText("75%");
  await expect(page.locator(".day-mark")).toHaveCount(4);
  await expect(page.locator(".event-list li")).toHaveCount(4);
  await page.screenshot({
    path: path.join("test-results", "today-panel.png"),
    fullPage: true,
  });
});
