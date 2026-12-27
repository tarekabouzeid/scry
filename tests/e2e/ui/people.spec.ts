import { as, connectDemoLlm, resetDemo, sql, userRow } from "../support/scry";
import { expect, signIn, test } from "./fixtures";

test.beforeAll(async () => {
  await resetDemo();
  await connectDemoLlm();
  await sql`insert into users (oidc_issuer, oidc_subject, name, email)
    select 'x', 'bulk-' || n, 'Zed Person ' || lpad(n::text, 3, '0'), 'zed' || n || '@example.com'
    from generate_series(1, 120) n`;
});

test("People loads a page at a time, and search reaches everyone", async ({ page }) => {
  await signIn(page, "alice");
  await page.goto("/?view=admin");
  const rows = page.locator("tbody tr");
  await expect(rows).toHaveCount(50);
  await page.getByRole("button", { name: "Load more" }).click();
  await expect(rows).toHaveCount(100);
  await page.getByPlaceholder("Search people…").fill("zed119@");
  await expect(rows).toHaveCount(1);
  await expect(page.getByText("Zed Person 119")).toBeVisible();
});

test("an admin revokes one of someone's API tokens", async ({ page }) => {
  const bob = await as("bob");
  await bob.call("POST", "/auth/pat", { name: "old laptop" });
  await bob.call("POST", "/auth/pat", { name: "ci" });
  await signIn(page, "alice");
  await page.goto("/?view=admin");
  await page.getByPlaceholder("Search people…").fill("bob");
  await page.getByRole("button", { name: "Bob Martinez's API tokens" }).click();
  const dialog = page.getByRole("dialog", { name: "Bob Martinez's API tokens" });
  await expect(dialog.getByText("old laptop")).toBeVisible();
  await dialog.getByRole("button", { name: "Revoke old laptop" }).click();
  await expect(dialog.getByText("old laptop")).toHaveCount(0);
  await expect(dialog.getByText("ci", { exact: true })).toBeVisible();
});

test("an admin finds an owner by name when filing an initiative", async ({ page }) => {
  await signIn(page, "alice");
  await page.goto("/");
  await page.getByRole("button", { name: "New initiative" }).first().click();
  await page.getByRole("combobox", { name: "Owner" }).fill("lena");
  await page.getByRole("option", { name: /Lena Vogel/ }).click();
  await expect(page.getByText(/Filed under/)).toBeVisible();
});

test("someone turns on email for their notifications", async ({ page }) => {
  await signIn(page, "bob");
  await page.goto("/?view=settings");
  const box = page.getByRole("checkbox", { name: "Email me my notifications" });
  await expect(box).not.toBeChecked();
  await box.click();
  await expect(box).toBeChecked();
  await page.reload();
  await expect(box).toBeChecked();
});

test("a restricted initiative says who can see it, and stays off other teams' lists", async ({
  page,
  browser,
}) => {
  await signIn(page, "bob");
  await page.goto("/");
  await page.getByRole("button", { name: "New initiative" }).first().click();
  const form = page.getByRole("dialog", { name: "New initiative" });
  await form.getByLabel("Title").fill("Quiet vendor talks");
  await form.getByLabel("Summary").fill("Early conversations we don't want to share yet.");
  await form.getByRole("checkbox", { name: /Only my team/ }).check();
  await expect(form.getByText(/won't be checked for duplicates/)).toBeVisible();
  await expect(form.getByText(/visible to every team/)).toHaveCount(0);
  await form.getByRole("button", { name: "Create initiative" }).click();

  await page.getByRole("row", { name: /Quiet vendor talks/ }).click();
  const panel = page.getByRole("complementary", { name: "Initiative details" });
  await expect(panel.getByText("Restricted", { exact: true })).toBeVisible();
  // It can't be tied to other teams' work, so nothing offers to.
  await expect(panel.getByRole("button", { name: "Add", exact: true })).toHaveCount(0);

  const bob = await userRow("bob");
  const [row] = await sql`select restricted from initiatives where submitted_by = ${bob.id}
                          and title = 'Quiet vendor talks'`;
  expect(row!.restricted).toBe(true);

  const other = await (await browser.newContext()).newPage();
  await signIn(other, "dan");
  await other.goto("/?view=table&q=quiet%20vendor");
  await expect(other.getByText("Quiet vendor talks")).toHaveCount(0);
  await other.context().close();
});
