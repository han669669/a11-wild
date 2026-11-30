import { DoneGate } from "../../batch/done.js";
import { BatchReads } from "../../batch/reads.js";
import { BatchStore } from "../../batch/store.js";
import { BoardService } from "../../board/service.js";
import { BrandStore } from "../../brand/store.js";
import { CheckStore } from "../../checks/store.js";
import { BriefStore } from "../../brief/store.js";
import { PointStore } from "../../checks/points.js";
import { DirectionStore } from "../../direction/store.js";
import { CopyStore } from "../../copy/store.js";
import type { Config } from "../../config.js";
import { Calibration } from "../../critic/calibration.js";
import { CriticService } from "../../critic/service.js";
import { CriticStore } from "../../critic/store.js";
import { FactStore } from "../../facts/store.js";
import { FalClient } from "../../fal/client.js";
import { ImageStore } from "../../images/store.js";
import { MetaStore } from "../../meta/store.js";
import { Importer } from "../../import/ingest.js";
import { ActivityNotices, type Notifier } from "../../notify.js";
import { ClientService } from "../../pack/client.js";
import { UploadService } from "../../results/uploads.js";
import { CommentService, CommentStore } from "../../pack/comments.js";
import { PackService } from "../../pack/service.js";
import { PackStore } from "../../pack/store.js";
import { ParallelClient } from "../../parallel/client.js";
import { Watches } from "../../parallel/watches.js";
import { PickStore } from "../../picks/store.js";
import type { Pictures } from "../../pictures/store.js";
import type { PixelRunner } from "../../pixels/runner.js";
import { PixelService } from "../../pixels/service.js";
import { JobStore } from "../../pixels/store.js";
import { ResultStore } from "../../results/store.js";
import { MadeCount } from "../../made/count.js";
import { ShowcaseService } from "../../showcase/service.js";
import { ShowcaseStore } from "../../showcase/store.js";
import { RenderService } from "../../render/service.js";
import { RenderStore } from "../../render/store.js";
import type { ProviderKeys } from "../../secrets.js";
import { SpendGate } from "../../spend/gate.js";
import { CAPS, SpendLedger } from "../../spend/ledger.js";
import type { Table } from "../../store/table.js";
import { CanonStore } from "../../taste/canon.js";
import { TasteLog } from "../../taste/log.js";
import { References } from "../../taste/references.js";
import { SwipeFile } from "../../taste/swipe.js";
import { TruthStore } from "../../truth/store.js";
import type { Net } from "../../urlsafety.js";
import type { ToolDefinition } from "../registry.js";
import { batchTools } from "./batch.js";
import { boardTools } from "./board.js";
import { brandTools } from "./brand.js";
import { ConceptBoardService } from "../../concepts/board.js";
import { ConceptPicks } from "../../concepts/pick.js";
import { conceptTools } from "./concepts.js";
import { directionTools } from "./direction.js";
import { copyTools } from "./copy.js";
import { coreTools } from "./core.js";
import { criticTools } from "./critic.js";
import { factTools } from "./facts.js";
import { leadTools } from "./leads.js";
import { importTools } from "./import.js";
import { metaTools } from "./meta.js";
import { clientTools } from "./client.js";
import { packTools } from "./pack.js";
import { pixelTools } from "./pixels.js";
import { renderTools } from "./render.js";
import { resultTools } from "./results.js";
import { spendTools } from "./spend.js";
import { tasteTools } from "./taste.js";
import { BrandNotes } from "../../brand/notes.js";
import { LearningStore } from "../../taste/learning.js";
import { ProposalStore } from "../../taste/proposals.js";
import { OutreachDesk } from "../../outreach/desk.js";
import { OutreachPicks } from "../../outreach/candidates.js";
import { OwnPicture } from "../../outreach/picture.js";
import { OutreachSequence } from "../../outreach/sequence.js";
import { OutreachStore } from "../../outreach/store.js";
import { outreachTools } from "./outreach.js";

export interface StudioParts {
  config: Config;
  table: Table;
  now: () => Date;
  keys: ProviderKeys;
  pictures: Pictures;
  /** How the studio fetches pages and pictures that someone else named. */
  net: Net;
  /** How the studio reaches Parallel. Tests replace it. */
  parallelFetch?: typeof fetch;
  /** How the studio reaches fal. Tests replace it. */
  falFetch?: typeof fetch;
  /** How the studio emails the owner. Missing where there is no topic. */
  notifier?: Notifier;
  /** How the studio starts a pixel job. Missing where the pixel function is not deployed. */
  pixelRunner?: PixelRunner;
}

/** Builds the studio's services and every tool over them, the same way for the live server and for tests. */
export function studioTools(parts: StudioParts) {
  const { config, table, now, pictures, net } = parts;
  const batches = new BatchStore(table, now);
  const ledger = new SpendLedger(table, now, CAPS, async (batchId) => (await batches.find(batchId))?.purpose);
  const gate = new SpendGate(table, now);
  const parallel = new ParallelClient(parts.keys, ledger, parts.parallelFetch, gate);
  const brands = new BrandStore(table, now);
  const facts = new FactStore(table, parallel, now);
  const canon = new CanonStore(table, now);
  const tasteLog = new TasteLog(table, now);
  const swipe = new SwipeFile(table, now);
  const reads = new BatchReads(table, now);
  const importer = new Importer({ table, canon, tasteLog, swipe, brands, pictures, net, now });
  const truth = new TruthStore(table, facts, now);
  const images = new ImageStore(table, now);
  const renders = new RenderStore(table, now);
  const jobs = new JobStore(table, now);
  const fal = new FalClient(parts.keys, parts.falFetch);
  const checks = new CheckStore(table, now);
  const picks = new PickStore(table, now);
  const criticStore = new CriticStore(table, now);
  const copy = new CopyStore(table, now);
  const briefs = new BriefStore(table, now);
  const directions = new DirectionStore(table, now);
  const references = new References(table, now);
  const learning = new LearningStore(table, now);
  const proposals = new ProposalStore(table, canon, learning, now);
  const brandNotes = new BrandNotes(table, now);
  const meta = new MetaStore(table, now);
  const board = new BoardService({ batches, brands, truth, images, renders, jobs, checks, picks, critic: criticStore, tasteLog, pictures, copy, points: new PointStore(table, now), directions });
  const calibration = new Calibration({ batches, picks, critic: criticStore });
  const critic = new CriticService({ batches, brands, truth, facts, board, critic: criticStore, images, pictures, renders, briefs });
  const conceptPicks = new ConceptPicks({ table, now, batches, brands, briefs, critic, tasteLog });
  const conceptBoard = new ConceptBoardService({ batches, brands, briefs, critic, images, pictures, conceptPicks });
  const done = new DoneGate({ batches, brands, facts, truth, board, copy });
  const made = new MadeCount(table, references);
  const showcaseStore = new ShowcaseStore(table);
  const showcase = new ShowcaseService({ references, store: showcaseStore, pictures, made });
  const render = new RenderService({ directions, batches, brands, images, renders, picks, critic: criticStore, ledger, gate, fal, pictures, finals: board, made });
  const pixels = new PixelService({ batches, brands, images, checks, picks, board, renders, jobs, pictures, copy, directions, runner: parts.pixelRunner, now });
  const packs = new PackStore(table);
  const results = new ResultStore(table, now);
  const commentStore = new CommentStore(table, now);
  const notices = new ActivityNotices(table, now, parts.notifier);
  // A file's brand is asked for when a client sends one, long after the pack service below exists.
  const uploads: UploadService = new UploadService({
    results,
    pictures,
    brandOf: async (packId) => {
      const found = await packs.get(packId);
      if (!found) throw new Error("no pack");
      return brands.brand(await pack.brandOf(found));
    }, notify: (activity) => notices.tell(activity), now });
  const pack = new PackService({ batches, brands, facts, board, copy, meta, packs, results, comments: commentStore, uploads, pictures, publicOrigin: config.publicOrigin, now });
  const clients = new ClientService({ brands, packs, pack, publicOrigin: config.publicOrigin, now });
  const comments = new CommentService({ comments: commentStore, brandOf: async (of) => brands.brand(await pack.brandOf(of)), notify: (activity) => notices.tell(activity) });
  const outreachStore = new OutreachStore(table, now);
  const sequence = new OutreachSequence(outreachStore, now);
  const desk = new OutreachDesk({ store: outreachStore, batches, board, ledger });
  const ownPicture = new OwnPicture({ store: outreachStore, pictures });
  const outreachPicks = new OutreachPicks({ store: outreachStore, batches, board });
  const services = { outreach: { store: outreachStore, sequence, desk, picture: ownPicture, picks: outreachPicks }, learning, proposals, brandNotes, ledger, gate, parallel, brands, facts, canon, tasteLog, swipe, reads, importer, batches, truth, images, renders, render, checks, picks, board, jobs, pixels, calibration, critic, conceptPicks, conceptBoard, directions, done, copy, meta, packs, pack, clients, comments, notices, uploads, results, made, references, showcase, showcaseStore };
  const tools: ToolDefinition[] = [
    ...coreTools(config),
    ...spendTools({ ledger, gate }),
    ...brandTools({ batches, brands, brandNotes, canon, packs, parallel, pictures, net }),
    ...factTools({ brands, facts, parallel }),
    ...leadTools({ brands, parallel, watches: new Watches(table, parallel, now) }),
    ...tasteTools({ canon, tasteLog, swipe, reads, references, batches, pictures, net, brands, learning, proposals, brandNotes, showcase, made }),
    ...importTools({ importer }),
    ...batchTools({ batches, brands, facts, truth, reads, critic: criticStore, done, copy, briefs, desk }),
    ...conceptTools({ batches, brands, facts, reads, briefs, conceptPicks, conceptBoard }),
    ...directionTools({ batches, copy, directions, drafts: board }),
    ...copyTools({ batches, brands, facts, copy }),
    ...metaTools({ batches, brands, facts, copy, picks, meta }),
    ...packTools({ batches, pack, packs }),
    ...clientTools({ pack, packs, clients, comments, uploads, brands }),
    ...resultTools({ batches, packs, results, uploads }),
    ...criticTools({ critic, calibration }),
    ...renderTools({ render }),
    ...pixelTools({ pixels }),
    ...boardTools({ board }),
    ...outreachTools({ store: outreachStore, sequence, desk, picks: outreachPicks, now }),
  ];
  return { tools, services };
}

/** The studio's stores, as the tools and the dashboard routes share them. */
export type StudioServices = ReturnType<typeof studioTools>["services"];
