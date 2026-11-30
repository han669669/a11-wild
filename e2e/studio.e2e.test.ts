import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { extname, join, resolve } from "node:path";
import { chromium, type Browser, type BrowserContext, type Page } from "playwright";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { BatchImage } from "@a11-wild/shared";
import { createSession, SESSION_COOKIE } from "../services/api/src/auth/session.js";
import { RULES_VERSION } from "../services/api/src/houserules.js";
import { approvedClient, callTool, config, createStudio, json, sessionCookie, type Studio } from "../services/api/test/helpers/deps.js";
import { fakeNet } from "../services/api/test/helpers/net.js";
import { pickedBatch } from "../services/api/test/helpers/picked.js";
import { loadProspects, row } from "../services/api/test/outreach/helpers.js";

const ROOT = resolve(import.meta.dirname, "..");
const WEB_DIST = join(ROOT, "web", "dist");
const REPORT_DIR = join(ROOT, "e2e-report");
const SCREENSHOTS_DIR = join(REPORT_DIR, "screenshots");

// Valid 1x1 dark-slate PNG so real Chromium decodes every seeded <img> cleanly (naturalWidth > 0).
const REAL_PNG = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==",
  "base64",
);

const MIME: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".js": "application/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".webp": "image/webp",
  ".woff2": "font/woff2",
  ".json": "application/json; charset=utf-8",
  ".ico": "image/x-icon",
};

interface ScenarioResult {
  name: string;
  passed: boolean;
  durationMs: number;
  screenshot: string;
  consoleErrors: string[];
  pageErrors: string[];
  serverErrors: string[];
  details: string;
}

const E2E_COOKIE = "a11w_e2e_session";
const API_PREFIXES = ["/api/", "/auth/", "/mcp", "/health", "/.well-known/"];

function isApiPath(pathname: string): boolean {
  return API_PREFIXES.some((prefix) => pathname === prefix || pathname.startsWith(prefix));
}

async function readBody(req: IncomingMessage): Promise<Buffer | undefined> {
  if (req.method === "GET" || req.method === "HEAD") return undefined;
  const chunks: Buffer[] = [];
  for await (const chunk of req) chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
  return chunks.length > 0 ? Buffer.concat(chunks) : undefined;
}

async function startE2EServer(studio: Studio) {
  const indexHtml = await readFile(join(WEB_DIST, "index.html"));
  let origin = "http://127.0.0.1";

  const server = createServer(async (req: IncomingMessage, res: ServerResponse) => {
    try {
      const url = new URL(req.url ?? "/", origin);
      if (isApiPath(url.pathname)) {
        const headers = new Headers();
        for (const [key, value] of Object.entries(req.headers)) {
          if (value === undefined) continue;
          const joined = Array.isArray(value) ? value.join(", ") : value;
          if (key.toLowerCase() === "origin" && joined === origin) {
            headers.set("origin", studio.deps.config.publicOrigin);
          } else if (key.toLowerCase() === "cookie") {
            // Translate the localhost test cookie to the production __Host- cookie name for Hono.
            headers.set("cookie", joined.replaceAll(`${E2E_COOKIE}=`, `${SESSION_COOKIE}=`));
          } else {
            headers.set(key, joined);
          }
        }
        const body = await readBody(req);
        const webReq = new Request(url.toString(), {
          method: req.method ?? "GET",
          headers,
          ...(body ? { body: new Uint8Array(body) } : {}),
        });
        const webRes = await studio.app.fetch(webReq);
        res.statusCode = webRes.status;
        webRes.headers.forEach((value, key) => {
          if (key.toLowerCase() === "set-cookie") {
            res.appendHeader("set-cookie", value.replaceAll(`${SESSION_COOKIE}=`, `${E2E_COOKIE}=`).replace(/;\s*Secure/gi, ""));
          } else {
            res.setHeader(key, value);
          }
        });
        const buf = Buffer.from(await webRes.arrayBuffer());
        res.end(buf);
        return;
      }

      // Static web/dist files with SPA fallback to index.html, matching CloudFront + S3.
      const rel = url.pathname === "/" ? "index.html" : url.pathname.replace(/^\/+/, "");
      const candidate = resolve(WEB_DIST, rel);
      if (candidate.startsWith(WEB_DIST)) {
        try {
          const data = await readFile(candidate);
          res.statusCode = 200;
          res.setHeader("content-type", MIME[extname(candidate)] ?? "application/octet-stream");
          res.end(data);
          return;
        } catch {
          // Fall through to SPA index.html for client-side routes.
        }
      }
      res.statusCode = 200;
      res.setHeader("content-type", "text/html; charset=utf-8");
      res.end(indexHtml);
    } catch (error) {
      res.statusCode = 500;
      res.setHeader("content-type", "text/plain; charset=utf-8");
      res.end(error instanceof Error ? error.message : "server error");
    }
  });

  await new Promise<void>((resolveReady) => server.listen(0, "127.0.0.1", resolveReady));
  const address = server.address() as AddressInfo;
  origin = `http://127.0.0.1:${address.port}`;
  return { server, baseUrl: origin };
}

async function seedStudio(): Promise<{ studio: Studio; ownerSessionId: string; memberSessionId: string; packPath: string; prospectId: string }> {
  const logoUrl = "https://wongi.example/logo.png";
  const studio = await createStudio({
    net: fakeNet({ [logoUrl]: { body: REAL_PNG, headers: { "content-type": "image/png" } } }),
  });
  await approvedClient(studio);

  // 1. Seed 2 Showcase best ads (with real PNG bytes so Chromium loads them with naturalWidth > 0).
  const ownerCookie = await sessionCookie(studio, "owner");
  const ownerPost = (path: string, body: unknown) =>
    studio.app.request(path, {
      method: "POST",
      headers: { cookie: ownerCookie, origin: studio.deps.config.publicOrigin, "content-type": "application/json" },
      body: JSON.stringify(body),
    });

  for (const ad of [
    { brand: "Oatside", title: "Last one already?", why: "Fridge-door product truth." },
    { brand: "Wongi", title: "Curls on the first bite", why: "Close-up texture proof." },
  ]) {
    const up = (await json(await ownerPost("/api/showcase/upload", { type: "image/png", bytes: REAL_PNG.byteLength }))) as { uploadId: string };
    await studio.pictures.put(`outreach/inbox/showcase/${up.uploadId}`, REAL_PNG, "image/png");
    const created = await ownerPost("/api/showcase/items", {
      uploadId: up.uploadId,
      brand: ad.brand,
      title: ad.title,
      why: ad.why,
      kinds: ["v2", "v3"],
    });
    expect(created.status).toBe(201);
  }

  // 2. Seed an Outreach prospect via the real prospect loader so /outreach and /outreach/prospects have live data.
  const prospectId = "00001";
  await loadProspects(studio, [row(1, { brand: "Sunburst Bakery", email: "hello@sunburst.example" })]);

  // 3. Seed an empty duplicate brand so Scenario 2 can verify safe empty-brand removal end-to-end.
  await studio.services.brands.saveBrand({
    name: "Empty Duplicate",
    url: "https://empty-duplicate.example",
    palette: [],
    fonts: [],
    voice: "",
    neverSay: [],
    savedBy: "owner@example.com",
  });

  // 4. Seed a published Client Pack so /c/<token> can be verified unauthenticated end-to-end.
  const batchOf = await pickedBatch(studio, "v2");
  const batchId = batchOf.batch.id;
  await studio.table.put({ pk: "BATCH", sk: batchId, ...(await studio.services.batches.get(batchId)), state: "done" });
  for (const id of ["final-1", "final-2", "final-3"]) {
    await studio.pictures.put(`batches/${batchId}/${id}.png`, REAL_PNG, "image/png");
  }
  const makeImg = (id: string): BatchImage => ({
    id,
    batchId,
    kind: "typeset",
    key: `batches/${batchId}/${id}.png`,
    createdAt: "2026-11-21T12:00:00.000Z",
  });
  studio.services.board.finals = async () =>
    (["idea-1", "idea-2", "idea-3"] as const).map((ideaId, idx) => ({
      ideaId,
      pick: { ideaId, imageId: `${ideaId}-d1`, ownerSaid: "this one", at: "", by: "owner@example.com" },
      missing: [],
      delivered: makeImg(`final-${idx + 1}`),
    }));
  const rules = { rulesVersion: RULES_VERSION };
  const variant = (headline: string) => ({
    primary: "The skin is the best part. We fry it until it curls, then coat every piece in salted egg.",
    headline,
    description: "Order the salted egg fish skin",
    cta: "Order Now",
  });
  const savedCopy = await callTool(studio, "meta_save", {
    ...rules,
    batchId,
    ads: ["idea-1", "idea-2", "idea-3"].map((ideaId) => ({ ideaId, variants: [variant("The skin, done right"), variant("Skin first")] })),
  });
  await callTool(studio, "meta_approve", {
    ...rules,
    batchId,
    ads: savedCopy.value.saved.map(({ ideaId, version }: { ideaId: string; version: number }) => ({ ideaId, version, ownerSaid: "yes" })),
  });
  const published = await callTool(studio, "pack_publish", {
    ...rules,
    batchId,
    why: ["idea-1", "idea-2", "idea-3"].map((ideaId) => ({ ideaId, why: "Buyers come back for the crisp texture." })),
    launchPlan: ["Put all three ads in one ad set.", "Run for 72 hours.", "Pause any ad below baseline CTR."],
  });
  expect(published.ok).toBe(true);
  const packPath = new URL(published.value.link as string).pathname;

  const ownerSessionId = await createSession(
    studio.table,
    config,
    { sub: "sub-owner", email: "owner@example.com", role: "owner", disabled: false },
    studio.clock.now,
  );
  const memberSessionId = await createSession(
    studio.table,
    config,
    { sub: "sub-member", email: "member@example.com", role: "member", disabled: false },
    studio.clock.now,
  );

  return { studio, ownerSessionId, memberSessionId, packPath, prospectId };
}

async function attachMediaInterceptor(context: BrowserContext, studio: Studio): Promise<void> {
  await context.route("https://pictures.example/**", async (route) => {
    const url = new URL(route.request().url());
    const key = url.pathname.replace(/^\/+/, "");
    const file = studio.pictures.files.get(key);
    if (!file) {
      await route.fulfill({ status: 404, body: "not found" });
      return;
    }
    await route.fulfill({ status: 200, contentType: file.type, body: Buffer.from(file.body) });
  });
}

function attachErrorTraps(page: Page) {
  const consoleErrors: string[] = [];
  const pageErrors: string[] = [];
  const serverErrors: string[] = [];
  page.on("console", (msg) => {
    if (msg.type() === "error") consoleErrors.push(msg.text());
  });
  page.on("pageerror", (err) => pageErrors.push(err.message));
  page.on("response", (res) => {
    if (res.status() >= 500) serverErrors.push(`${res.status()} ${res.url()}`);
  });
  return { consoleErrors, pageErrors, serverErrors };
}

describe("a11-wild end-to-end browser verification", () => {
  let studio: Studio;
  let ownerSessionId: string;
  let memberSessionId: string;
  let packPath: string;
  let prospectId: string;
  let baseUrl: string;
  let closeServer: () => Promise<void>;
  let browser: Browser;
  const results: ScenarioResult[] = [];
  const suiteStartedAt = Date.now();

  beforeAll(async () => {
    await rm(REPORT_DIR, { recursive: true, force: true });
    await mkdir(SCREENSHOTS_DIR, { recursive: true });
    const seeded = await seedStudio();
    studio = seeded.studio;
    ownerSessionId = seeded.ownerSessionId;
    memberSessionId = seeded.memberSessionId;
    packPath = seeded.packPath;
    prospectId = seeded.prospectId;

    const started = await startE2EServer(studio);
    baseUrl = started.baseUrl;
    closeServer = () => new Promise<void>((r) => started.server.close(() => r()));
    browser = await chromium.launch({ headless: true });
  });

  afterAll(async () => {
    if (browser) await browser.close();
    if (closeServer) await closeServer();

    const report = {
      suite: "a11-wild-e2e",
      generatedAt: new Date().toISOString(),
      durationMs: Date.now() - suiteStartedAt,
      passed: results.every((r) => r.passed),
      scenarios: results,
    };
    await writeFile(join(REPORT_DIR, "report.json"), `${JSON.stringify(report, null, 2)}\n`, "utf8");
    const lines = [
      "# a11-wild E2E Verification Artifact",
      "",
      `- Status: ${report.passed ? "PASS" : "FAIL"}`,
      `- Scenarios: ${results.filter((r) => r.passed).length}/${results.length} passed`,
      `- Duration: ${report.durationMs}ms`,
      "",
      "| Scenario | Status | Duration | Errors | Screenshot |",
      "|---|---|---:|---:|---|",
      ...results.map(
        (r) =>
          `| ${r.name} | ${r.passed ? "PASS" : "FAIL"} | ${r.durationMs}ms | ${r.consoleErrors.length + r.pageErrors.length + r.serverErrors.length} | \`screenshots/${r.screenshot}\` |`,
      ),
      "",
    ];
    await writeFile(join(REPORT_DIR, "summary.md"), lines.join("\n"), "utf8");
  });

  async function runScenario(
    name: string,
    screenshot: string,
    sessionId: string | undefined,
    fn: (page: Page, context: BrowserContext) => Promise<string>,
  ) {
    const started = Date.now();
    const context = await browser.newContext({ viewport: { width: 1280, height: 800 } });
    await attachMediaInterceptor(context, studio);
    if (sessionId) {
      await context.addCookies([{ name: E2E_COOKIE, value: sessionId, url: baseUrl }]);
    }
    const page = await context.newPage();
    const traps = attachErrorTraps(page);
    let passed = false;
    let details = "";
    try {
      details = await fn(page, context);
      await page.screenshot({ path: join(SCREENSHOTS_DIR, screenshot), fullPage: true });
      expect(traps.pageErrors).toEqual([]);
      expect(traps.serverErrors).toEqual([]);
      passed = true;
    } finally {
      results.push({
        name,
        passed,
        durationMs: Date.now() - started,
        screenshot,
        consoleErrors: traps.consoleErrors,
        pageErrors: traps.pageErrors,
        serverErrors: traps.serverErrors,
        details,
      });
      await context.close();
    }
  }

  it("1. signed-out visitors see Sign in and cannot access private owner APIs", async () => {
    await runScenario("Signed-out auth boundary", "01-signed-out.png", undefined, async (page) => {
      await page.goto(`${baseUrl}/`, { waitUntil: "networkidle" });
      await page.getByRole("link", { name: /sign in/i }).waitFor({ state: "visible" });
      const showcaseStatus = await page.evaluate(async () => (await fetch("/api/showcase")).status);
      expect(showcaseStatus).toBe(401);
      return "Sign-in wall shown; /api/showcase returned 401";
    });
  });

  it("2. signed-in owner navigates Studio home, Brands search/filter, merged Clients/Taste, Spend, and mobile 390px", async () => {
    await runScenario("Owner Studio navigation", "02-studio-home.png", ownerSessionId, async (page) => {
      await page.goto(`${baseUrl}/`, { waitUntil: "networkidle" });
      await page.getByText("owner@example.com").waitFor({ state: "visible" });
      expect(await page.title()).toContain("Studio");
      expect(await page.locator('a[href="#main-content"]').count()).toBe(1);

      let brandFetches = 0;
      page.on("request", (req) => {
        if (new URL(req.url()).pathname === "/api/brands" && req.method() === "GET") brandFetches += 1;
      });
      await page.getByRole("link", { name: /^brands/i }).first().click();
      await page.waitForURL(`${baseUrl}/brands`);
      await page.waitForFunction(() => document.title.includes("Brands"));
      await page.getByText("Wongi").first().waitFor({ state: "visible" });
      // Repeat navigation inside the stale window should hit the SWR cache without re-fetching /api/brands.
      await page.getByRole("link", { name: /^studio/i }).first().click();
      await page.waitForURL(`${baseUrl}/`);
      await page.getByRole("link", { name: /^brands/i }).first().click();
      await page.waitForURL(`${baseUrl}/brands`);
      await page.getByText("Wongi").first().waitFor({ state: "visible" });
      expect(brandFetches).toBe(1);
      await page.getByPlaceholder(/search .* brands/i).fill("Wongi");
      await page.getByText("Wongi").first().waitFor({ state: "visible" });
      await page.getByRole("link", { name: /wongi/i }).first().click();
      await page.getByLabel(/a choice for this brand/i).fill("Keep the foil pouch centred.");
      await page.getByRole("button", { name: /keep it/i }).click();
      await page.getByRole("status").filter({ hasText: "Brand choice saved" }).waitFor({ state: "visible" });
      expect(await page.getByRole("button", { name: /remove empty brand/i }).count()).toBe(0);

      // Remove empty duplicate brand via UI + toast confirmation.
      await page.getByRole("link", { name: /^brands$/i }).first().click();
      await page.waitForURL(`${baseUrl}/brands`);
      await page.getByRole("link", { name: /empty duplicate/i }).first().click();
      page.once("dialog", (dialog) => void dialog.accept());
      await page.getByRole("button", { name: /remove empty brand/i }).click();
      await page.getByRole("status").filter({ hasText: "Brand removed" }).waitFor({ state: "visible" });
      await page.waitForURL(`${baseUrl}/brands`);
      await page.getByText("Wongi").first().waitFor({ state: "visible" });
      await page.getByText("Empty Duplicate").waitFor({ state: "detached" });

      // Merged nav: /clients links to full /packs history & results; /calibration redirects to /taste#calibration.
      await page.goto(`${baseUrl}/clients`, { waitUntil: "networkidle" });
      await page.getByRole("link", { name: /full pack history and ad results/i }).click();
      await page.waitForURL(`${baseUrl}/packs`);
      await page.getByText(/seaweed crisps/i).first().waitFor({ state: "visible" });
      await page.goto(`${baseUrl}/calibration`, { waitUntil: "networkidle" });
      await page.waitForURL(`${baseUrl}/taste#calibration`);
      await page.getByText("Critic calibration").waitFor({ state: "visible" });

      await page.getByRole("button", { name: /^more|taste/i }).first().click();
      await page.getByRole("link", { name: /^spend/i }).first().click();
      await page.waitForURL(`${baseUrl}/spend`);
      await page.getByText("Monthly cap", { exact: true }).waitFor({ state: "visible" });
      expect(await page.getByRole("progressbar").count()).toBe(2);

      // Clickable wordmark returns to Studio home.
      await page.getByRole("link", { name: /a11 wild/i }).first().click();
      await page.waitForURL(`${baseUrl}/`);

      // Mobile 390px viewport must have zero horizontal page overflow.
      await page.setViewportSize({ width: 390, height: 844 });
      await page.goto(`${baseUrl}/brands`, { waitUntil: "networkidle" });
      const overflow = await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth);
      expect(overflow).toBe(false);
      await page.setViewportSize({ width: 1280, height: 800 });
      await page.goto(`${baseUrl}/`, { waitUntil: "networkidle" });
      return "Verified skip link, dynamic titles, Brands search, /clients->/packs history & /calibration->/taste merges, Spend campaign bar, wordmark home link, and zero 390px mobile overflow";
    });
  });

  it("3. owner opens dark Showcase gallery, inspects ad in full-screen viewer, and member is blocked (403)", async () => {
    await runScenario("Owner Showcase + full-screen viewer", "03-showcase-viewer.png", ownerSessionId, async (page) => {
      await page.goto(`${baseUrl}/showcase`, { waitUntil: "networkidle" });
      await page.getByText("Oatside").first().waitFor({ state: "visible" });
      await page.getByText("Wongi").first().waitFor({ state: "visible" });

      // Confirm seeded images actually decoded in Chromium.
      const loadedImages = await page.evaluate(() =>
        Array.from(document.querySelectorAll("img")).filter((img) => img.complete && img.naturalWidth > 0).length,
      );
      expect(loadedImages).toBeGreaterThanOrEqual(2);

      // Open the full-screen viewer on the first ad and verify counter + close button.
      await page.locator("article button, button:has(img)").first().click();
      await page.getByText(/1\s*\/\s*2/).waitFor({ state: "visible" });
      await page.getByRole("button", { name: /close/i }).click();

      // Verify dark-surface CRUD toast on Showcase reorder.
      await page.getByRole("button", { name: /manage/i }).click();
      await page.getByRole("button", { name: /move right|move down|later/i }).first().click();
      await page.getByRole("status").filter({ hasText: "Order saved" }).waitFor({ state: "visible" });

      // Separate member context must receive 403 from /api/showcase (checked inside runScenario so failures mark the report FAIL).
      const memberCtx = await browser.newContext();
      try {
        await memberCtx.addCookies([{ name: E2E_COOKIE, value: memberSessionId, url: baseUrl }]);
        const memberPage = await memberCtx.newPage();
        await memberPage.goto(`${baseUrl}/`, { waitUntil: "networkidle" });
        const memberStatus = await memberPage.evaluate(async () => (await fetch("/api/showcase")).status);
        expect(memberStatus).toBe(403);
      } finally {
        await memberCtx.close();
      }
      return `Loaded ${loadedImages} real images, opened full-screen viewer (1 / 2), verified dark Showcase reorder toast, and blocked member with 403`;
    });
  });

  it("4. Outreach & Prospects match dashboard theme (no .reading) and open prospect detail", async () => {
    await runScenario("Outreach theme & prospect detail", "04-outreach-prospects.png", ownerSessionId, async (page) => {
      await page.goto(`${baseUrl}/outreach`, { waitUntil: "networkidle" });
      expect(await page.locator(".reading").count()).toBe(0);

      await page.goto(`${baseUrl}/outreach/prospects`, { waitUntil: "networkidle" });
      expect(await page.locator(".reading").count()).toBe(0);
      await page.getByText("Sunburst Bakery").waitFor({ state: "visible" });

      await page.goto(`${baseUrl}/outreach/prospects/${prospectId}`, { waitUntil: "networkidle" });
      expect(await page.locator(".reading").count()).toBe(0);
      await page.getByText("Sunburst Bakery").first().waitFor({ state: "visible" });
      return "Verified /outreach, /outreach/prospects, and detail page have no .reading and render Sunburst Bakery";
    });
  });

  it("5. unauthenticated client opens /c/<token> pack link, sees top overview + copy buttons, and gets toast on comment", async () => {
    await runScenario("Unauthenticated Client Pack portal", "05-client-pack.png", undefined, async (page, context) => {
      await context.grantPermissions(["clipboard-read", "clipboard-write"], { origin: baseUrl });
      await page.goto(`${baseUrl}${packPath}`, { waitUntil: "networkidle" });
      await page.getByText("3 ads ready").waitFor({ state: "visible" });
      await page.getByText("The skin, done right").first().waitFor({ state: "visible" });
      const firstAdName = await page.locator("code").first().innerText();
      await page.getByRole("button", { name: /^copy ad name$/i }).first().click();
      await page.getByRole("status").filter({ hasText: "Ad name copied" }).waitFor({ state: "visible" });
      const copiedText = await page.evaluate(() => navigator.clipboard.readText());
      expect(copiedText).toBe(firstAdName);
      const loadedImages = await page.evaluate(() =>
        Array.from(document.querySelectorAll("img")).filter((img) => img.complete && img.naturalWidth > 0).length,
      );
      expect(loadedImages).toBeGreaterThanOrEqual(1);

      await page.getByLabel(/write a comment/i).fill("Looks clean and clear.");
      await page.getByRole("button", { name: /send the comment/i }).click();
      await page.getByRole("status").filter({ hasText: "Comment sent" }).waitFor({ state: "visible" });

      // Mobile 390px check on Client Pack portal.
      await page.setViewportSize({ width: 390, height: 844 });
      const overflow = await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth);
      expect(overflow).toBe(false);
      await page.setViewportSize({ width: 1280, height: 800 });
      return `Opened ${packPath} without sign-in; verified top overview bar, clipboard Copy (${firstAdName}) + toast, ${loadedImages} real pack images, Comment sent toast, and zero 390px mobile overflow`;
    });
  });
});
