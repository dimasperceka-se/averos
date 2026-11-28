import { expect, test } from "@playwright/test";
import { SMALL_PLOT, logInThroughForm, signedInAccount } from "./helpers";

// Plots and analysis results are saved to the account (file store, plus PostgreSQL
// when DATABASE_URL is set), so they come back after logging out and in again.

type Ring = [number, number][];
const MEDIUM_PLOT: Ring = [[106.802, -6.6], [106.8034, -6.6], [106.8034, -6.6014], [106.802, -6.6014]];
const none = { ha: 0, pct: 0 };
const plot = (id: number, name: string, ring: Ring, areaHa: number, extra: Record<string, unknown> = {}) => ({
  id, plotId: `e2e-${id}`, name, ring, areaHa,
  checks: { duplicateVertices: false, zeroArea: false, selfIntersection: false },
  isValid: true, issues: [], ...extra,
});
const PLOTS = [
  plot(1, "Kebun Kopi Bogor A", SMALL_PLOT, 0.0895, {
    eudr: { deforestation: { riskLevel: "Low", gfw: none, jrc: none, sbtn: none }, protectedArea: { status: "compliant", categories: [] } },
  }),
  plot(2, "Kebun Kopi Bogor B", MEDIUM_PLOT, 2.4),
];

test("analysed plots survive logging out and in, and the sidebar shows the free allowance", async ({ page }) => {
  const account = await signedInAccount(page, "persist");
  const { version } = await (await page.request.get("/api/consent")).json();
  expect((await page.request.post("/api/consent", { data: { version } })).ok()).toBeTruthy();

  // Plots with results in this tab's cache, as an upload and a run leave them (seeded
  // once, before the first page); the dashboard then saves them to the account.
  await page.addInitScript((v) => {
    if (sessionStorage.getItem("e2e.seeded")) return;
    sessionStorage.setItem("e2e.seeded", "1");
    sessionStorage.setItem("averos.plots", v);
  }, JSON.stringify({ plots: PLOTS, eudrDone: true }));
  const saved = page.waitForResponse((r) => r.url().endsWith("/api/workspace") && r.request().method() === "POST");
  await page.goto("/dashboard");
  expect((await saved).ok()).toBeTruthy();

  // Log out from the sidebar, then back in: everything comes from the server again.
  await page.goto("/dashboard/eudr");
  const allowance = page.getByRole("region", { name: "Allowance" });
  await expect(allowance.getByText("Free allowance")).toBeVisible();
  await expect(allowance.getByText("0 of 10 free ha used")).toBeVisible();
  await expect(allowance.getByRole("link", { name: "Choose a plan →" })).toHaveAttribute("href", "/checkout");
  await page.getByRole("button", { name: "Logout" }).click();
  await page.waitForURL((url) => url.pathname === "/", { waitUntil: "commit" }); // client-side navigation
  expect(await page.evaluate(() => sessionStorage.getItem("averos.plots"))).toBeNull();

  await logInThroughForm(page, account.email, account.password);
  await page.waitForURL((url) => url.pathname !== "/login", { waitUntil: "commit" }); // Averos returns to the homepage
  await page.goto("/dashboard/eudr");
  await expect(page.getByText("No loss detected")).toBeVisible();
  await page.goto("/dashboard/eudr/1");
  await expect(page.getByText("Kebun Kopi Bogor A").first()).toBeVisible();

  const { workspace } = await (await page.request.get("/api/workspace")).json();
  expect(workspace.plots).toHaveLength(2);
  expect(workspace.plots[0].eudr.deforestation.riskLevel).toBe("Low");
});

test("the workspace API refuses plots without data-use consent", async ({ page }) => {
  await signedInAccount(page, "noconsent");
  const res = await page.request.post("/api/workspace", { data: { plots: PLOTS, eudrDone: true } });
  expect(res.status()).toBe(403);
  expect((await res.json()).code).toBe("consent_required");
});
