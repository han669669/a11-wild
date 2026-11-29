import { type ApprovedCopy, type Batch, type BatchImage, type BatchState, type Board, type BoardDraft, type CheckItem, type Direction, FINAL_POINTS, type FinalPoints, type ImageChecks, type ImageKind, type Pick as OwnerPick, type Role } from "@a11-wild/shared";
import { hasWords } from "../batch/state.js";
import type { BatchStore } from "../batch/store.js";
import type { BrandStore } from "../brand/store.js";
import { failedPoints, type PointStore } from "../checks/points.js";
import { type CheckStore, defectOf, judgedIn, PACK_CHECK, PICK_CHECK, notesIn, rejected } from "../checks/store.js";
import type { CopyStore } from "../copy/store.js";
import type { CriticStore } from "../critic/store.js";
import type { DirectionStore } from "../direction/store.js";
import type { ImageStore } from "../images/store.js";
import { Refusal } from "../mcp/registry.js";
import { planShowsPack } from "../pixels/plan.js";
import type { JobStore } from "../pixels/store.js";
import type { PickStore } from "../picks/store.js";
import type { Pictures } from "../pictures/store.js";
import { draftsPerIdea, photoNamed, roughPackReferences, type FinalRule } from "../render/service.js";
import type { RenderStore } from "../render/store.js";
import type { TasteLog } from "../taste/log.js";
import type { TruthStore } from "../truth/store.js";

export { PACK_CHECK, PICK_CHECK };

const TEST_PICK = "This is a test batch: the pick is saved for the batch only. It is not in the taste log and not in the calibration.";
/** The states in which the owner picks. A checked batch moves to `waiting_pick` with his first pick. */
// A finished batch still takes a newer choice: the owner may pick a draft of an idea he passed on.
/** In an outreach batch the agent chooses nothing: the owner sees every draft and picks the one to send. */
export const OWNER_PICKS = "The ad of an outreach batch is picked on the brand's page under Outreach in the dashboard, where the owner sees every draft. An agent shows the drafts there with outreach_show and stops.";
const PICKING: BatchState[] = ["checked", "waiting_pick", "finals", "finished"];

interface Deps {
  batches: BatchStore;
  brands: BrandStore;
  truth: TruthStore;
  images: ImageStore;
  renders: RenderStore;
  jobs: JobStore;
  checks: CheckStore;
  picks: PickStore;
  critic: CriticStore;
  tasteLog: TasteLog;
  pictures: Pictures;
  copy: CopyStore;
  points: PointStore;
  directions: DirectionStore;
}

/** The kinds of picture that repair a draft or a final and then stand for it. */
export const REPAIR_KINDS: readonly ImageKind[] = ["reprint", "swap", "grade", "relight", "box_print"];
/** The picture that counts for a draft or a final: its newest repair, or the picture itself. */
export const countedOf = (image: BatchImage, all: BatchImage[]): BatchImage =>
  all.filter((other) => REPAIR_KINDS.includes(other.kind) && other.rootId === image.id).at(-1) ?? image;
/**
 * The picture with the approved words on it: the newest one set on this very picture with the words as they are now.
 * Words that changed since, or a repair made since, need the words set again. A picture set before the studio kept the version is told by its time.
 */
export const typesetOf = (on: BatchImage, all: BatchImage[], words: ApprovedCopy | undefined): BatchImage | undefined =>
  words
    ? all.filter((other) => other.kind === "typeset" && other.fromId === on.id && (other.wordsVersion === undefined ? other.createdAt >= words.at : other.wordsVersion === words.version)).at(-1)
    : undefined;
/** The v1 picture with the brand's real logo set on it (no words): the newest logo_set made from this very picture. */
export const logoOf = (on: BatchImage, all: BatchImage[]): BatchImage | undefined =>
  all.filter((other) => other.kind === "typeset" && other.fromId === on.id && other.wordsVersion === undefined).at(-1);
export const pickedStamp = (pick: OwnerPick, all: BatchImage[]): BatchImage | undefined => {
  if (pick.shownId !== undefined) {
    return all.find((image) => image.id === pick.shownId && image.kind === "typeset" && image.wordsVersion === undefined);
  }
  if (!pick.imageId) return undefined;
  const draft = all.find((image) => image.id === pick.imageId);
  const counted = draft ? countedOf(draft, all) : undefined;
  const onCounted = counted ? all.filter((image) => image.kind === "typeset" && image.wordsVersion === undefined && image.fromId === counted.id) : [];
  const pool = onCounted.length > 0 ? onCounted : all.filter((image) => image.kind === "typeset" && image.wordsVersion === undefined && image.rootId === pick.imageId);
  return pool.sort((one, other) => other.createdAt.localeCompare(one.createdAt))[0];
};
/** The picture the owner and the critic look at: the draft or its newest repair, and in an ad with words that picture with its words. */
export const seenOf = (draft: Pick<BoardDraft, "shown" | "words">): BatchImage => draft.words?.image ?? draft.shown;
/** The real-camera finish that was made from this very picture, the newest one. */
export const finishOf = (counted: BatchImage, all: BatchImage[]): BatchImage | undefined => all.filter((other) => other.kind === "finish" && other.fromId === counted.id).at(-1);

/** Where one idea stands on its way to a final. */
export interface IdeaFinal {
  ideaId: string;
  pick: OwnerPick | undefined;
  /** What the idea still needs. Empty when it has a clean, finished final, or the owner's pass. */
  missing: string[];
  /** The picture that is delivered, once the final lacks nothing: the finished final, and in an ad with words that picture with its words. */
  delivered?: BatchImage;
  /** What the checks found in the final of an outreach batch. They reject nothing there: the owner reads each item beside the ad. */
  warns?: CheckItem[];
}

/** The drafts of a batch as the owner sees them, the checks that every picture needs, and the owner's picks. */
export class BoardService implements FinalRule {
  constructor(private readonly deps: Deps) {}

  /** The finished pictures of one kind, by idea, in the order they were sent. */
  private async sent(batchId: string, kind: "draft" | "final"): Promise<Map<string, BatchImage[]>> {
    const { renders, images } = this.deps;
    const byId = new Map((await images.list(batchId, kind)).map((image) => [image.id, image]));
    const byIdea = new Map<string, BatchImage[]>();
    const all = await renders.list(batchId);
    // A draft that was made again and finished: the redo stands in its place.
    const redone = new Set(all.filter((render) => render.status === "done").map((render) => render.redoOf));
    // A concept whose direction was lowered shows the drafts of its direction as it is now.
    const since = new Map(kind === "draft" ? (await this.deps.directions.get(batchId))?.concepts.map((concept) => [concept.ideaId, concept.since ?? 0]) : []);
    for (const render of all) {
      if (render.directionVersion !== undefined && render.directionVersion < (since.get(render.ideaId) ?? 0)) continue;
      const image = render.kind === kind && render.status === "done" && render.imageId && !redone.has(render.id) ? byId.get(render.imageId) : undefined;
      if (image) byIdea.set(render.ideaId, [...(byIdea.get(render.ideaId) ?? []), image]);
    }
    return byIdea;
  }

  /** For each draft of a concept ad: its number and the question it asks, from the version of the direction it was made for. */
  private async questions(batchId: string): Promise<Map<string, { number: number; question: string }>> {
    const { renders, directions } = this.deps;
    const asked = new Map<string, { number: number; question: string }>();
    const versions = new Map<number, Direction | undefined>();
    for (const render of await renders.list(batchId)) {
      if (render.kind !== "draft" || !render.imageId || render.draft === undefined || render.directionVersion === undefined) continue;
      if (!versions.has(render.directionVersion)) versions.set(render.directionVersion, await directions.version(batchId, render.directionVersion));
      const plan = versions.get(render.directionVersion)?.concepts.find((concept) => concept.ideaId === render.ideaId)?.drafts.find((draft) => draft.number === render.draft);
      if (plan) asked.set(render.imageId, { number: plan.number, question: plan.question });
    }
    return asked;
  }

  async board(batchId: string): Promise<Board> {
    const { batches, brands, truth, checks, picks, critic, pictures } = this.deps;
    const batch = await batches.get(batchId);
    const [brand, product, ideas, drafts, finals, found, picked, ranks] = await Promise.all([
      brands.brand(batch.brandId),
      brands.product(batch.productId),
      batches.ideas(batchId),
      this.sent(batchId, "draft"),
      this.sent(batchId, "final"),
      checks.all(batchId),
      picks.all(batchId),
      critic.ranks(batchId),
    ]);
    const all = await this.deps.images.list(batchId);
    const approved = hasWords(batch.kind) ? await this.deps.copy.list(batchId) : [];
    const asked = batch.kind === "v3" ? await this.questions(batchId) : new Map<string, { number: number; question: string }>();
    const shown = (list: BatchImage[] = []): Promise<BoardDraft[]> =>
      Promise.all(
        // A concept's drafts stand in the order of the direction, each with its question.
        [...list].sort((a, b) => (asked.get(a.id)?.number ?? 0) - (asked.get(b.id)?.number ?? 0)).map(async (image, index) => {
          const counted = countedOf(image, all);
          const finish = finishOf(counted, all);
          // The words (or v1 logo) go on a draft as it counts now, and on a final after its real-camera finish.
          const on = image.kind === "final" ? (finish ?? counted) : counted;
          const words = hasWords(batch.kind) ? typesetOf(on, all, approved.find((copy) => copy.ideaId === image.ideaId)) : logoOf(on, all);
          return {
            number: asked.get(image.id)?.number ?? index + 1,
            ...(asked.has(image.id) ? { question: asked.get(image.id)!.question } : {}),
            image,
            shown: counted,
            viewUrl: await pictures.viewUrl(counted.key),
            checks: found.get(counted.id) ?? null,
            ...(finish ? { finish: { image: finish, viewUrl: await pictures.viewUrl(finish.key) } } : {}),
            ...(words ? { words: { image: words, viewUrl: await pictures.viewUrl(words.key), checks: found.get(words.id) ?? null } } : {}),
          };
        }),
      );
    return {
      batch,
      picking: PICKING.includes(batch.state) ? "open" : batch.state === "finished" || batch.state === "done" ? "closed" : "not_yet",
      brand: { id: brand.id, name: brand.name },
      product: { id: product.id, name: product.name },
      truthSheet: (await truth.get(batch.productId, batch.truthVersion)) ?? null,
      ideas: await Promise.all(
        ideas.map(async (idea) => {
          const pick = picked.find((entry) => entry.ideaId === idea.id) ?? null;
          // The critic's rank is shown only after the owner's own choice, so that it cannot lead him.
          const copy = approved.find((entry) => entry.ideaId === idea.id);
          return { idea, ...(copy ? { copy } : {}), drafts: await shown(drafts.get(idea.id)), pick, rank: pick ? (ranks.get(idea.id) ?? null) : null, finals: await shown(finals.get(idea.id)) };
        }),
      ),
    };
  }

  /** Separates pack references on the picture from those on its concept rough. */
  async packEvidence(batch: Batch, image: BatchImage, allImages: readonly BatchImage[]): Promise<{ direct: boolean; rough: boolean }> {
    if (batch.kind !== "v3" && batch.kind !== "v1") return { direct: true, rough: false };
    const { brands, images, jobs, renders } = this.deps;
    const product = await brands.product(batch.productId);
    const packPhotos = product.photos.filter((photo) => photo.kind === "pack");
    const packKeys = new Set(packPhotos.map((photo) => photo.key));
    const all = await renders.list(batch.id);
    let at: BatchImage | undefined = image.rootId ? await images.get(batch.id, image.rootId) : image;
    let rough = false;
    // A final is made from its draft, and a repair from its picture: a render reference or its skeleton plan can show the pack.
    for (let step = 0; at && step < 6; step += 1) {
      const render = all.find((other) => other.id === at!.id);
      if (!render) return { direct: true, rough };
      if ([...(render.packPhotos ?? []), ...(render.pack ? [render.pack] : [])].some((name) => photoNamed(product, name)?.kind === "pack")) return { direct: true, rough };
      const roughImagesForDraft = batch.kind === "v3" && render.kind === "draft" && !render.roughId
        ? allImages
        : [];
      if (roughPackReferences(render, all, roughImagesForDraft, batch.kind, product).length > 0) rough = true;
      if (!render.fromId) return { direct: false, rough };
      at = await images.get(batch.id, render.fromId);
      if (at.kind === "skeleton") return { direct: planShowsPack((await jobs.get(batch.id, at.id)).input.plan, packKeys), rough };
    }
    return { direct: true, rough };
  }

  /** Whether a picture shows a pack, based on its render references, skeleton plan or concept rough. */
  private async showsPack(batch: Batch, image: BatchImage, allImages: readonly BatchImage[]): Promise<boolean> {
    const evidence = await this.packEvidence(batch, image, allImages);
    return evidence.direct || evidence.rough;
  }

  /** What one picture still needs before it counts as checked: the agent's look, pack_check when it shows the pack, and pick_check on a final. */
  private async needs(batch: Batch, image: BatchImage, hasPack: boolean, found: Map<string, ImageChecks>, allImages: readonly BatchImage[], isFinal = false): Promise<string[]> {
    const missing: string[] = [];
    if (!found.get(image.id)?.looked) missing.push(`checks_save for picture ${image.id}`);
    const needsPack = hasPack && (await this.showsPack(batch, image, allImages));
    const needsPick = isFinal && batch.state !== "done";
    if (needsPack || needsPick) {
      const measured = await this.deps.checks.measuredBy(batch.id, image.id);
      if (needsPack && !measured.includes(PACK_CHECK)) missing.push(`${PACK_CHECK} for picture ${image.id}`);
      if (needsPick && !measured.includes(PICK_CHECK)) missing.push(`${PICK_CHECK} for picture ${image.id}`);
    }
    return missing;
  }

  /**
   * What a picture with its words still needs: the agent's look at the words on it, with no D item and fewer than two F items. Setting the type again is free.
   * In an outreach batch the look is still needed, and what it found is a note for the owner like every other item there: it rejects nothing.
   */
  private wordNeeds(batch: Batch, on: BatchImage, set: BatchImage | undefined, found: Map<string, ImageChecks>, what: string, out = false): string[] {
    if (!set) return [`type_set for picture ${on.id}: the approved words and the real logo on the ${what}`];
    const seen = found.get(set.id);
    if (!seen?.looked) return [`checks_save for picture ${set.id}: the ${what} of ${on.id} with its words`];
    // A picture its own checks reject is out already: no setting of the type mends it, so none is asked for.
    if (out) return [];
    const judged = judgedIn(batch, seen);
    const defect = defectOf(judged);
    if (defect) return [`type_set again for picture ${on.id}: with its words it has ${defect.code} (${defect.note})`];
    if (rejected(judged)) return [`type_set again for picture ${on.id}: with its words it has two F items or more`];
    return [];
  }

  /** What a v1 picture with its real logo still needs: the logo set, the agent's look at it, and no D item or two F items (advisory in outreach). */
  private logoNeeds(batch: Batch, on: BatchImage, set: BatchImage | undefined, found: Map<string, ImageChecks>, what: string, out = false): string[] {
    if (!set) return [`logo_set for picture ${on.id}: the brand's real logo on the ${what}`];
    const seen = found.get(set.id);
    if (!seen?.looked) return [`checks_save for picture ${set.id}: the ${what} of ${on.id} with its logo`];
    if (out) return [];
    const judged = judgedIn(batch, seen);
    const defect = defectOf(judged);
    const retry = on.kind === "final" ? `a new final from the picked draft (logo placement on a final stays locked to the picked draft)` : `logo_set again for picture ${on.id}`;
    if (defect) return [`${retry}: with its logo it has ${defect.code} (${defect.note})`];
    if (rejected(judged)) return [`${retry}: with its logo it has two F items or more`];
    return [];
  }

  /** Where each idea stands on its way to a final: the owner's choice, and what its newest final still needs. */
  async finals(batch: Batch): Promise<IdeaFinal[]> {
    const { batches, checks, picks } = this.deps;
    const [product, found, all, finals, made] = await Promise.all([
      this.deps.brands.product(batch.productId),
      checks.all(batch.id),
      this.deps.images.list(batch.id),
      this.sent(batch.id, "final"),
      picks.all(batch.id),
    ]);
    const hasPack = product.photos.some((photo) => photo.kind === "pack");
    const approved = hasWords(batch.kind) ? await this.deps.copy.list(batch.id) : [];
    const entries: IdeaFinal[] = [];
    for (const idea of await batches.ideas(batch.id)) {
      const pick = made.find((entry) => entry.ideaId === idea.id);
      const missing: string[] = [];
      const entry: IdeaFinal = { ideaId: idea.id, pick, missing };
      entries.push(entry);
      if (!pick) missing.push(`the owner's pick, or his pass, for ${idea.id}`);
      if (!pick?.imageId) continue;
      const stampOnPick = pickedStamp(pick, all);
      // The newest final of the picked draft is the one that counts: an earlier one was made again because it failed, and a final of a draft he no longer picks does not count.
      const newest = finals.get(idea.id)?.filter((final) => final.fromId === pick.imageId).at(-1);
      if (!newest) {
        missing.push(`a finished final of ${idea.id}, from the picked draft ${pick.imageId}`);
        continue;
      }
      // A repair of a final stands for it, and is checked again as a new picture.
      const final = countedOf(newest, all);
      missing.push(...(await this.needs(batch, final, hasPack, found, all, true)));
      const judged = judgedIn(batch, found.get(final.id));
      const warns = notesIn(batch, found.get(final.id));
      if (warns.length > 0) entry.warns = warns;
      const defect = defectOf(judged);
      if (defect) missing.push(`a final of ${idea.id} with no D item (the newest has ${defect.code})`);
      else if (rejected(judged)) missing.push(`a final of ${idea.id} with fewer than two F items`);
      else if (!finishOf(final, all)) missing.push(`photo_finish for picture ${final.id}`);
      else {
        const finish = finishOf(final, all) as BatchImage;
        const set = hasWords(batch.kind) ? typesetOf(finish, all, approved.find((copy) => copy.ideaId === idea.id)) : logoOf(finish, all);
        if (hasWords(batch.kind)) missing.push(...this.wordNeeds(batch, final, set, found, "finished final"));
        else if (stampOnPick || set) missing.push(...this.logoNeeds(batch, final, set, found, "finished final"));
        // The owner sends the picture with its words, so what the agent saw on that one is his to read too.
        const worded = set ? notesIn(batch, found.get(set.id)) : [];
        if (worded.length > 0) entry.warns = [...warns, ...worded];
        // A concept ad is delivered only after the eight-point look at the picture the owner would send.
        if (missing.length === 0 && batch.kind === "v3" && set) {
          const seen = await this.deps.points.get(batch.id, set.id);
          const failed = seen ? failedPoints(seen) : [];
          if (!seen) missing.push(`final_points_save for picture ${set.id}: the eight points of the final of ${idea.id}, at full size and at phone size`);
          else if (failed.length > 0) missing.push(`a final of ${idea.id} that passes every point (the newest fails ${failed.join(", ")})`);
        }
        if (missing.length === 0) entry.delivered = set ?? finish;
      }
    }
    return entries;
  }

  /** Moves the batch on when every draft, or every final, is checked. Returns what is still missing. */
  async progress(batch: Batch): Promise<{ batch: Batch; missing: string[] }> {
    const { batches, brands, checks, critic } = this.deps;
    const missing: string[] = [];
    if (batch.state === "drafting") {
      const [brand, product] = await Promise.all([brands.brand(batch.brandId), brands.product(batch.productId)]);
      const hasPack = product.photos.some((photo) => photo.kind === "pack");
      const hasLogo = Boolean(brand.logo);
      const [found, all, drafts, ranks, renders] = await Promise.all([
        checks.all(batch.id),
        this.deps.images.list(batch.id),
        this.sent(batch.id, "draft"),
        critic.ranks(batch.id),
        this.deps.renders.list(batch.id),
      ]);
      if (batch.kind !== "v3" && renders.some((render) => render.kind === "draft" && render.redoOf && render.status !== "done" && render.status !== "failed")) {
        missing.push("a queued draft redo to finish");
      }
      const approved = hasWords(batch.kind) ? await this.deps.copy.list(batch.id) : [];
      const ideas = await batches.ideas(batch.id);
      // An outreach batch too owes the drafts of every idea the critic kept: the owner picks among all of them.
      for (const idea of ideas) {
        const mine = drafts.get(idea.id) ?? [];
        const words = approved.find((copy) => copy.ideaId === idea.id);
        const perIdea = draftsPerIdea(batch.kind);
        if (mine.length < perIdea) missing.push(`${perIdea - mine.length} more finished draft(s) of ${idea.id}`);
        for (const image of mine) {
          const counted = countedOf(image, all);
          missing.push(...(await this.needs(batch, counted, hasPack, found, all)));
          // The owner judges an ad, not a bare photo: each draft carries the approved words and/or real logo before he sees it.
          const out = rejected(judgedIn(batch, found.get(counted.id)));
          const logo = !hasWords(batch.kind) ? logoOf(counted, all) : undefined;
          if (hasWords(batch.kind)) missing.push(...this.wordNeeds(batch, counted, typesetOf(counted, all, words), found, "draft", out));
          else if (hasLogo || logo) missing.push(...this.logoNeeds(batch, counted, logo, found, "draft", out));
        }
        // A rank counts while it is of the pictures the owner sees now: a repair made after it, or words set after it, needs a new rank.
        const judged = new Map(ranks.get(idea.id)?.order.map((place) => [place.imageId, place.shownId]));
        const seen = (image: BatchImage) => {
          const counted = countedOf(image, all);
          return (hasWords(batch.kind) ? typesetOf(counted, all, words) : logoOf(counted, all)) ?? counted;
        };
        // The owner sees every draft of an outreach batch and picks one himself, so no critic ranks them.
        if (batch.purpose !== "outreach" && !mine.every((image) => judged.get(image.id) === seen(image).id)) {
          missing.push(`the blind critic's rank of the drafts of ${idea.id} as they are now (a fresh helper: critic_open with step "drafts", then critic_rank)`);
        }
      }
      if (missing.length === 0) batch = await batches.move(batch, "checked", "checks_save");
    } else if (batch.state === "finals" || batch.state === "finished" || batch.state === "done") {
      missing.push(...(await this.finals(batch)).flatMap((entry) => entry.missing));
      if (missing.length === 0 && batch.state === "finals") batch = await batches.move(batch, "finished", "checks_save");
      // A finished or done batch whose final got a D item, or a repair that is not checked yet, is not finished any more.
      else if (missing.length > 0 && batch.state !== "finals") batch = await batches.move(batch, "finals", "checks_save");
    }
    return { batch, missing };
  }

  /** Saves the agent's look at a draft or a final. */
  async saveChecks(batchId: string, imageId: string, items: Omit<CheckItem, "tool">[]) {
    const { batches, images, checks } = this.deps;
    const batch = await batches.get(batchId);
    const image = await images.get(batchId, imageId);
    if (!["draft", "final", "typeset", ...REPAIR_KINDS].includes(image.kind)) {
      throw new Refusal(`Picture ${imageId} is a ${image.kind}. Checks are saved for a draft, a final, a repair of one, or one with its words set.`);
    }
    const saved = await checks.save(batchId, imageId, items);
    const { batch: after, missing } = await this.progress(batch);
    const defect = defectOf(judgedIn(batch, saved));
    const warned = notesIn(batch, saved).length > 0;
    return {
      checks: saved,
      state: after.state,
      ...(defect
        ? { note: `This picture has ${defect.code}, so it cannot become a final. It stays on the board, named with its item.` }
        : warned
          ? { note: "In an outreach batch a check rejects nothing: the owner reads what you saved beside the picture and decides himself." }
          : {}),
      ...(missing.length > 0 ? { stillMissing: missing } : {}),
    };
  }

  /** Shows the board. A batch whose drafts are all checked now waits for the owner's pick. */
  async show(batchId: string): Promise<Board> {
    const { batches } = this.deps;
    const batch = await batches.get(batchId);
    if (["intake", "truth", "ideas", "judged", "worded", "priced", "waiting_spend", "spec_only"].includes(batch.state)) {
      throw new Refusal(`The board is not ready: the batch is at "${batch.state}", and its drafts are not all made.`);
    }
    if (batch.state === "drafting") {
      const { batch: after, missing } = await this.progress(batch);
      if (after.state === "drafting") throw new Refusal(`The board is not ready: the drafts are not all checked. Still missing: ${missing.join("; ")}.`);
    }
    const now = await batches.get(batchId);
    if (now.state === "checked") await batches.move(now, "waiting_pick", "board_show");
    return this.board(batchId);
  }

  /** Saves the owner's choice for one idea, in his words, and adds it to the taste log. */
  async pick(batchId: string, input: { ideaId: string; imageId: string | null; ownerSaid: string }, user: { email: string; role: Role }) {
    const { batches, picks, tasteLog } = this.deps;
    if (user.role !== "owner") throw new Refusal("Only the owner picks a draft.");
    const ownerSaid = input.ownerSaid.trim();
    if (!ownerSaid) throw new Refusal("A pick or a pass is saved with the owner's own words. Ask him why, and send what he said.");
    let batch = await batches.get(batchId);
    // The ad of an outreach batch is chosen on the prospect's page, where the owner sees every draft of every idea at once.
    if (batch.purpose === "outreach") throw new Refusal(OWNER_PICKS);
    if (batch.state === "checked") batch = await batches.move(batch, "waiting_pick", "pick_save");
    if (!PICKING.includes(batch.state)) {
      throw new Refusal(`The owner picks when the board is ready. This batch is at "${batch.state}".`);
    }
    const board = await this.board(batchId);
    const entry = board.ideas.find(({ idea }) => idea.id === input.ideaId);
    if (!entry) throw new Refusal(`This batch has no idea ${input.ideaId}.`);
    const draft = input.imageId ? entry.drafts.find(({ image }) => image.id === input.imageId) : undefined;
    if (input.imageId && !draft) throw new Refusal(`Picture ${input.imageId} is not a draft of ${input.ideaId}.`);
    // In an ad with words the owner chooses between ads, not bare photos: after his words change, the pictures carry them again first.
    const bare = hasWords(batch.kind) ? entry.drafts.filter((shown) => !shown.words) : [];
    if (bare.length > 0) {
      throw new Refusal(
        `The words of ${input.ideaId} are not on ${bare.length === entry.drafts.length ? "its drafts" : `draft ${bare.map((shown) => shown.number).join(", ")}`} as they are now, so the owner has not seen the ad he would choose. Set them with type_set, look at each picture (checks_save), have a fresh critic rank them again, and show him the board.`,
      );
    }

    const pick = await picks.save(batchId, { ideaId: input.ideaId, imageId: input.imageId, ...(draft ? { shownId: seenOf(draft).id } : {}), ownerSaid, by: user.email });
    // A newer choice in a finished batch names a draft with no final yet: the batch goes back to its finals.
    if (batch.state === "finished") await this.progress(batch);
    // A pick in a test batch or an outreach batch is not the owner's taste.
    if (batch.test) return { pick, note: TEST_PICK };
    await tasteLog.add({
      kind: draft ? "pick" : "pass",
      ownerSaid,
      about: `${board.brand.name}, ${board.product.name}. ${entry.idea.title}: ${draft ? `draft ${draft.number} of ${entry.drafts.length}` : `passed on all ${entry.drafts.length} drafts`}.`,
      batchId,
      ideaId: input.ideaId,
      ...(draft ? { draftId: draft.image.id } : {}),
      savedBy: user.email,
    });
    const defect = defectOf(draft?.checks ?? undefined) ?? defectOf(draft?.words?.checks ?? undefined);
    return { pick, ...(defect ? { note: `The picked draft has ${defect.code} (${defect.note}), so no final can be made from it. Tell the owner.` } : {}) };
  }

  /**
   * The owner's pick of the one ad of an outreach batch, made on the prospect's page: one draft of one idea, and a pass on each other idea.
   * It can change after the batch is done: the batch then goes back to its finals. It teaches the studio nothing.
   */
  async ownerPick(batchId: string, input: { ideaId: string; imageId: string }, by: string): Promise<void> {
    const { batches, picks } = this.deps;
    let batch = await batches.get(batchId);
    if (batch.purpose !== "outreach") throw new Refusal("Only the ad of an outreach batch is picked on a prospect's page.");
    if (batch.state === "checked") batch = await batches.move(batch, "waiting_pick", "pick_save");
    if (!PICKING.includes(batch.state) && batch.state !== "done") throw new Refusal(`The drafts are not ready. This batch is at "${batch.state}".`);
    const board = await this.board(batchId);
    const entry = board.ideas.find(({ idea }) => idea.id === input.ideaId);
    const draft = entry?.drafts.find(({ image }) => image.id === input.imageId);
    if (!entry || !draft) throw new Refusal(`Picture ${input.imageId} is not a draft of ${input.ideaId}.`);
    for (const { idea, pick } of board.ideas) {
      const mine = idea.id === input.ideaId;
      if (mine ? pick?.imageId === input.imageId : pick && pick.imageId === null) continue;
      await picks.save(batchId, {
        ideaId: idea.id,
        imageId: mine ? input.imageId : null,
        ...(mine ? { shownId: seenOf(draft).id } : {}),
        ownerSaid: mine ? "Picked on the prospect's page." : "The owner picked another idea on the prospect's page.",
        by,
      });
    }
    // A newer choice in a finished or done batch names a draft with no final yet: the batch goes back to its finals.
    if (batch.state === "finished" || batch.state === "done") await this.progress(batch);
  }

  /** Saves the eight-point look at the final of a concept ad as the owner would send it. A failed point keeps it out of a pack. */
  async savePoints(batchId: string, input: Pick<FinalPoints, "imageId" | "points">, by: string) {
    const { batches, images, points } = this.deps;
    const batch = await batches.get(batchId);
    if (batch.kind !== "v3") throw new Refusal("Only a final of a concept ad (v3) has the eight points.");
    const image = await images.get(batchId, input.imageId);
    const root = image.rootId ? await images.get(batchId, image.rootId) : undefined;
    if (image.kind !== "typeset" || root?.kind !== "final" || !root.ideaId) {
      throw new Refusal(`Picture ${input.imageId} is not a finished final with its words. The eight points are for the picture the owner would send: the final after photo_finish and type_set.`);
    }
    const failed = FINAL_POINTS.filter((point) => !input.points[point].passed);
    const bare = failed.filter((point) => !input.points[point].note.trim());
    if (bare.length > 0) throw new Refusal(`Say what is wrong for each failed point: ${bare.join(", ")}.`);
    const saved = await points.save(batchId, { ...input, ideaId: root.ideaId, by });
    const { batch: after, missing } = await this.progress(batch);
    return {
      points: saved,
      state: after.state,
      ...(failed.length > 0 ? { note: `This final fails ${failed.join(", ")}, so it is not delivered. Make the final again, or tell the owner.` } : {}),
      ...(missing.length > 0 ? { stillMissing: missing } : {}),
    };
  }

  /** True when a concept's drafts did not pass: one was made again, and its checks reject the redo too. */
  async spent(batchId: string, ideaId: string): Promise<boolean> {
    const [direction, renders] = await Promise.all([this.deps.directions.get(batchId), this.deps.renders.list(batchId)]);
    const since = direction?.concepts.find((concept) => concept.ideaId === ideaId)?.since ?? 0;
    const redos = renders.filter((render) => render.kind === "draft" && render.ideaId === ideaId && render.status === "done" && render.redoOf && (render.directionVersion ?? 0) >= since);
    for (const redo of redos) if (await this.rejection(batchId, redo.id)) return true;
    return false;
  }

  /**
   * Why the checks reject a draft as it stands now (its repair stands for it), or nothing when they do not.
   * It answers whether a draft may be made again, so every item counts here in an outreach batch too: there the owner may pick a faulted draft, and a pass is still the aim.
   */
  async rejection(batchId: string, imageId: string): Promise<string | undefined> {
    const { batches, images, checks, copy } = this.deps;
    const all = await images.list(batchId);
    const image = await images.get(batchId, imageId);
    const counted = countedOf(image, all);
    // A draft of an ad with words is judged with its words on: a composition that cannot hold them is rejected too.
    const batch = await batches.get(batchId);
    const words = hasWords(batch.kind) ? typesetOf(counted, all, (await copy.list(batchId)).find((entry) => entry.ideaId === image.ideaId)) : logoOf(counted, all);
    for (const found of [await checks.get(batchId, counted.id), words ? await checks.get(batchId, words.id) : undefined]) {
      const defect = defectOf(found);
      if (defect) return `${defect.code} (${defect.note})`;
      if (rejected(found)) return "two F items or more";
    }
    return undefined;
  }

  /** A final is made only from the draft the owner picked, and never from a draft with a D item. */
  async allow(batch: Batch, ideaId: string, draft: BatchImage): Promise<{ finals: number; source: BatchImage }> {
    const made: OwnerPick[] = await this.deps.picks.all(batch.id);
    const pick = made.find((entry) => entry.ideaId === ideaId);
    if (pick?.imageId !== draft.id) {
      throw new Refusal(
        pick?.imageId
          ? `R24: a final is made only from the draft the owner picked. For ${ideaId} he picked picture ${pick.imageId}.`
          : pick
            ? `R24: the owner passed on all the drafts of ${ideaId}, so it gets no final.`
            : `R24: a final is made only from a draft the owner picked. He has not picked a draft of ${ideaId} yet.`,
      );
    }
    // A repaired draft stands for the picked one, with its own checks.
    const allImages = await this.deps.images.list(batch.id);
    const source = countedOf(draft, allImages);
    const hasPack = (await this.deps.brands.product(batch.productId)).photos.some((photo) => photo.kind === "pack");
    const unchecked = await this.needs(batch, source, hasPack, await this.deps.checks.all(batch.id), allImages);
    if (unchecked.length > 0) throw new Refusal(`R35: the repair of this draft is not checked yet, so it cannot become a final. Still missing: ${unchecked.join("; ")}.`);
    // In an outreach batch the owner picked this draft with the pack measure's warning before him.
    const defect = defectOf(judgedIn(batch, await this.deps.checks.get(batch.id, source.id)));
    if (defect) throw new Refusal(`R35: this draft has ${defect.code} (${defect.note}), so it cannot become a final. Repair it with product_swap or product_reprint and check the repair, or tell the owner.`);
    return { finals: made.filter((entry) => entry.imageId).length, source };
  }
}
