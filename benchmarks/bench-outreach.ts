/**
 * Slim local synthetic benchmark for services/api/src/outreach/today.ts + sequence.ts.
 * Exercises todayLists() and rowOf() on P=600 realistic synthetic prospects with
 * shared contacts, step-0 sends, linked sibling replies, and candidate sorting.
 */
import { performance } from "node:perf_hooks";
import type { OutreachEvent, OutreachSend, OutreachTemplates, ProspectFile } from "@a11-wild/shared";
import { linkedFirstSends, linkedReplyMaxAt, sameContact, type OutreachSequence } from "../services/api/src/outreach/sequence.js";
import type { OutreachStore } from "../services/api/src/outreach/store.js";
import { rowOf, todayLists } from "../services/api/src/outreach/today.js";

function makeSyntheticProspects(count: number): ProspectFile[] {
  const files: ProspectFile[] = [];
  for (let i = 1; i <= count; i++) {
    const id = String(i).padStart(5, "0");
    // Every 5th prospect shares a WhatsApp number with the previous prospect (sibling brands).
    const sharedGroup = i % 5 === 0 ? i - 1 : i;
    const phone = `8100${String(sharedGroup).padStart(4, "0")}`;
    const events: OutreachEvent[] = [];
    const sends: OutreachSend[] = [];
    const ads = [
      {
        n: 1,
        batchId: `b-${id}`,
        key: `outreach/${id}/ad-1.png`,
        at: "2026-11-10T02:00:00.000Z",
      },
    ];
    events.push({ id: `e-${id}-y`, type: "ad_yes", ad: 1, at: "2026-11-10T03:00:00.000Z", by: "owner" });

    // ~40% contacted (step 0 sent on i%10 in 1..4); ~10% of siblings (i%10 === 5) replied on linked origin i-1.
    if (i % 10 >= 1 && i % 10 <= 4) {
      sends.push({
        step: 0,
        day: "2026-11-20",
        channel: "whatsapp",
        to: `+65 ${phone}`,
        body: "Hi there",
        at: "2026-11-20T04:00:00.000Z",
      });
    } else if (i % 10 === 5) {
      events.push({
        id: `e-${id}-r`,
        type: "reply",
        reply: "other",
        text: "Thanks!",
        linkedFrom: String(i - 1).padStart(5, "0"),
        at: "2026-11-22T05:00:00.000Z",
        by: "owner",
      });
    }

    // Add realistic event history (~8 events per prospect).
    for (let e = 0; e < 6; e++) {
      events.push({
        id: `e-${id}-n${e}`,
        type: "note",
        text: `Note ${e}`,
        at: `2026-11-1${Math.min(9, e + 1)}T01:00:00.000Z`,
        by: "owner",
      });
    }

    const dayNum = String((i % 28) + 1).padStart(2, "0");
    files.push({
      profile: {
        id,
        n: i,
        brand: `Brand ${i}`,
        sector: i % 2 === 0 ? "Skincare" : "Snacks",
        liveAds: i % 3 === 0 ? 25 : 10,
        tier: i % 3 === 0 ? "20+" : "5-19",
        newestAd: i % 4 === 0 ? `2026-10-${dayNum}` : `2026-11-${dayNum}`,
        whatsapp: [phone],
        email: `hello${sharedGroup}@brand.example`,
        route: { channel: "whatsapp", to: `+65 ${phone}`, direct: true, person: `Founder ${sharedGroup}` },
      },
      ads,
      sends,
      events,
    });
  }
  return files;
}

function stats(samples: number[]) {
  const ordered = [...samples].sort((a, b) => a - b);
  const mid = Math.floor(ordered.length / 2);
  const med = ordered.length % 2 === 0 ? (ordered[mid - 1]! + ordered[mid]!) / 2 : ordered[mid]!;
  const q1 = ordered[Math.max(0, Math.floor(ordered.length / 4))]!;
  const q3 = ordered[Math.min(ordered.length - 1, Math.floor((3 * ordered.length) / 4))]!;
  const p95 = ordered[Math.min(ordered.length - 1, Math.round(0.95 * (ordered.length - 1)))]!;
  return {
    medianMs: Number(med.toFixed(3)),
    iqrMs: Number((q3 - q1).toFixed(3)),
    p95Ms: Number(p95.toFixed(3)),
    samplesMs: samples.map((s) => Number(s.toFixed(3))),
  };
}

async function measure(fn: () => Promise<void> | void, warmup = 2, rounds = 9) {
  for (let i = 0; i < warmup; i++) await fn();
  const samples: number[] = [];
  for (let i = 0; i < rounds; i++) {
    const t0 = performance.now();
    await fn();
    samples.push(performance.now() - t0);
  }
  return stats(samples);
}

const files = makeSyntheticProspects(600);
const optOuts = new Set<string>();
const now = new Date("2026-11-30T10:00:00.000Z");
const templates: OutreachTemplates = {
  steps: {
    0: { body: "Hi {{brand}}" },
    1: { body: "Follow-up 1 {{brand}}" },
    2: { body: "Follow-up 2 {{brand}}" },
  },
  updatedAt: "2026-11-01T00:00:00.000Z",
};

const store = {
  all: async () => files,
  optOuts: async () => optOuts,
  placesTaken: async () => 0,
} as unknown as OutreachStore;

const sequence = {
  daily: async () => 5,
  templates: async () => templates,
} as unknown as OutreachSequence;

const todayMetrics = await measure(async () => {
  await todayLists({ store, sequence, now: () => now });
});

const rowsMetrics = await measure(() => {
  const shared = sameContact(files);
  const linked = linkedFirstSends(files);
  const linkedReplies = linkedReplyMaxAt(files);
  for (const file of files) {
    rowOf(file, optOuts, shared, now, linked, undefined, linkedReplies);
  }
});

// eslint-disable-next-line no-console
console.log(
  JSON.stringify(
    {
      benchmarks: {
        "api.outreach.todayLists_600": todayMetrics,
        "api.outreach.rowOf_all_600": rowsMetrics,
      },
    },
    null,
    2,
  ),
);
