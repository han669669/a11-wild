import type { Idea } from "@a11-wild/shared";
import { describe, expect, it } from "vitest";
import { ClientApprovals } from "../../src/auth/clients.js";
import { BatchStore } from "../../src/batch/store.js";
import { OutreachSequence } from "../../src/outreach/sequence.js";
import { OutreachStore } from "../../src/outreach/store.js";
import { PackStore } from "../../src/pack/store.js";
import { GateError, SpendGate } from "../../src/spend/gate.js";
import { SpendLedger } from "../../src/spend/ledger.js";
import type { Item } from "../../src/store/table.js";
import { MemoryTable } from "../helpers/memory-table.js";

/**
 * Deterministic regression tests for the 6 concurrency invariants verified with everystate.
 * Each test reproduces the exact counterexample interleaving against the real store/service code.
 */
describe("concurrency invariants", () => {
  it("SpendLedger.close: concurrent or retried release never subtracts from month/batch totals twice", async () => {
    const table = new MemoryTable();
    const now = () => new Date("2026-11-29T10:00:00.000Z");
    const ledger = new SpendLedger(table, now, { monthUsd: 100, batchUsd: 50, campaignUsd: 100 });

    const r1 = await ledger.reserve({ service: "fal", kind: "render", ref: "img-1", batchId: "b-1", usd: 10 });
    const r2 = await ledger.reserve({ service: "fal", kind: "render", ref: "img-2", batchId: "b-1", usd: 10 });

    // Releasing r1 concurrently and again after completion must adjust totals exactly once.
    await Promise.all([ledger.release(r1), ledger.release(r1), ledger.release(r1)]);
    await ledger.release(r1);
    await ledger.settle(r1, 0);

    const summary = await ledger.summary("b-1");
    expect(summary.monthUsd).toBe(10);
    expect(summary.batchUsd).toBe(10);

    // Settling r2 twice at a lower real cost must adjust totals once.
    await Promise.all([ledger.settle(r2, 4), ledger.settle(r2, 4)]);
    const after = await ledger.summary("b-1");
    expect(after.monthUsd).toBe(4);
    expect(after.batchUsd).toBe(4);

    // If a counter update fails during release, the line rolls back to "reserved" so a retry completes the refund.
    const r3 = await ledger.reserve({ service: "fal", kind: "render", ref: "img-3", batchId: "b-1", usd: 5 });
    const origAdd = table.add.bind(table);
    let failedOnce = false;
    table.add = (async (pk, sk, attr, amount, opts) => {
      if (!failedOnce && pk === "BATCH#b-1" && amount < 0) {
        failedOnce = true;
        throw new Error("transient dynamo error");
      }
      return origAdd(pk, sk, attr, amount, opts);
    }) as typeof table.add;
    await expect(ledger.release(r3)).rejects.toThrow("transient dynamo error");
    await ledger.release(r3);
    const recovered = await ledger.summary("b-1");
    expect(recovered.monthUsd).toBe(4);
    expect(recovered.batchUsd).toBe(4);
  });

  it("SpendGate.approve: refuses instead of overwriting a concurrent higher estimate back down", async () => {
    const table = new MemoryTable();
    const now = () => new Date("2026-11-29T10:00:00.000Z");
    const gate = new SpendGate(table, now);
    const owner = { sub: "owner-1", email: "owner@example.test", role: "owner" as const };

    await gate.price("b-1", "drafts", { firstUsd: 2, count: 1 }); // estimate = $2
    const origGet = table.get.bind(table);
    let raced = false;
    table.get = (async <T extends Item>(pk: string, sk: string) => {
      const item = await origGet<T>(pk, sk);
      // Between approve()'s read ($2) and its write, check() raises the estimate to $6.
      if (!raced && pk === "BATCH#b-1" && sk === "GATE#drafts") {
        raced = true;
        await gate.check("b-1", "drafts", { sent: 2, usedMicro: 2_000_000, micro: 4_000_000 }).catch(() => undefined);
      }
      return item;
    }) as typeof table.get;

    await expect(gate.approve("b-1", "drafts", owner)).rejects.toThrow(GateError);
    const state = await gate.peek("b-1", "drafts");
    expect(state?.estimateUsd).toBe(6);
    expect(state?.approvedBy).toBeUndefined();
  });

  it("OutreachStore.hold: a stalled caller's late release never deletes a newer caller's active hold", async () => {
    const table = new MemoryTable();
    let t = Date.parse("2026-11-29T10:00:00.000Z");
    const store = new OutreachStore(table, () => new Date(t));

    // Caller A takes hold, stalls past 60s expiry.
    const tokenA = await store.claimUpload("00001", "u-1");
    expect(tokenA).toBeTruthy();

    // After 61s, Caller B legitimately takes over the expired hold.
    t += 61_000;
    const tokenB = await store.claimUpload("00001", "u-1");
    expect(tokenB).toBeTruthy();
    expect(tokenB).not.toBe(tokenA);

    // Caller A wakes up and releases with its stale token — must NOT clear B's hold.
    await store.releaseUpload("00001", "u-1", tokenA);

    // Caller C must still be blocked while B holds it.
    const tokenC = await store.claimUpload("00001", "u-1");
    expect(tokenC).toBeUndefined();

    // Same guarantee for once() / giveBack().
    const onceA = await store.once("00001", "none-1");
    t += 61_000;
    const onceB = await store.once("00001", "none-1");
    expect(onceB).toBeTruthy();
    await store.giveBack("00001", "none-1", onceA);
    expect(await store.once("00001", "none-1")).toBeUndefined();
  });

  it("OutreachSequence.send: concurrent first messages to two linked brands sharing one contact allow only one", async () => {
    const table = new MemoryTable();
    const now = () => new Date("2026-11-29T10:00:00.000Z");
    const store = new OutreachStore(table, now);
    const seq = new OutreachSequence(store, now);
    await seq.saveTemplates([
      { titles: ["Quick one for {Brand}", "Idea for {Brand}"], body: "Hi {Brand}, here is an ad we made." },
      { titles: ["Following up {Brand}", "Quick check {Brand}"], body: "Checking in on {Brand}." },
      { titles: ["Last note {Brand}", "Closing loop {Brand}"], body: "Final note for {Brand}." },
    ]);

    const base = {
      loadedAt: now().toISOString(),
      sector: "bakery",
      liveAds: 2,
      tier: "5-19" as const,
      whatsapp: ["+65 9123 4567"],
      route: { channel: "whatsapp" as const, to: "+65 9123 4567", label: "WhatsApp +65 9123 4567", direct: true },
      score: 80,
      segment: "bakery",
      website: "https://example.test",
      instagram: "",
      facebook: "",
      email: "",
      phone: "",
      dmName: "",
      dmRole: "",
      dmPhone: "",
      dmEmail: "",
      bestRoute: "WhatsApp +65 9123 4567",
      secondRoute: "",
      pitch: "",
      note: "",
    };
    await store.saveProfile({ ...base, id: "00001", n: 1, brand: "Alpha Bakery" });
    await store.saveProfile({ ...base, id: "00002", n: 2, brand: "Beta Bakery" });
    const ad1 = await store.addAd("00001", { batchId: "b1", imageId: "i1", key: "k1", why: "w" });
    const ad2 = await store.addAd("00002", { batchId: "b2", imageId: "i2", key: "k2", why: "w" });
    await store.addEvent("00001", { type: "ad_yes", ad: ad1.n }, "owner");
    await store.addEvent("00002", { type: "ad_yes", ad: ad2.n }, "owner");
    await store.addEvent("00002", { type: "chosen" }, "owner");

    // Fire step-0 sends for both linked brands at the exact same moment.
    const results = await Promise.allSettled([
      seq.send("00001", { step: 0, title: 0 }),
      seq.send("00002", { step: 0, title: 0 }),
    ]);

    const ok = results.filter((r) => r.status === "fulfilled");
    const rejected = results.filter((r) => r.status === "rejected");
    expect(ok).toHaveLength(1);
    expect(rejected).toHaveLength(1);
    // Daily count must be 1 (loser returned its daily place).
    expect(await store.placesTaken("2026-11-29")).toBe(1);

    // Taking back the winning send frees the contact so the other brand can send.
    const winnerId = results[0].status === "fulfilled" ? "00001" : "00002";
    const loserId = winnerId === "00001" ? "00002" : "00001";
    await seq.takeBack(winnerId, 0);
    expect(await store.placesTaken("2026-11-29")).toBe(0);
    const second = await seq.send(loserId, { step: 0, title: 0 });
    expect(second.already).toBe(false);
    expect(await store.placesTaken("2026-11-29")).toBe(1);

    // An orphaned contact claim (process died before putSend) is reclaimed after 60s and returns its leaked daily slot.
    let t = Date.parse("2026-11-29T10:00:00.000Z");
    const store2 = new OutreachStore(new MemoryTable(), () => new Date(t));
    expect(await store2.takePlace("2026-11-29", 5)).toBe(true);
    expect(await store2.claimContactFirst("W#6591234567", "00001", "2026-11-29")).toBe(true);
    expect(await store2.claimContactFirst("W#6591234567", "00002", "2026-11-29")).toBe(false);
    t += 61_000;
    expect(await store2.takePlace("2026-11-29", 5)).toBe(true);
    expect(await store2.claimContactFirst("W#6591234567", "00002", "2026-11-29")).toBe(true);
    expect(await store2.placesTaken("2026-11-29")).toBe(1);
  });

  it("PackStore: setCurrent and relink never overwrite each other's fields", async () => {
    const table = new MemoryTable();
    const packs = new PackStore(table);
    const pack = {
      id: "b-1",
      source: "batch" as const,
      batchId: "b-1",
      brandId: "brand-1",
      tokenHash: "hash-old",
      current: 1,
      createdAt: "2026-11-29T10:00:00.000Z",
      by: "owner@example.test",
    };
    await packs.create(pack);

    // Direction 1: setCurrent advances to v2, then a stale relink (holding v1 snapshot) runs — must preserve current=2.
    await packs.setCurrent(pack.id, 2);
    await packs.relink(pack, "hash-new");

    const afterRelink = await packs.get(pack.id);
    expect(afterRelink?.tokenHash).toBe("hash-new");
    expect(afterRelink?.current).toBe(2);
    expect(await packs.byHash("hash-old")).toBeUndefined();
    expect((await packs.byHash("hash-new"))?.current).toBe(2);

    // Direction 2: setCurrent advances to v3 after relink — must preserve tokenHash="hash-new".
    await packs.setCurrent(pack.id, 3);
    const afterSetCurrent = await packs.get(pack.id);
    expect(afterSetCurrent?.tokenHash).toBe("hash-new");
    expect(afterSetCurrent?.current).toBe(3);
  });

  it("ClientApprovals.approve: never revives a revoked or forgotten client after a concurrent read", async () => {
    const table = new MemoryTable();
    const deleted: string[] = [];
    const now = () => new Date("2026-11-29T10:00:00.000Z");
    const approvals = new ClientApprovals(
      table,
      {
        describe: async (id) => ({ clientId: id, name: `Client ${id}`, callbackUrls: [], createdAt: now() }),
        listRegistered: async () => [],
        delete: async (id) => {
          deleted.push(id);
        },
      },
      "web-client",
      now,
    );

    await approvals.statusOf("c-1", "owner@example.test");

    // Interleave revoke() between approve()'s get and conditional put.
    const origGet = table.get.bind(table);
    let raced = false;
    table.get = (async <T extends Item>(pk: string, sk: string) => {
      const item = await origGet<T>(pk, sk);
      if (!raced && pk === "CLIENT" && sk === "c-1") {
        raced = true;
        await approvals.revoke("c-1");
      }
      return item;
    }) as typeof table.get;

    const result = await approvals.approve("c-1");
    expect(result?.status).toBe("revoked");
    expect((await approvals.get("c-1"))?.status).toBe("revoked");
    expect(deleted).toEqual(["c-1"]);

    // Also test approve() racing with forgetIfPending().
    table.get = origGet;
    await approvals.statusOf("c-2", "owner@example.test");
    let racedForget = false;
    table.get = (async <T extends Item>(pk: string, sk: string) => {
      const item = await origGet<T>(pk, sk);
      if (!racedForget && pk === "CLIENT" && sk === "c-2") {
        racedForget = true;
        await approvals.forgetIfPending("c-2");
      }
      return item;
    }) as typeof table.get;

    expect(await approvals.approve("c-2")).toBeUndefined();
    expect(await approvals.get("c-2")).toBeUndefined();
  });

  it("BatchStore.extendBurst: rejects competing appends and reclaims stale claims after 60s", async () => {
    const table = new MemoryTable();
    let current = new Date("2026-11-29T10:00:00.000Z");
    const batches = new BatchStore(table, () => current);
    const idea = (id: string, title: string): Idea => ({
      id,
      title,
      visual: "Table shot",
      device: "Direct proof",
      focalPoint: "Product",
      elements: ["headline"],
      references: [],
      coverTest: { passed: true, note: "Distinctive" },
      killTest: { passed: true, note: "Clear" },
    });

    const initial = [idea("idea-1", "One"), idea("idea-2", "Two")];
    await batches.saveBurst("b-burst", initial, "owner@example.test");

    // Two concurrent callers reading length=2 race to append a third concept; only one wins.
    const results = await Promise.all([
      batches.extendBurst("b-burst", [...initial, idea("idea-3", "First")], "owner@example.test", 2),
      batches.extendBurst("b-burst", [...initial, idea("idea-3", "Second")], "owner@example.test", 2),
    ]);
    expect(results).toEqual([true, false]);
    expect((await batches.burst("b-burst")).map((i) => i.title)).toEqual(["One", "Two", "First"]);

    // An orphaned round claim from a crashed caller blocks immediate appends, then is reclaimed after 60s.
    const afterFirst = await batches.burst("b-burst");
    await table.put({
      pk: "BATCH#b-burst",
      sk: `BURST#AFTER#${afterFirst.length}`,
      by: "owner@example.test",
      at: current.toISOString(),
    });
    expect(await batches.extendBurst("b-burst", [...afterFirst, idea("idea-4", "Fourth")], "owner@example.test", 3)).toBe(false);

    current = new Date(current.getTime() + 61_000);
    expect(await batches.extendBurst("b-burst", [...afterFirst, idea("idea-4", "Fourth")], "owner@example.test", 3)).toBe(true);
    expect((await batches.burst("b-burst")).map((i) => i.title)).toEqual(["One", "Two", "First", "Fourth"]);
  });
});
