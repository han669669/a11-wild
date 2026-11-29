import { BATCH_KINDS, type BrandKit, type BrandPage, type BrandSummary, CANON_SCOPES, type CanonScope, type ScopedCanon, SHOWCASE_UPLOAD_MAX_BYTES, type TastePage } from "@a11-wild/shared";
import type { Hono, MiddlewareHandler } from "hono";
import { z } from "zod";
import type { Deps } from "../app.js";
import { AttentionService } from "../attention/service.js";
import { log } from "../log.js";
import { Refusal } from "../mcp/registry.js";
import { scopeOf } from "../taste/canon.js";
import { forMember } from "../spend/ledger.js";
import { requireOwner, type SessionEnv } from "./guards.js";

const SCOPE = z.strictObject({ kind: z.enum(CANON_SCOPES), brandId: z.string().min(1).max(64).optional() });
const CANON = z.strictObject({ text: z.string().max(40_000), reason: z.string().max(500), scope: SCOPE.optional() });
const RESTORE = z.strictObject({ version: z.number().int().min(1), reason: z.string().min(1).max(500), scope: SCOPE.optional() });
const DECIDE = z.strictObject({ approve: z.boolean(), ownerSaid: z.string().trim().min(1).max(500) });
const NOTE = z.strictObject({ note: z.string().trim().min(1).max(500) });
const LEARNING_SHOWN = 50;
const SAID = z.strictObject({ ideaId: z.string().min(1).max(64), ownerSaid: z.string().min(1).max(1000) });
const CONCEPT_PICK = z.strictObject({ picks: z.array(SAID).length(3), passes: z.array(SAID).max(30).optional() });
const PICK = z.strictObject({ ideaId: z.string().min(1).max(64), imageId: z.string().min(1).max(64).nullable(), ownerSaid: z.string().min(1).max(2000) });
const SHOWCASE_UPLOAD = z.strictObject({ type: z.string().min(1).max(40), bytes: z.number().int().min(1).max(SHOWCASE_UPLOAD_MAX_BYTES) });
const SHOWCASE_CREATE = z.strictObject({
  uploadId: z.string().min(1).max(64),
  thumbUploadId: z.string().min(1).max(64).optional(),
  width: z.number().int().min(1).max(16_000).optional(),
  height: z.number().int().min(1).max(16_000).optional(),
  brand: z.string().trim().min(1).max(80),
  title: z.string().trim().min(1).max(200),
  why: z.string().trim().min(1).max(500),
  kinds: z.array(z.enum(BATCH_KINDS)).min(1).max(3).default(["v2", "v3"]),
  loose: z.boolean().optional(),
});
const SHOWCASE_UPDATE = z.strictObject({
  brand: z.string().trim().min(1).max(80).optional(),
  title: z.string().trim().min(1).max(200).optional(),
  why: z.string().trim().min(1).max(500).optional(),
  kinds: z.array(z.enum(BATCH_KINDS)).min(1).max(3).optional(),
  loose: z.boolean().optional(),
});
const SHOWCASE_REORDER = z.strictObject({ ids: z.array(z.string().min(1).max(64)).max(100) });

/** The dashboard's read of what the studio knows: brands, facts, truth sheets, taste and spend. */
export function studioRoutes(
  routes: Hono<SessionEnv>,
  deps: Deps,
  session: MiddlewareHandler<SessionEnv>,
  ownerWrite: readonly [MiddlewareHandler<SessionEnv>, MiddlewareHandler, MiddlewareHandler<SessionEnv>],
): void {
  const { brands, facts, truth, batches, packs, ledger, canon, tasteLog, swipe, board, calibration, done, conceptBoard, conceptPicks, learning, proposals, brandNotes, made, showcase } = deps.studio;
  /** The scope a request names. A brand's scope names a brand the studio has. */
  async function scopeIn(input: { kind: CanonScope["kind"]; brandId?: string | undefined } | undefined): Promise<CanonScope> {
    const scope = scopeOf(input);
    if (scope.kind === "brand") await brands.brand(scope.brandId as string);
    return scope;
  }
  /** A refusal is written for the person: it says what to change. */
  const refused = (error: unknown) => {
    if (error instanceof Refusal) return { error: "refused", message: error.message };
    throw error;
  };
  const logoUrl = (brand: BrandKit) => (brand.logo ? deps.pictures.viewUrl(brand.logo.key) : null);

  routes.get("/api/brands", session, async (c) => {
    const list = await Promise.all(
      (await brands.brands()).map(
        async (brand): Promise<BrandSummary> => ({
          brand,
          logoUrl: await logoUrl(brand),
          products: (await brands.products(brand.id)).map(({ id, name }) => ({ id, name })),
        }),
      ),
    );
    return c.json({ brands: list.sort((a, b) => a.brand.name.localeCompare(b.brand.name)) });
  });

  routes.get("/api/brands/:brandId", session, async (c) => {
    const brandId = c.req.param("brandId");
    const brand = (await brands.brands()).find((kit) => kit.id === brandId);
    if (!brand) return c.json({ error: "not_found" }, 404);
    const products = await Promise.all(
      (await brands.products(brandId)).map(async (product) => ({
        product: { ...product, photos: await Promise.all(product.photos.map(async (photo) => ({ ...photo, viewUrl: await deps.pictures.viewUrl(photo.key) }))) },
        facts: await facts.list(product.id),
        truthSheet: (await truth.get(product.id)) ?? null,
      })),
    );
    const page: BrandPage = {
      brand,
      logoUrl: await logoUrl(brand),
      products,
      batches: (await batches.list()).filter((batch) => batch.brandId === brandId),
      canon: await canon.get({ kind: "brand", brandId }),
      canonVersions: await canon.versions({ kind: "brand", brandId }),
      notes: await brandNotes.list(brandId),
    };
    return c.json(page);
  });

  routes.delete("/api/brands/:brandId", ...ownerWrite, async (c) => {
    const brandId = c.req.param("brandId");
    const found = (await brands.brands()).find((kit) => kit.id === brandId);
    if (!found) return c.json({ error: "not_found" }, 404);
    try {
      const existingBatches = (await batches.list()).filter((batch) => batch.brandId === brandId);
      if (existingBatches.length > 0) {
        return c.json({ error: "refused", message: `Brand ${found.name} still has batches and cannot be removed.` }, 400);
      }
      const existingPacks = (await packs.all()).filter((pack) => pack.brandId === brandId);
      if (existingPacks.length > 0) {
        return c.json({ error: "refused", message: `Brand ${found.name} still has packs and cannot be removed.` }, 400);
      }
      if (await packs.clientLink(brandId)) {
        return c.json({ error: "refused", message: `Brand ${found.name} has a client link and cannot be removed.` }, 400);
      }
      if ((await brandNotes.list(brandId)).length > 0) {
        return c.json({ error: "refused", message: `Brand ${found.name} still has brand notes and cannot be removed.` }, 400);
      }
      if ((await canon.get({ kind: "brand", brandId })).version > 0) {
        return c.json({ error: "refused", message: `Brand ${found.name} still has brand canon rules and cannot be removed.` }, 400);
      }
      const deleted = await brands.deleteBrand(brandId);
      log.info("brand_deleted", { brandId, by: c.get("session").sub });
      return c.json({ deleted: { id: deleted.id, name: deleted.name } });
    } catch (error) {
      return c.json(refused(error), 400);
    }
  });

  // What the owner chose for one brand. He types it himself, so the note is his own words.
  routes.post("/api/brands/:brandId/notes", ...ownerWrite, async (c) => {
    const body = NOTE.safeParse(await c.req.json().catch(() => undefined));
    if (!body.success) return c.json({ error: "bad_request", message: "Send the note, in 500 characters or fewer." }, 400);
    const brandId = c.req.param("brandId");
    if (!(await brands.brands()).some((kit) => kit.id === brandId)) return c.json({ error: "not_found" }, 404);
    const saved = await brandNotes.add({ brandId, note: body.data.note, ownerSaid: body.data.note, savedBy: c.get("session").email });
    log.info("brand_note_saved", { brandId, by: c.get("session").sub });
    return c.json(saved);
  });

  routes.get("/api/spend", session, async (c) => {
    const summary = await ledger.summary();
    return c.json(c.get("session").role === "owner" ? summary : forMember(summary));
  });

  /** The pictures made beside the ads kept. The owner's alone: it counts the work of his earlier tools too. */
  routes.get("/api/made", session, requireOwner, async (c) => c.json(await made.read()));

  /** The owner's private showcase: best ads (shared with AI references), showreel, and appendix. */
  routes.get("/api/showcase", session, requireOwner, async (c) => c.json(await showcase.page()));

  routes.post("/api/showcase/upload", ...ownerWrite, async (c) => {
    const body = SHOWCASE_UPLOAD.safeParse(await c.req.json().catch(() => undefined));
    if (!body.success) return c.json({ error: "bad_request", message: "Send the picture type and byte size (up to 8 MB)." }, 400);
    try {
      return c.json(await showcase.startUpload(body.data));
    } catch (error) {
      return c.json(refused(error), 400);
    }
  });

  routes.post("/api/showcase/items", ...ownerWrite, async (c) => {
    const body = SHOWCASE_CREATE.safeParse(await c.req.json().catch(() => undefined));
    if (!body.success) return c.json({ error: "bad_request", message: "Send the upload id, brand, title and why." }, 400);
    try {
      const created = await showcase.createItem({
        uploadId: body.data.uploadId,
        ...(body.data.thumbUploadId ? { thumbUploadId: body.data.thumbUploadId } : {}),
        ...(body.data.width !== undefined ? { width: body.data.width } : {}),
        ...(body.data.height !== undefined ? { height: body.data.height } : {}),
        brand: body.data.brand,
        title: body.data.title,
        why: body.data.why,
        kinds: body.data.kinds,
        ...(body.data.loose !== undefined ? { loose: body.data.loose } : {}),
        savedBy: c.get("session").email,
      });
      log.info("showcase_item_added", { id: created.id, by: c.get("session").sub });
      return c.json(created, 201);
    } catch (error) {
      return c.json(refused(error), 400);
    }
  });

  routes.patch("/api/showcase/items/:id", ...ownerWrite, async (c) => {
    const body = SHOWCASE_UPDATE.safeParse(await c.req.json().catch(() => undefined));
    if (!body.success) return c.json({ error: "bad_request", message: "Send valid fields to update." }, 400);
    const patch = {
      ...(body.data.brand !== undefined ? { brand: body.data.brand } : {}),
      ...(body.data.title !== undefined ? { title: body.data.title } : {}),
      ...(body.data.why !== undefined ? { why: body.data.why } : {}),
      ...(body.data.kinds !== undefined ? { kinds: body.data.kinds } : {}),
      ...(body.data.loose !== undefined ? { loose: body.data.loose } : {}),
    };
    const updated = await showcase.updateItem(c.req.param("id"), patch);
    if (!updated) return c.json({ error: "not_found" }, 404);
    log.info("showcase_item_updated", { id: updated.id, by: c.get("session").sub });
    return c.json(updated);
  });

  routes.delete("/api/showcase/items/:id", ...ownerWrite, async (c) => {
    const id = c.req.param("id");
    const removed = await showcase.removeItem(id);
    if (!removed) return c.json({ error: "not_found" }, 404);
    log.info("showcase_item_removed", { id, by: c.get("session").sub });
    return c.json({ removed: true });
  });

  routes.post("/api/showcase/reorder", ...ownerWrite, async (c) => {
    const body = SHOWCASE_REORDER.safeParse(await c.req.json().catch(() => undefined));
    if (!body.success) return c.json({ error: "bad_request", message: "Send the ordered list of ids." }, 400);
    const items = await showcase.reorder(body.data.ids);
    log.info("showcase_reordered", { count: items.length, by: c.get("session").sub });
    return c.json({ items });
  });

  routes.get("/api/taste", session, async (c) => {
    const [allBrands, ownerCanon, ownerVersions, logEntries, swipeEntries, allProposals, learningEntries] = await Promise.all([
      brands.brands(),
      canon.get(),
      canon.versions(),
      tasteLog.list({ limit: 100 }),
      swipe.search("", 100),
      proposals.list(),
      learning.list({ limit: LEARNING_SHOWN }),
    ]);
    const brandMap = new Map(allBrands.map((kit) => [kit.id, kit]));
    const nameOf = (scope: CanonScope): string => {
      if (scope.kind === "owner") return "Your taste";
      if (scope.kind === "craft") return "Creative craft";
      if (scope.kind === "performance") return "Performance";
      return brandMap.get(scope.brandId ?? "")?.name ?? "A brand that was removed";
    };
    const scopes: CanonScope[] = [{ kind: "craft" }, { kind: "performance" }, ...allBrands.map((kit): CanonScope => ({ kind: "brand", brandId: kit.id }))];
    const canons = (
      await Promise.all(scopes.map(async (scope): Promise<ScopedCanon> => ({ scope, name: nameOf(scope), canon: await canon.get(scope), versions: await canon.versions(scope) })))
    ).filter((entry) => entry.scope.kind !== "brand" || entry.canon.version > 0);
    const page: TastePage = {
      canon: ownerCanon,
      versions: ownerVersions,
      log: logEntries,
      swipe: swipeEntries,
      canons,
      proposals: await Promise.all(allProposals.map(async (proposal) => ({ ...proposal, scopeName: nameOf(proposal.scope), current: await canon.get(proposal.scope) }))),
      learning: learningEntries.map((entry) => ({ ...entry, scopeName: nameOf(entry.scope) })),
    };
    return c.json(page);
  });

  routes.post("/api/taste/proposals/:id", ...ownerWrite, async (c) => {
    const body = DECIDE.safeParse(await c.req.json().catch(() => undefined));
    if (!body.success) return c.json({ error: "bad_request", message: "Send your yes or no, and a line in your own words." }, 400);
    try {
      const decided = await proposals.decide({ id: c.req.param("id"), ...body.data, by: c.get("session").email });
      log.info("proposal_decided", { id: decided.proposal.id, status: decided.proposal.status, by: c.get("session").sub });
      return c.json(decided);
    } catch (error) {
      return c.json(refused(error), 400);
    }
  });

  routes.post("/api/taste/canon/restore", ...ownerWrite, async (c) => {
    const body = RESTORE.safeParse(await c.req.json().catch(() => undefined));
    if (!body.success) return c.json({ error: "bad_request", message: "Send the version to bring back and a reason." }, 400);
    try {
      const { scope, ...input } = body.data;
      const saved = await canon.restore({ ...input, by: c.get("session").email, scope: await scopeIn(scope) });
      log.info("canon_restored", { version: saved.version, from: input.version, scope: saved.scope?.kind ?? "owner", by: c.get("session").sub });
      return c.json(saved);
    } catch (error) {
      return c.json(refused(error), 400);
    }
  });

  routes.get("/api/taste/canon/:version", session, async (c) => {
    const version = Number(c.req.param("version"));
    if (!Number.isInteger(version) || version < 1) return c.json({ error: "not_found" }, 404);
    try {
      const kind = SCOPE.safeParse({ kind: c.req.query("kind") ?? "owner", ...(c.req.query("brandId") ? { brandId: c.req.query("brandId") } : {}) });
      if (!kind.success) return c.json({ error: "not_found" }, 404);
      return c.json(await canon.version(version, await scopeIn(kind.data)));
    } catch (error) {
      if (error instanceof Refusal) return c.json({ error: "not_found" }, 404);
      throw error;
    }
  });

  routes.post("/api/taste/canon", ...ownerWrite, async (c) => {
    const body = CANON.safeParse(await c.req.json().catch(() => undefined));
    if (!body.success) return c.json({ error: "bad_request", message: "Send the canon's text and a reason." }, 400);
    try {
      const { scope, ...input } = body.data;
      const saved = await canon.save({ ...input, by: c.get("session").email, scope: await scopeIn(scope) });
      log.info("canon_saved", { version: saved.version, scope: saved.scope?.kind ?? "owner", by: c.get("session").sub });
      return c.json(saved);
    } catch (error) {
      // A refusal is written for the person: it says what to change.
      if (error instanceof Refusal) return c.json({ error: "refused", message: error.message }, 400);
      throw error;
    }
  });

  const attention = new AttentionService({ ...deps.studio, approvals: deps.approvals, now: deps.now });

  /** What waits for the owner and what is in work. A member gets the batches only: the rest is the owner's. */
  routes.get("/api/attention", session, async (c) => c.json(await attention.read(c.get("session").role)));

  routes.get("/api/batches/:batchId/board", session, async (c) => {
    try {
      return c.json(await board.board(c.req.param("batchId")));
    } catch (error) {
      if (error instanceof Refusal) return c.json({ error: "not_found" }, 404);
      throw error;
    }
  });

  routes.get("/api/batches/:batchId/concepts", session, async (c) => {
    try {
      return c.json(await conceptBoard.show(c.req.param("batchId")));
    } catch (error) {
      if (error instanceof Refusal) return c.json({ error: "not_found" }, 404);
      throw error;
    }
  });

  routes.post("/api/batches/:batchId/concept-pick", ...ownerWrite, async (c) => {
    const body = CONCEPT_PICK.safeParse(await c.req.json().catch(() => undefined));
    if (!body.success) return c.json({ error: "bad_request", message: "Pick three concepts, and say why for each in your own words." }, 400);
    const { sub, email, role } = c.get("session");
    try {
      const { picks, passes } = body.data;
      const saved = await conceptPicks.save(c.req.param("batchId"), { picks, ...(passes ? { passes } : {}) }, { email, role });
      log.info("concept_pick_saved", { batch: c.req.param("batchId"), concepts: picks.map((pick) => pick.ideaId).join(","), by: sub });
      return c.json(saved);
    } catch (error) {
      if (error instanceof Refusal) return c.json({ error: "refused", message: error.message }, 400);
      throw error;
    }
  });

  routes.get("/api/batches/:batchId/done", session, async (c) => {
    try {
      return c.json(await done.report(await batches.get(c.req.param("batchId"))));
    } catch (error) {
      if (error instanceof Refusal) return c.json({ error: "not_found" }, 404);
      throw error;
    }
  });

  routes.get("/api/calibration", session, async (c) => c.json(await calibration.report()));

  routes.post("/api/batches/:batchId/picks", ...ownerWrite, async (c) => {
    const body = PICK.safeParse(await c.req.json().catch(() => undefined));
    if (!body.success) return c.json({ error: "bad_request", message: "Choose a draft or pass, and say why in your own words." }, 400);
    const { sub, email, role } = c.get("session");
    try {
      const saved = await board.pick(c.req.param("batchId"), body.data, { email, role });
      log.info("pick_saved", { batch: c.req.param("batchId"), idea: body.data.ideaId, by: sub });
      return c.json(saved);
    } catch (error) {
      if (error instanceof Refusal) return c.json({ error: "refused", message: error.message }, 400);
      throw error;
    }
  });
}
