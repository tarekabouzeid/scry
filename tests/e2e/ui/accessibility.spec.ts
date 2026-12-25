import { createRequire } from "node:module";
import type { AxeResults } from "axe-core";
import { connectDemoLlm, resetDemo, sql } from "../support/scry";
import { expect, signIn, test } from "./fixtures";

const axePath = createRequire(import.meta.url).resolve("axe-core/axe.min.js");
const VIEWS = "table kanban timeline graph brief chat settings team admin".split(" ");

test.beforeAll(async () => {
  await resetDemo();
  await connectDemoLlm();
});

for (const scheme of ["light", "dark"] as const) {
  test(`every view meets WCAG AA (${scheme})`, async ({ page }) => {
    test.setTimeout(120_000);
    await page.emulateMedia({ colorScheme: scheme, reducedMotion: "reduce" });
    await signIn(page, "alice");
    const [any] = await sql`select id from initiatives where status = 'on_hold' limit 1`;
    const paths = [
      ...VIEWS.map((v) => `/?view=${v}`),
      `/?view=table&i=${any!.id}`,
      "/?view=table&status=shipped",
      "/?view=table&status=cancelled",
      "/?view=admin&tab=teams",
      "/?view=admin&tab=ai",
      "/?view=admin&tab=mcp",
      "/?view=admin&tab=audit",
    ];
    const problems: string[] = [];
    for (const path of paths) {
      await page.goto(path);
      await page.waitForLoadState("networkidle");
      // Let entrance animations finish: half-faded text has no contrast.
      await page.waitForTimeout(500);
      await page.addScriptTag({ path: axePath });
      const { violations } = await page.evaluate(() =>
        (window as unknown as { axe: { run(o: object): Promise<AxeResults> } }).axe.run({
          runOnly: ["wcag2a", "wcag2aa", "wcag21aa"],
        }),
      );
      for (const v of violations) {
        for (const n of v.nodes) {
          problems.push(
            `${path.replace(any!.id, "…")} ${v.id}: ${n.target.join(" ")} | ${n.html.slice(0, 120)} | ${n.any[0]?.message ?? ""}`,
          );
        }
      }
    }
    expect(problems).toEqual([]);
  });
}

test("on a phone the graph's key opens on demand and starts out of the way", async ({ page }) => {
  await page.setViewportSize({ width: 375, height: 812 });
  await signIn(page, "alice");
  await page.goto("/?view=graph");
  const key = page.getByRole("button", { name: "Key" });
  await expect(key).toHaveAttribute("aria-expanded", "false");
  await expect(page.getByText("Relationships", { exact: true })).toBeHidden();
  await key.click();
  await expect(page.getByText("Relationships", { exact: true })).toBeVisible();
  await key.click();
  await expect(page.getByText("Relationships", { exact: true })).toBeHidden();
});
