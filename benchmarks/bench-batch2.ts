/* eslint-disable no-console */
import { performance } from "node:perf_hooks";
import type { Batch, BatchLine, BrandKit, BrandSummary, Product, Prospect } from "@a11-wild/shared";
import { AttentionService } from "../services/api/src/attention/service.js";
import { BrandStore } from "../services/api/src/brand/store.js";
import { OutreachStore } from "../services/api/src/outreach/store.js";
import type { Item, Table } from "../services/api/src/store/table.js";
import { MemoryTable } from "../services/api/test/helpers/memory-table.js";
import { filterBrands, indexBrands } from "../web/src/lib/brands-filter.js";

async function measure(fn: () => Promise<void> | void, warmup = 2, rounds = 9) {
  for (let i = 0; i < warmup; i++) await fn();
  const samples: number[] = [];
  for (let i = 0; i < rounds; i++) {
    const t0 = performance.now();
    await fn();
    samples.push(performance.now() - t0);
  }
  const ordered = [...samples].sort((a, b) => a - b);
  const mid = Math.floor(ordered.length / 2);
  const med = ordered.length % 2 === 1 ? ordered[mid] : (ordered[mid - 1] + ordered[mid]) / 2;
  const q1 = ordered[Math.floor(ordered.length / 4)];
  const q3 = ordered[Math.min(ordered.length - 1, Math.floor((3 * ordered.length) / 4))];
  const p95 = ordered[Math.min(ordered.length - 1, Math.floor(ordered.length * 0.95))];
  return {
    medianMs: Number(med.toFixed(3)),
    iqrMs: Number((q3 - q1).toFixed(3)),
    p95Ms: Number(p95.toFixed(3)),
    samplesMs: samples.map((s) => Number(s.toFixed(3))),
  };
}

class CountingTable implements Table {
  gets = 0;
  queries = 0;
  constructor(private readonly inner: MemoryTable) {}
  async get<T extends Item>(pk: string, sk: string): Promise<T | undefined> {
    this.gets++;
    return this.inner.get<T>(pk, sk);
  }
  put: Table["put"] = (item, options) => this.inner.put(item, options);
  delete: Table["delete"] = (pk, sk, options) => this.inner.delete(pk, sk, options);
  async query<T extends Item>(pk: string, options?: { prefix?: string }): Promise<T[]> {
    this.queries++;
    return (this.inner.query as (p: string, o?: { prefix?: string }) => Promise<T[]>)(pk, options);
  }
  add: Table["add"] = (pk, sk, attr, amount, options) => this.inner.add(pk, sk, attr, amount, options);
  set: Table["set"] = (pk, sk, attr, value, options) => this.inner.set(pk, sk, attr, value, options);
  patch: Table["patch"] = (pk, sk, fields, options) => this.inner.patch(pk, sk, fields, options);
}

async function setupOutreachTable(count: number) {
  const mem = new MemoryTable();
  const now = () => new Date("2026-11-30T08:00:00.000Z");
  const store = new OutreachStore(mem, now);
  for (let i = 1; i <= count; i++) {
    const id = String(i).padStart(5, "0");
    const profile: Prospect = {
      id,
      n: i,
      brand: `Brand ${i}`,
      tier: i % 3 === 0 ? "20+" : "5-19",
      activeAds: 10 + (i % 40),
      newestAd: "2026-11-01",
      contact: `Contact ${i}`,
      whatsapp: [`+65 8100 ${String(1000 + i).slice(-4)}`],
      test: false,
      sells: "product",
    };
    await mem.put({ pk: "OUTREACH", sk: `P#${id}`, ...profile });
    await mem.put({
      pk: "OUTREACH",
      sk: `P#${id}#AD#01`,
      n: 1,
      key: `outreach/${id}/ad1.png`,
      at: "2026-11-10T02:00:00.000Z",
      kind: "png",
    });
    for (let e = 0; e < 7; e++) {
      await mem.put({
        pk: "OUTREACH",
        sk: `P#${id}#E#2026-11-${String(10 + e).padStart(2, "0")}T01:00:00.000Z#e${e}`,
        id: `e-${id}-${e}`,
        type: "note",
        text: `Synthetic event ${e}`,
        at: `2026-11-${String(10 + e).padStart(2, "0")}T01:00:00.000Z`,
        by: "owner",
      });
    }
    if (i % 2 === 0) {
      await mem.put({
        pk: "OUTREACH",
        sk: `P#${id}#S#0`,
        step: 0,
        day: "2026-11-20",
        channel: "whatsapp",
        to: `+65 8100 ${String(1000 + i).slice(-4)}`,
        body: "Hi",
        at: "2026-11-20T04:00:00.000Z",
      });
    }
  }
  return { mem, store };
}

async function setupAttention(brandCount: number, batchCount: number) {
  const mem = new MemoryTable();
  const table = new CountingTable(mem);
  const now = () => new Date("2026-11-30T08:00:00.000Z");
  const brands = new BrandStore(table, now);
  const batchList: Batch[] = [];
  for (let b = 0; b < brandCount; b++) {
    const brandId = `brand-${String(b).padStart(3, "0")}`;
    const productId = `prod-${String(b).padStart(3, "0")}`;
    const kit: BrandKit = {
      id: brandId,
      name: `Brand ${b}`,
      url: `https://brand${b}.example.com`,
      colours: ["#111111", "#FFFFFF"],
      createdAt: "2026-11-01T00:00:00.000Z",
    };
    const product: Product = {
      id: productId,
      brandId,
      name: `Product ${b}`,
      url: `https://brand${b}.example.com/p`,
      photos: [],
      createdAt: "2026-11-01T00:00:00.000Z",
    };
    await mem.put({ pk: "BRAND", sk: brandId, ...kit });
    await mem.put({ pk: `BRAND#${brandId}`, sk: `PRODUCT#${productId}`, ...product });
    await mem.put({ pk: "PRODUCT", sk: productId, brandId });
  }
  for (let i = 0; i < batchCount; i++) {
    const b = i % brandCount;
    batchList.push({
      id: `batch-${String(i).padStart(3, "0")}`,
      brandId: `brand-${String(b).padStart(3, "0")}`,
      productId: `prod-${String(b).padStart(3, "0")}`,
      kind: "v3",
      state: "drafts",
      createdAt: "2026-11-20T00:00:00.000Z",
    });
  }
  const outreachStore = new OutreachStore(mem, now);
  const attention = new AttentionService({
    batches: {
      list: async () => batchList,
      ideas: async () => [
        { id: "i1", headline: "H1", subline: "", visual: "", concept: "", reason: "", createdAt: "2026-11-20T00:00:00.000Z" },
        { id: "i2", headline: "H2", subline: "", visual: "", concept: "", reason: "", createdAt: "2026-11-20T00:00:00.000Z" },
      ],
    },
    brands,
    gate: { peek: async () => undefined },
    picks: { all: async () => [] },
    meta: { all: async () => [] },
    outreach: {
      store: outreachStore,
      sequence: {
        daily: async () => 5,
        templates: async () => ({ steps: [{ titles: ["A", "B"], body: "x" }, { titles: ["A", "B"], body: "x" }, { titles: ["A", "B"], body: "x" }] }),
      } as never,
    },
    packs: { all: async () => [] },
    pack: { current: async () => undefined, onCurrentAds: async () => [] },
    comments: { all: async () => [] },
    proposals: { list: async () => [] },
    approvals: { list: async () => [] },
    now,
  });
  return { table, attention };
}

function makeBrandFixtures(brandCount: number, batchCount: number): { brands: BrandSummary[]; batches: BatchLine[] } {
  const brands: BrandSummary[] = [];
  for (let i = 0; i < brandCount; i++) {
    const id = `brand-${i}`;
    brands.push({
      brand: { id, name: `Brand ${i % 180}`, url: `https://b${i}.example.com`, colours: ["#111111"], createdAt: "2026-11-01T00:00:00.000Z" },
      products: [
        { id: `p-${i}-1`, brandId: id, name: `Serum ${i}`, url: `https://b${i}.example.com/1`, photos: [], createdAt: "2026-11-01T00:00:00.000Z" },
        { id: `p-${i}-2`, brandId: id, name: `Cream ${i}`, url: `https://b${i}.example.com/2`, photos: [], createdAt: "2026-11-01T00:00:00.000Z" },
      ],
    });
  }
  const batches: BatchLine[] = [];
  for (let i = 0; i < batchCount; i++) {
    const b = i % brandCount;
    batches.push({
      batch: { id: `batch-${i}`, kind: "v3", state: "drafts", createdAt: "2026-11-20T00:00:00.000Z" },
      brand: { id: `brand-${b}`, name: `Brand ${b % 180}` },
      product: { id: `p-${b}-1`, name: `Serum ${b}` },
      who: i % 3 === 0 ? "owner" : "agent",
      text: "Waiting",
      to: `/batches/batch-${i}`,
    });
  }
  return { brands, batches };
}

const { store: outreachStore } = await setupOutreachTable(600);
const storeAllMetrics = await measure(async () => {
  await outreachStore.all();
});
const lookupIds = Array.from({ length: 20 }, (_, i) => String(15 + i * 29).padStart(5, "0"));
const storeSingleMetrics = await measure(async () => {
  for (const id of lookupIds) {
    const found = await outreachStore.file(id);
    if (!found) throw new Error(`missing prospect ${id}`);
  }
});

const { table: attTable, attention } = await setupAttention(60, 120);
attTable.gets = 0;
attTable.queries = 0;
await attention.read("owner");
const attentionIo = { gets: attTable.gets, queries: attTable.queries };
// Enforce the BrandStore DynamoDB read budget in CI: 1 bulk brand query + <=60 direct productOf gets (down from 180 gets).
if (attentionIo.gets > 60 || attentionIo.queries > 1) {
  throw new Error(`AttentionService DynamoDB read budget exceeded: gets=${attentionIo.gets} (max 60), queries=${attentionIo.queries} (max 1)`);
}
const attentionMetrics = await measure(async () => {
  await attention.read("owner");
});

const { brands: brandList, batches: batchLines } = makeBrandFixtures(200, 300);
const keystrokes = ["", "s", "se", "ser", "seru", "serum", "serum 1", "brand", "brand 4", "cream 9"];
const brandsMetrics = await measure(() => {
  let total = 0;
  for (let rep = 0; rep < 15; rep++) {
    const { enriched } = indexBrands(brandList, batchLines, true);
    for (const q of keystrokes) total += filterBrands(enriched, q, "all").length;
  }
  if (total === 0) throw new Error("unexpected empty");
});

console.log(
  JSON.stringify({
    meta: { attentionIo },
    benchmarks: {
      "api.outreach.store_all_600": storeAllMetrics,
      "api.outreach.store_single_lookup": storeSingleMetrics,
      "api.attention.read_batches_120": attentionMetrics,
      "web.brands.enrich_and_filter": brandsMetrics,
    },
  }),
);
