import { FINAL_POINTS } from "@a11-wild/shared";
import { beforeEach, describe, expect, it } from "vitest";
import { batchAtTruth, judgeIdeas, rankDrafts, v1Ideas } from "../helpers/batch.js";
import { approvedClient, callTool, createStudio, type Studio } from "../helpers/deps.js";
import { directionOf, rules, v3AtDirected } from "../helpers/v3.js";
import type { Item } from "../../src/store/table.js";

const SCENE = "One empty pouch lies flat on a yellow seamless, one hard shadow to its right, camera from above.";

let studio: Studio;
let batchId: string;
beforeEach(async () => {
  studio = await createStudio();
  await approvedClient(studio);
  ({ batchId } = await v3AtDirected(studio));
});

const send = (ideaId: string, draft: number | undefined, extra: object = {}) =>
  callTool(studio, "render_submit", { ...rules, batchId, ideaId, kind: "draft", prompt: SCENE, references: ["pack-1"], ...(draft ? { draft } : {}), ...extra });
const urls = () => studio.fal.submits().at(-1)?.body?.image_urls as string[];

describe("a draft of a concept ad", () => {
  it("answers one of the direction's three drafts, and starts from the concept's rough and the real photos", async () => {
    const roughs = (await studio.services.images.list(batchId, "rough")).filter((image) => image.ideaId === "idea-2");
    const sent = await send("idea-2", 2);
    expect(sent).toMatchObject({ ok: true, value: { kind: "draft", draft: 2, directionVersion: 1 } });
    expect(sent.value).not.toHaveProperty("fromId");
    // The rough is the first picture the model sees, then the real pack.
    expect(urls()).toEqual([`https://pictures.example/${roughs.at(-1)?.key}?signed=1`, "https://pictures.example/products/p/pack.jpg?signed=1"]);
  });

  it("is refused with no draft number, or one the direction does not have", async () => {
    const before = studio.fal.submits().length;
    expect(await send("idea-2", undefined)).toMatchObject({ ok: false, error: expect.stringMatching(/Say which draft of the direction this is: draft 1, 2, 3 of idea-2/) });
    expect((await send("idea-2", 4)).ok).toBe(false);
    expect(studio.fal.submits()).toHaveLength(before);
  });

  it("is sent once for each number", async () => {
    const first = await send("idea-2", 1);
    await callTool(studio, "render_status", { batchId, renderId: first.value.id });
    await callTool(studio, "spend_approve", { ...rules, batchId, ownerSaid: "yes" });
    const before = studio.fal.submits().length;
    expect(await send("idea-2", 1)).toMatchObject({ ok: false, error: expect.stringMatching(/Draft 1 of idea-2 \("Question 1\?"\) is already sent/) });
    expect(studio.fal.submits()).toHaveLength(before);
    expect(await send("idea-2", 3)).toMatchObject({ ok: true, value: { draft: 3 } });
  });

  it("gets the real photo of everything the concept shows", async () => {
    const before = studio.fal.submits().length;
    expect(await send("idea-2", 1, { references: [] })).toMatchObject({ ok: false, error: expect.stringMatching(/Real photos first: concept idea-2 shows pack-1/) });
    expect(studio.fal.submits()).toHaveLength(before);
  });

  it("can still be built round a skeleton that holds the real pack", async () => {
    await studio.services.images.add({ id: "s1", batchId, kind: "skeleton", key: `batches/${batchId}/skeletons/s1.png` });
    // Round a skeleton too, the model sees the real photo of each thing the concept shows.
    expect(await send("idea-2", 1, { fromId: "s1", references: [] })).toMatchObject({ ok: false, error: expect.stringMatching(/Real photos first: concept idea-2 shows pack-1/) });
    const sent = await send("idea-2", 1, { fromId: "s1" });
    expect(sent).toMatchObject({ ok: true, value: { fromId: "s1", draft: 1 } });
    expect(urls()[0]).toBe(`https://pictures.example/batches/${batchId}/skeletons/s1.png?signed=1`);
    expect(urls()).toHaveLength(3);
  });

  it("is measured against the pack photo the model was given", async () => {
    const got = (await callTool(studio, "batch_get", { batchId })).value;
    await studio.services.brands.saveProduct({ ...got.product, photos: [...got.product.photos, { key: "products/p/pack-big.jpg", sourceUrl: "https://cdn.wongi.example/pack-big.jpg", kind: "pack", what: "The 230 g pouch" }], savedBy: "owner@example.com" });
    const measured = async (references: string[], draft: number) => {
      const sent = await send("idea-2", draft, { references });
      const { image } = (await callTool(studio, "render_status", { batchId, renderId: sent.value.id })).value;
      if ((await callTool(studio, "batch_get", { batchId })).value.batch.state === "waiting_spend") await callTool(studio, "spend_approve", { ...rules, batchId, ownerSaid: "yes" });
      const job = await callTool(studio, "pack_check", { batchId, imageId: image.id, pack: 1, at: [500, 800], bg: "FFD21E" });
      expect(job.ok ? "" : job.error).toBe("");
      return studio.pixels.events.at(-1)!.input.packKey;
    };
    expect(await measured(["pack-2", "pack-1"], 1)).toBe("products/p/pack-big.jpg");
    expect(await measured(["pack-1"], 2)).toBe("products/p/pack.jpg");
  });

  it("with no rough starts from a plan of the real photos", async () => {
    for (const rough of (await studio.services.images.list(batchId, "rough")).filter((image) => image.ideaId === "idea-2")) await studio.table.delete(`BATCH#${batchId}`, `IMAGE#${rough.id}`);
    const before = studio.fal.submits().length;
    expect(await send("idea-2", 1)).toMatchObject({ ok: false, error: expect.stringMatching(/Concept idea-2 has no rough, so its draft starts from a plan of the real photos/) });
    expect(studio.fal.submits()).toHaveLength(before);
    await studio.services.images.add({ id: "s1", batchId, kind: "skeleton", key: `batches/${batchId}/skeletons/s1.png` });
    expect((await send("idea-2", 1, { fromId: "s1" })).ok).toBe(true);
    expect(urls()).toHaveLength(2);
  });

  it("gets its rough on top of four real photos", async () => {
    const got = (await callTool(studio, "batch_get", { batchId })).value;
    const more = [1, 2].map((n) => ({ key: `products/p/prop${n}.jpg`, sourceUrl: `https://cdn.wongi.example/prop${n}.jpg`, kind: "prop" as const, what: `Prop ${n}` }));
    await studio.services.brands.saveProduct({ ...got.product, photos: [...got.product.photos, ...more], savedBy: "owner@example.com" });
    const four = await send("idea-2", 1, { references: ["pack-1", "food-1", "prop-1", "prop-2"] });
    expect(four.ok ? "" : four.error).toBe("");
    expect(urls()).toHaveLength(5);
    // With no rough, the plan the draft starts from is on top of the four photos too.
    for (const rough of (await studio.services.images.list(batchId, "rough")).filter((image) => image.ideaId === "idea-4")) await studio.table.delete(`BATCH#${batchId}`, `IMAGE#${rough.id}`);
    await callTool(studio, "render_status", { batchId, renderId: four.value.id });
    await studio.services.images.add({ id: "s4", batchId, kind: "skeleton", key: `batches/${batchId}/skeletons/s4.png` });
    const planned = await send("idea-4", 1, { fromId: "s4", references: ["pack-1", "food-1", "prop-1", "prop-2"] });
    expect(planned.ok ? "" : planned.error).toBe("");
    expect(urls()).toHaveLength(5);
  });

  it("keeps the draft number for v3 only", async () => {
    const v1 = await batchAtTruth(studio);
    await callTool(studio, "ideas_save", { ...rules, batchId: v1.batchId, ideas: v1Ideas() });
    await judgeIdeas(studio, v1.batchId);
    const before = studio.fal.submits().length;
    const refused = await callTool(studio, "render_submit", { ...rules, batchId: v1.batchId, ideaId: "idea-1", kind: "draft", prompt: SCENE, references: [], draft: 1 });
    expect(studio.fal.submits()).toHaveLength(before);
    expect(refused).toMatchObject({ ok: false, error: expect.stringMatching(/Only a draft of a concept ad/) });
  });
});

describe("a real-photo plan", () => {
  const plan = (products: object[]) => ({ bg: "FFD21E", products });

  it("uses the rough's pack reference for a food-only skeleton and a legacy draft", async () => {
    const got = (await callTool(studio, "batch_get", { batchId })).value;
    const pouch = {
      key: "products/p/pack-pouch.jpg",
      sourceUrl: "https://cdn.wongi.example/pack-pouch.jpg",
      kind: "pack" as const,
      what: "The 230 g pouch",
    };
    await studio.services.brands.saveProduct({ ...got.product, photos: [...got.product.photos, pouch], savedBy: "owner@example.com" });

    const rough = (await studio.services.renders.list(batchId)).find((render) => render.kind === "rough" && render.ideaId === "idea-2")!;
    const roughRow = await studio.table.get<Item>(`BATCH#${batchId}`, `RENDER#${rough.id}`);
    await studio.table.put({ ...roughRow!, pack: "pack-1", packPhotos: ["pack-1", "pack-2"] });
    const ideas = await studio.services.batches.ideas(batchId);
    await studio.services.batches.saveIdeas(batchId, ideas.map((idea) => idea.id === "idea-2" ? { ...idea, shows: [] } : idea), "owner@example.com");

    const made = await callTool(studio, "skeleton_make", { ...rules, batchId, ideaId: "idea-2", plan: plan([{ cx: 0.5, base: 0.8, height: 0.3, photo: "food-1" }]) });
    if (!made.ok) throw new Error(made.error);
    const skeleton = await callTool(studio, "pixel_status", { batchId, jobId: made.value.id });
    if (!skeleton.ok) throw new Error(skeleton.error);

    studio.clock.now = new Date(studio.clock.now.getTime() + 1000);
    const sent = await send("idea-2", 1, { fromId: skeleton.value.image.id, references: [] });
    if (!sent.ok) throw new Error(sent.error);
    expect(await studio.services.renders.get(batchId, sent.value.id)).toMatchObject({ roughId: rough.id });
    const rendered = await callTool(studio, "render_status", { batchId, renderId: sent.value.id });
    if (!rendered.ok) throw new Error(rendered.error);
    const imageId = rendered.value.image.id;
    if ((await callTool(studio, "batch_get", { batchId })).value.batch.state === "waiting_spend") {
      await callTool(studio, "spend_approve", { ...rules, batchId, ownerSaid: "yes" });
    }
    const second = await send("idea-2", 2, { references: [] });
    if (!second.ok) throw new Error(second.error);
    const secondRendered = await callTool(studio, "render_status", { batchId, renderId: second.value.id });
    if (!secondRendered.ok) throw new Error(secondRendered.error);
    if ((await callTool(studio, "batch_get", { batchId })).value.batch.state === "waiting_spend") {
      await callTool(studio, "spend_approve", { ...rules, batchId, ownerSaid: "yes" });
    }

    const looked = await callTool(studio, "checks_save", { ...rules, batchId, imageId, items: [] });
    expect(looked.value.stillMissing).toContain(`pack_check for picture ${imageId}`);

    const measure = await callTool(studio, "pack_check", { batchId, imageId, photo: "pack-2", pack: 2, at: [500, 800], bg: "FFD21E" });
    if (!measure.ok) throw new Error(measure.error);
    expect(studio.pixels.events.at(-1)!.input).toMatchObject({ packKey: pouch.key, pack: 2 });

    const draftRow = await studio.table.get<Item>(`BATCH#${batchId}`, `RENDER#${sent.value.id}`);
    const { roughId: _roughId, ...legacyDraft } = draftRow!;
    await studio.table.put(legacyDraft);
    const legacyMeasure = await callTool(studio, "pack_check", { batchId, imageId, photo: "pack-2", pack: 2, at: [500, 800], bg: "FFD21E" });
    if (!legacyMeasure.ok) throw new Error(legacyMeasure.error);
    expect(studio.pixels.events.at(-1)!.input).toMatchObject({ packKey: pouch.key, pack: 2 });
  });

  it("is made after the direction, from the product's saved real photos by name", async () => {
    const made = await callTool(studio, "skeleton_make", { ...rules, batchId, ideaId: "idea-2", plan: plan([{ cx: 0.3, base: 0.8, height: 0.3 }, { cx: 0.7, base: 0.8, height: 0.2, photo: "food-1" }]) });
    expect(made.ok ? "" : made.error).toBe("");
    const { input } = studio.pixels.events.at(-1)!;
    expect(input).toMatchObject({ packKey: "products/p/pack.jpg", plan: { products: [{ cx: 0.3 }, { cx: 0.7, photoKey: "products/p/food.jpg" }] } });
    // A photo the product does not have is refused, and no file name an agent types is read.
    expect(await callTool(studio, "skeleton_make", { ...rules, batchId, ideaId: "idea-2", plan: plan([{ cx: 0.5, base: 0.8, height: 0.3, photo: "prop-1" }]) })).toMatchObject({ ok: false, error: expect.stringMatching(/Real photos first: this product has no photo prop-1/) });
    expect((await callTool(studio, "skeleton_make", { ...rules, batchId, ideaId: "idea-2", plan: plan([{ cx: 0.5, base: 0.8, height: 0.3, photoKey: "products/other/x.jpg" }]) })).ok).toBe(false);
  });

  it("is saved beside its picture, and the draft built round it keeps it", async () => {
    const made = await callTool(studio, "skeleton_make", { ...rules, batchId, ideaId: "idea-2", plan: plan([{ cx: 0.5, base: 0.8, height: 0.4, photo: "food-1" }]) });
    const skeleton = (await callTool(studio, "pixel_status", { batchId, jobId: made.value.id })).value.image.id as string;
    expect((await studio.services.jobs.get(batchId, skeleton)).input).toMatchObject({ plan: { bg: "#FFD21E", products: [{ photoKey: "products/p/food.jpg", height: 0.4 }] } });
    const sent = await send("idea-2", 1, { fromId: skeleton });
    expect(sent).toMatchObject({ ok: true, value: { fromId: skeleton } });
  });

  it("needs no pack photo when each item names a real photo", async () => {
    const got = (await callTool(studio, "batch_get", { batchId })).value;
    await studio.services.brands.saveProduct({ ...got.product, photos: got.product.photos.filter((photo: { kind: string }) => photo.kind !== "pack"), savedBy: "owner@example.com" });
    const bare = await callTool(studio, "skeleton_make", { ...rules, batchId, ideaId: "idea-2", bg: "FFD21E" });
    expect(bare).toMatchObject({ ok: false, error: expect.stringMatching(/this product has no pack photo, so the skeleton is a plan in which each item names a saved real photo/) });
    const mixed = await callTool(studio, "skeleton_make", { ...rules, batchId, ideaId: "idea-2", plan: plan([{ cx: 0.3, base: 0.8, height: 0.3 }, { cx: 0.7, base: 0.8, height: 0.2, photo: "food-1" }]) });
    expect(mixed.ok).toBe(false);
    const made = await callTool(studio, "skeleton_make", { ...rules, batchId, ideaId: "idea-2", plan: plan([{ cx: 0.5, base: 0.8, height: 0.4, photo: "food-1" }]) });
    expect(made.ok ? "" : made.error).toBe("");
    expect(studio.pixels.events.at(-1)!.input).not.toHaveProperty("packKey");
  });
});

describe("a draft that shows the food alone", () => {
  // The real failure (IRVINS concept ads, 22-11-2026): a row of real fish skin pieces with no pouch in it could never be checked,
  // because the product has a pack photo and the board asked for the pack measure of a picture with no pack.
  it("owes no pack measure, and a draft that shows the pack still does", async () => {
    const ideas = await studio.services.batches.ideas(batchId);
    await studio.services.batches.saveIdeas(batchId, ideas.map((idea) => (idea.id === "idea-4" ? { ...idea, shows: ["food-1"] } : idea)), "owner@example.com");
    const rough = (await studio.services.renders.list(batchId)).find((render) => render.kind === "rough" && render.ideaId === "idea-4")!;
    const roughRow = await studio.table.get<Item>(`BATCH#${batchId}`, `RENDER#${rough.id}`);
    const { pack: _pack, packPhotos: _packPhotos, ...foodRough } = roughRow!;
    await studio.table.put(foodRough);
    const made = async (ideaId: string, references: string[]) => {
      const sent = await send(ideaId, 1, { references });
      if (!sent.ok) throw new Error(sent.error);
      return (await callTool(studio, "render_status", { batchId, renderId: sent.value.id })).value.image.id as string;
    };
    const food = await made("idea-4", ["food-1"]);
    const pack = await made("idea-2", ["pack-1"]);
    await callTool(studio, "checks_save", { ...rules, batchId, imageId: food, items: [] });
    const looked = await callTool(studio, "checks_save", { ...rules, batchId, imageId: pack, items: [] });
    expect(looked.value.stillMissing).toContain(`pack_check for picture ${pack}`);
    expect(looked.value.stillMissing).not.toContain(`pack_check for picture ${food}`);
    expect(looked.value.stillMissing).not.toContain(`checks_save for picture ${food}`);
  });

  it("settles rough-only pack checks on a food-only draft and its final", async () => {
    const ideas = await studio.services.batches.ideas(batchId);
    await studio.services.batches.saveIdeas(batchId, ideas.map((idea) => idea.id === "idea-4" ? { ...idea, shows: ["food-1"] } : idea), "owner@example.com");
    const skeletonJob = await callTool(studio, "skeleton_make", {
      ...rules,
      batchId,
      ideaId: "idea-4",
      plan: { bg: "FFD21E", products: [{ cx: 0.5, base: 0.8, height: 0.3, photo: "food-1" }] },
    });
    if (!skeletonJob.ok) throw new Error(skeletonJob.error);
    const skeleton = await callTool(studio, "pixel_status", { batchId, jobId: skeletonJob.value.id });
    if (!skeleton.ok) throw new Error(skeleton.error);
    const copies = new Map((await studio.services.copy.list(batchId)).map((copy) => [copy.ideaId, copy]));
    let foodOnlyDraftId: string | undefined;
    let directPackDraftId: string | undefined;

    for (const ideaId of ["idea-2", "idea-4", "idea-5"]) {
      for (let draft = 1; draft <= 3; draft += 1) {
        const foodOnly = ideaId === "idea-4";
        const fromId = foodOnly && draft === 1 ? skeleton.value.image.id : undefined;
        const references = foodOnly ? ["food-1"] : ["pack-1"];
        const sent = await send(ideaId, draft, {
          ...(fromId ? { fromId } : {}),
          references,
          prompt: `${SCENE} Draft ${draft}.`,
        });
        if (!sent.ok) throw new Error(sent.error);
        const rendered = await callTool(studio, "render_status", { batchId, renderId: sent.value.id });
        if (!rendered.ok) throw new Error(rendered.error);
        const imageId = rendered.value.image.id as string;
        if (foodOnly && draft === 1) foodOnlyDraftId = imageId;
        if (ideaId === "idea-2" && draft === 1) directPackDraftId = imageId;
        if ((await callTool(studio, "batch_get", { batchId })).value.batch.state === "waiting_spend") {
          await callTool(studio, "spend_approve", { ...rules, batchId, ownerSaid: "yes" });
        }
        const looked = await callTool(studio, "checks_save", { ...rules, batchId, imageId, items: [] });

        if (foodOnly && draft === 1) {
          expect(looked.value.stillMissing).toContain(`pack_check for picture ${imageId}`);
          const workerCallsBefore = studio.pixels.events.length;
          const falCallsBefore = studio.fal.submits().length;
          const jobsBefore = (await studio.table.query<Item>(`BATCH#${batchId}`)).filter((row) => row.sk.startsWith("JOB#")).length;
          const spendBefore = await studio.spend.ledger.summary(batchId);
          const noPack = await callTool(studio, "pack_check", { batchId, imageId, noPack: true });
          if (!noPack.ok) throw new Error(noPack.error);
          expect(noPack).toMatchObject({ ok: true, value: { status: "done", line: "no pack shown", imageId } });
          expect(noPack.value.state).not.toBeUndefined();
          expect(noPack.value.stillMissing ?? []).not.toContain(`pack_check for picture ${imageId}`);
          expect(await studio.services.checks.measuredBy(batchId, imageId)).toEqual(["pack_check"]);
          expect(await callTool(studio, "pack_check", { batchId, imageId, noPack: true })).toEqual({
            ok: false,
            error: "This picture already has a pack measure. Measure the pack again, or redo the picture.",
          });
          expect((await studio.services.checks.get(batchId, imageId))!.items).toEqual([]);
          expect(studio.pixels.events).toHaveLength(workerCallsBefore);
          expect(studio.fal.submits()).toHaveLength(falCallsBefore);
          expect((await studio.table.query<Item>(`BATCH#${batchId}`)).filter((row) => row.sk.startsWith("JOB#"))).toHaveLength(jobsBefore);
          expect(await studio.spend.ledger.summary(batchId)).toEqual(spendBefore);
        } else {
          if (ideaId === "idea-2" && draft === 1) {
            expect(await callTool(studio, "pack_check", { batchId, imageId, noPack: true })).toEqual({
              ok: false,
              error: "This picture was built with a pack photo, so measure its pack.",
            });
            expect(await callTool(studio, "pack_check", { batchId, imageId })).toEqual({
              ok: false,
              error: "Give at to measure the pack, or set noPack: true.",
            });
          }
          const measured = await callTool(studio, "pack_check", {
            batchId,
            imageId,
            ...(foodOnly ? { photo: "pack-1" } : {}),
            at: [500, 800],
            bg: "FFD21E",
          });
          if (!measured.ok) throw new Error(measured.error);
          if (foodOnly && draft === 2) {
            expect(studio.pixels.events.at(-1)!.input).toMatchObject({ packKey: "products/p/pack.jpg" });
          }
          expect((await callTool(studio, "pixel_status", { batchId, jobId: measured.value.id })).value.status).toBe("done");
        }
        const copy = copies.get(ideaId);
        if (!copy) throw new Error(`The words of ${ideaId} were not approved.`);
        const typesetId = `typeset-${ideaId}-${draft}`;
        await studio.services.images.add({
          id: typesetId,
          batchId,
          kind: "typeset",
          key: `batches/${batchId}/typeset/${ideaId}-${draft}.png`,
          ideaId,
          fromId: imageId,
          rootId: imageId,
          wordsVersion: copy.version,
        });
        await callTool(studio, "checks_save", { ...rules, batchId, imageId: typesetId, items: [] });
      }
    }

    const ranked = await rankDrafts(studio, batchId);
    expect(ranked.ok).toBe(true);
    expect((await callTool(studio, "batch_get", { batchId })).value.batch.state).toBe("checked");

    if (!foodOnlyDraftId || !directPackDraftId) throw new Error("The required drafts were not made.");
    await callTool(studio, "pick_save", { batchId, ideaId: "idea-2", imageId: directPackDraftId, ownerSaid: "this one" });
    const directFinalSent = await callTool(studio, "render_submit", {
      ...rules,
      batchId,
      ideaId: "idea-2",
      kind: "final",
      fromId: directPackDraftId,
      prompt: SCENE,
      references: ["pack-1"],
    });
    if (!directFinalSent.ok) throw new Error(directFinalSent.error);
    const directFinalRendered = await callTool(studio, "render_status", { batchId, renderId: directFinalSent.value.id });
    if (!directFinalRendered.ok) throw new Error(directFinalRendered.error);
    const directFinalId = directFinalRendered.value.image.id as string;
    if ((await callTool(studio, "batch_get", { batchId })).value.batch.state === "waiting_spend") {
      await callTool(studio, "spend_approve", { ...rules, batchId, ownerSaid: "yes" });
    }
    expect(await callTool(studio, "pack_check", { batchId, imageId: directFinalId, noPack: true })).toEqual({
      ok: false,
      error: "This picture was built with a pack photo, so measure its pack.",
    });

    await callTool(studio, "pick_save", { batchId, ideaId: "idea-4", imageId: foodOnlyDraftId, ownerSaid: "this one" });
    studio.clock.now = new Date(studio.clock.now.getTime() + 1000);
    const packShowingFinalSent = await callTool(studio, "render_submit", {
      ...rules,
      batchId,
      ideaId: "idea-4",
      kind: "final",
      fromId: foodOnlyDraftId,
      prompt: SCENE,
      references: ["food-1", "pack-1"],
    });
    if (!packShowingFinalSent.ok) throw new Error(packShowingFinalSent.error);
    const packShowingFinalRendered = await callTool(studio, "render_status", { batchId, renderId: packShowingFinalSent.value.id });
    if (!packShowingFinalRendered.ok) throw new Error(packShowingFinalRendered.error);
    const packShowingFinalId = packShowingFinalRendered.value.image.id as string;
    if ((await callTool(studio, "batch_get", { batchId })).value.batch.state === "waiting_spend") {
      await callTool(studio, "spend_approve", { ...rules, batchId, ownerSaid: "yes" });
    }
    const batch = await studio.services.batches.get(batchId);
    const allImages = await studio.services.images.list(batchId);
    expect(await studio.services.board.packEvidence(batch, await studio.services.images.get(batchId, foodOnlyDraftId), allImages)).toEqual({ direct: false, rough: true });
    expect((await studio.services.board.packEvidence(batch, await studio.services.images.get(batchId, packShowingFinalId), allImages)).direct).toBe(true);
    expect(await callTool(studio, "pack_check", { batchId, imageId: packShowingFinalId, noPack: true })).toEqual({
      ok: false,
      error: "This picture was built with a pack photo, so measure its pack.",
    });
    const packMeasure = await callTool(studio, "pack_check", { batchId, imageId: packShowingFinalId, at: [500, 800], bg: "FFD21E" });
    if (!packMeasure.ok) throw new Error(packMeasure.error);
    expect(studio.pixels.events.at(-1)!.input).toMatchObject({ packKey: "products/p/pack.jpg" });
    expect((await callTool(studio, "pixel_status", { batchId, jobId: packMeasure.value.id })).value.status).toBe("done");
    expect(await studio.services.checks.measuredBy(batchId, packShowingFinalId)).toEqual(["pack_check"]);

    studio.clock.now = new Date(studio.clock.now.getTime() + 1000);
    const sent = await callTool(studio, "render_submit", {
      ...rules,
      batchId,
      ideaId: "idea-4",
      kind: "final",
      fromId: foodOnlyDraftId,
      prompt: SCENE,
      references: ["food-1"],
    });
    if (!sent.ok) throw new Error(sent.error);
    const renderedFinal = await callTool(studio, "render_status", { batchId, renderId: sent.value.id });
    if (!renderedFinal.ok) throw new Error(renderedFinal.error);
    const finalId = renderedFinal.value.image.id as string;
    if ((await callTool(studio, "batch_get", { batchId })).value.batch.state === "waiting_spend") {
      await callTool(studio, "spend_approve", { ...rules, batchId, ownerSaid: "yes" });
    }
    await callTool(studio, "checks_save", { ...rules, batchId, imageId: finalId, items: [] });
    const finalGateBefore = (await studio.services.board.finals(await studio.services.batches.get(batchId))).find((entry) => entry.ideaId === "idea-4");
    expect(finalGateBefore?.missing).toContain(`pack_check for picture ${finalId}`);
    const noPackFinal = await callTool(studio, "pack_check", { batchId, imageId: finalId, noPack: true });
    if (!noPackFinal.ok) throw new Error(noPackFinal.error);
    expect(noPackFinal.value).toMatchObject({ status: "done", line: "no pack shown", imageId: finalId });
    expect(await studio.services.checks.measuredBy(batchId, finalId)).toEqual(["pack_check"]);
    const pickFinal = await callTool(studio, "pick_check", { batchId, imageId: finalId });
    if (!pickFinal.ok) throw new Error(pickFinal.error);
    await callTool(studio, "pixel_status", { batchId, jobId: pickFinal.value.id });

    const finish = await callTool(studio, "photo_finish", { ...rules, batchId, imageId: finalId });
    if (!finish.ok) throw new Error(finish.error);
    const finished = await callTool(studio, "pixel_status", { batchId, jobId: finish.value.id });
    if (!finished.ok) throw new Error(finished.error);
    const copy = copies.get("idea-4");
    if (!copy) throw new Error("The words of idea-4 were not approved.");
    const typesetId = `typeset-final-${finalId}`;
    await studio.services.images.add({
      id: typesetId,
      batchId,
      kind: "typeset",
      key: `batches/${batchId}/typeset/final-${finalId}.png`,
      ideaId: "idea-4",
      fromId: finished.value.image.id,
      rootId: finalId,
      wordsVersion: copy.version,
    });
    await callTool(studio, "checks_save", { ...rules, batchId, imageId: typesetId, items: [] });
    const points = Object.fromEntries(FINAL_POINTS.map((point) => [point, { passed: true, note: "" }]));
    await callTool(studio, "final_points_save", { ...rules, batchId, imageId: typesetId, points });
    const finalGateAfter = (await studio.services.board.finals(await studio.services.batches.get(batchId))).find((entry) => entry.ideaId === "idea-4");
    expect(finalGateAfter).toMatchObject({ delivered: { id: typesetId }, missing: [] });
  });

  it("is measured turned upright when the pack lies at an angle", async () => {
    const sent = await send("idea-2", 1);
    const image = (await callTool(studio, "render_status", { batchId, renderId: sent.value.id })).value.image;
    await callTool(studio, "pack_check", { batchId, imageId: image.id, at: [500, 800], bg: "FFD21E", tilted: true });
    expect(studio.pixels.events.at(-1)!.input).toMatchObject({ tilted: true, sideways: false });
  });
});

describe("a draft that its checks reject", () => {
  /** Sends a draft and reads it until it is done. Returns its picture id. */
  async function made(ideaId: string, draft: number): Promise<string> {
    studio.clock.now = new Date(studio.clock.now.getTime() + 1000);
    const sent = await send(ideaId, draft, { prompt: `${SCENE} Draft ${draft}.` });
    if (!sent.ok) throw new Error(sent.error);
    const read = await callTool(studio, "render_status", { batchId, renderId: sent.value.id });
    if ((await callTool(studio, "batch_get", { batchId })).value.batch.state === "waiting_spend") await callTool(studio, "spend_approve", { ...rules, batchId, ownerSaid: "yes" });
    return read.value.image.id as string;
  }
  const look = (imageId: string, items: object[]) => callTool(studio, "checks_save", { ...rules, batchId, imageId, items });
  const shown = async () => (await studio.services.board.board(batchId)).ideas.find((entry) => entry.idea.id === "idea-2")!.drafts.map((draft) => draft.image.id);

  it("is made again once, and the redo stands in its place", async () => {
    const first = await made("idea-2", 1);
    // A draft that passes, or that no one has looked at, is not made again.
    expect(await send("idea-2", 1)).toMatchObject({ ok: false, error: expect.stringMatching(/made again once, and only when its checks reject it/) });
    await look(first, []);
    expect((await send("idea-2", 1)).ok).toBe(false);
    await look(first, [{ code: "D11", note: "The pouch is too wide." }]);
    const before = studio.fal.submits().length;
    const redo = await made("idea-2", 1);
    expect(studio.fal.submits()).toHaveLength(before + 1);
    expect((await studio.services.renders.get(batchId, redo)).redoOf).toBe(first);
    expect(await shown()).toEqual([redo]);
    // The other two drafts are still made: the rejected one does not take a place.
    await made("idea-2", 2);
    await made("idea-2", 3);
    expect(await shown()).toHaveLength(3);
    expect(await shown()).not.toContain(first);
  });

  it("is made again when only the picture with its words is rejected", async () => {
    const first = await made("idea-2", 1);
    await look(first, []);
    const words = (await studio.services.copy.list(batchId)).find((entry) => entry.ideaId === "idea-2")!;
    await studio.services.images.add({ id: "t1", batchId, kind: "typeset", key: `batches/${batchId}/typeset/t1.png`, ideaId: "idea-2", fromId: first, rootId: first, wordsVersion: words.version });
    await look("t1", [{ code: "F6", note: "The headline covers the pouch." }, { code: "F7", note: "The words do not stand clear." }]);
    const redo = await send("idea-2", 1);
    expect(redo.ok ? "" : redo.error).toBe("");
  });

  it("is made again round the skeleton it was built round", async () => {
    // Found live (IRVINS concept ads, 22-11-2026): the redo of a draft from its own skeleton was refused as R23.
    await studio.services.images.add({ id: "s1", batchId, kind: "skeleton", key: `batches/${batchId}/skeletons/s1.png` });
    const sent = await send("idea-2", 1, { fromId: "s1" });
    const first = (await callTool(studio, "render_status", { batchId, renderId: sent.value.id })).value.image.id as string;
    await look(first, [{ code: "D11", note: "The pouch is too tall." }]);
    // Another draft of the concept still needs its own skeleton.
    expect(await send("idea-2", 2, { fromId: "s1" })).toMatchObject({ ok: false, error: expect.stringMatching(/R23/) });
    const redo = await send("idea-2", 1, { fromId: "s1" });
    expect(redo.ok ? "" : redo.error).toBe("");
    expect(redo.value).toMatchObject({ fromId: "s1" });
  });

  it("is not asked for its type again when the bare picture is the fault", async () => {
    // Found live (IRVINS concept ads, 22-11-2026): a pouch drawn too tall kept the board asking for type_set again.
    const first = await made("idea-2", 1);
    const words = (await studio.services.copy.list(batchId)).find((entry) => entry.ideaId === "idea-2")!;
    await studio.services.images.add({ id: "t1", batchId, kind: "typeset", key: `batches/${batchId}/typeset/t1.png`, ideaId: "idea-2", fromId: first, rootId: first, wordsVersion: words.version });
    const missing = async () => (await studio.services.board.progress({ ...(await studio.services.batches.get(batchId)), state: "drafting" })).missing.join(" | ");
    await look(first, []);
    await look("t1", [{ code: "D11", note: "The pouch is too tall." }]);
    expect(await missing()).toContain(`type_set again for picture ${first}: with its words it has D11`);
    await look(first, [{ code: "D11", note: "The pouch is too tall." }]);
    expect(await missing()).not.toMatch(/type_set again/);
  });

  it("is not made a third time", async () => {
    const first = await made("idea-2", 1);
    await look(first, [{ code: "F1", note: "The pouch is as big as the hand." }, { code: "F6", note: "Seven things in the frame." }]);
    const redo = await made("idea-2", 1);
    await look(redo, [{ code: "D2", note: "The crisps look like wax." }]);
    const before = studio.fal.submits().length;
    expect(await send("idea-2", 1)).toMatchObject({ ok: false, error: expect.stringMatching(/It has had its one redo.*save a new direction with a lower risk/) });
    expect(studio.fal.submits()).toHaveLength(before);
  });

  it("starts again from a lower-risk direction of its concept", async () => {
    const direct = (concepts: object[]) => callTool(studio, "direction_save", { ...rules, batchId, concepts });
    const kept = ["idea-4", "idea-5"].map((ideaId) => directionOf(ideaId));
    const state = async () => (await callTool(studio, "batch_get", { batchId })).value.batch.state;
    expect((await direct([directionOf("idea-2", { risk: "medium" }), ...kept])).ok).toBe(true);
    const first = await made("idea-2", 1);
    await look(first, [{ code: "D2", note: "The crisps look like wax." }]);
    const redo = await made("idea-2", 1);
    await look(redo, [{ code: "D2", note: "The crisps look like wax." }]);
    const other = await made("idea-4", 1);
    expect(await state()).toBe("drafting");
    // The same risk again is not a lower-risk direction, and no other concept changes with it.
    expect(await direct([directionOf("idea-2", { risk: "medium", look: "A plain white table." }), ...kept])).toMatchObject({ ok: false, error: expect.stringMatching(/changes only to a lower risk: idea-2 stays at medium or goes up/) });
    expect(await direct([directionOf("idea-2", { risk: "low" }), directionOf("idea-4", { look: "A plain white table." }), directionOf("idea-5")])).toMatchObject({ ok: false, error: expect.stringMatching(/changes only after a draft of it was made again and its checks reject the redo too: not idea-4/) });
    const lowered = await direct([directionOf("idea-2", { risk: "low", look: "A plain white table." }), ...kept]);
    expect(lowered.ok ? "" : lowered.error).toBe("");
    expect(await state()).toBe("drafting");
    const { version } = lowered.value.direction;
    expect(lowered.value.direction.concepts.map((concept: { since: number }) => concept.since)).toEqual([version, 1, 1]);
    // The concept starts again with three drafts; the other concept keeps the draft it has.
    const again = await made("idea-2", 1);
    expect(await studio.services.renders.get(batchId, again)).toMatchObject({ directionVersion: version });
    expect(await studio.services.renders.get(batchId, again)).not.toHaveProperty("redoOf");
    expect((await send("idea-4", 1)).ok).toBe(false);
    expect(await shown()).toEqual([again]);
    // The new direction has its own one redo, and a concept at low takes a plainer look at low.
    await look(again, [{ code: "D2", note: "The crisps look like wax." }]);
    expect((await direct([directionOf("idea-2", { risk: "low" }), ...kept])).ok).toBe(false);
    await look(await made("idea-2", 1), [{ code: "D2", note: "The crisps look like wax." }]);
    expect((await direct([directionOf("idea-2", { risk: "medium" }), ...kept])).ok).toBe(false);
    // The other concepts go back as direction_get gave them, with the fields the studio set.
    const read = (await callTool(studio, "direction_get", { batchId })).value.direction.concepts as { ideaId: string; since: number }[];
    const asRead = await direct([directionOf("idea-2", { risk: "low", look: "Only the pouch, from above." }), ...read.filter((concept) => concept.ideaId !== "idea-2").map((concept) => ({ ...concept, since: 99 }))]);
    expect(asRead.ok ? "" : asRead.error).toBe("");
    expect(asRead.value.direction.concepts.map((concept: { since: number }) => concept.since)).toEqual([asRead.value.direction.version, 1, 1]);
    expect((await studio.services.board.board(batchId)).ideas.find((entry) => entry.idea.id === "idea-4")!.drafts.map((draft) => draft.image.id)).toEqual([other]);
  });
});
