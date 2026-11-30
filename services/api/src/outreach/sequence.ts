import type { OutreachChannel, OutreachEvent, OutreachSend, OutreachStep, OutreachTemplates, ProspectFile } from "@a11-wild/shared";
import { Refusal } from "../mcp/registry.js";
import { dueDay, singaporeDay } from "./days.js";
import { checkTemplate, fill } from "./messages.js";
import { newestAd, optedOut, routeCheckUnresolved, sendTarget, sendTargetUnavailable, stageOf, targetForChannel, verdictOf } from "./stage.js";
import { contactKeys, sendContactKey, type OutreachStore } from "./store.js";

/** The owner's sequence: follow-up 1 three days after the first message, follow-up 2 four days after follow-up 1. */
export const GAP_DAYS: Record<1 | 2, number> = { 1: 3, 2: 4 };
export const STEP_NAMES = ["the first message", "follow-up 1", "follow-up 2"] as const;

export const DAILY = { name: "DAILY", standard: 5, min: 1, max: 20 } as const;
const TEMPLATES = "TEMPLATES";

/**
 * Derived bidirectional first-message linkage: keeps one authoritative step-0 send in storage and derives
 * linked send state for any non-test, non-merged sibling brand that shares the exact destination sent to
 * (or any contact key for legacy sends without a saved destination).
 */
export function linkedFirstSends(files: readonly ProspectFile[]): Map<string, OutreachSend> {
  const active = files.filter((file) => !file.profile.test && !file.profile.mergedInto);
  const byId = new Map(active.map((file) => [file.profile.id, file]));
  const byKey = new Map<string, ProspectFile[]>();
  for (const file of active) {
    for (const key of contactKeys(file.profile)) {
      const list = byKey.get(key);
      if (list) list.push(file);
      else byKey.set(key, [file]);
    }
  }
  const linked = new Map<string, OutreachSend>();
  const origins: { origin: ProspectFile; first: OutreachSend; derived: OutreachSend }[] = [];
  for (const origin of active) {
    const first = origin.sends.find((send) => send.step === 0 && !send.linkedFrom);
    if (!first) continue;
    origins.push({ origin, first, derived: { ...first, linkedFrom: origin.profile.id, linkedBrand: origin.profile.brand } });
  }
  origins.sort((a, b) => a.first.at.localeCompare(b.first.at));
  const assign = (peer: ProspectFile, origin: ProspectFile, derived: OutreachSend) => {
    if (peer.profile.id === origin.profile.id) return;
    if (peer.sends.some((send) => send.step === 0 && !send.linkedFrom)) return;
    if (!linked.has(peer.profile.id)) linked.set(peer.profile.id, derived);
  };
  // Pass 1: current contact matches always take precedence over historical `covered` matches.
  for (const { origin, first, derived } of origins) {
    const key = sendContactKey(first);
    const byContact = key ? byKey.get(key) ?? [] : contactKeys(origin.profile).flatMap((k) => byKey.get(k) ?? []);
    for (const peer of byContact) assign(peer, origin, derived);
  }
  // Pass 2: durable fallback for siblings whose contact changed after the first message went out.
  for (const { origin, first, derived } of origins) {
    for (const coveredId of first.covered ?? []) {
      const peer = byId.get(coveredId);
      if (peer) assign(peer, origin, derived);
    }
  }
  return linked;
}

/**
 * Hash index of the latest sibling reply timestamp for each origin prospect id.
 * Replaces O(P * E) scans inside `nextStep` with O(1) lookups.
 */
export function linkedReplyMaxAt(files: readonly ProspectFile[]): Map<string, string> {
  const maxAt = new Map<string, string>();
  for (const other of files) {
    if (other.profile.test || other.profile.mergedInto) continue;
    for (const event of other.events) {
      if (event.type !== "reply" || !event.linkedFrom || event.linkedFrom === other.profile.id) continue;
      const prev = maxAt.get(event.linkedFrom);
      if (prev === undefined || event.at > prev) maxAt.set(event.linkedFrom, event.at);
    }
  }
  return maxAt;
}

/** The next message of a contacted prospect and the day it is due, or nothing when the sequence is over. */
export function nextStep(
  file: ProspectFile,
  files?: readonly ProspectFile[],
  linkedReplies?: ReadonlyMap<string, string>,
): { step: 1 | 2; due: string } | undefined {
  if (file.events.some((event) => event.type === "reply")) return undefined;
  const sent = new Map(file.sends.map((send) => [send.step, send]));
  const first = sent.get(0);
  if (!first || first.linkedFrom) return undefined;
  if (!file.profile.test) {
    if (linkedReplies) {
      const latest = linkedReplies.get(file.profile.id);
      if (latest !== undefined && latest >= first.at) return undefined;
    } else if (files) {
      const peerReplied = files.some(
        (other) =>
          other.profile.id !== file.profile.id &&
          !other.profile.test &&
          !other.profile.mergedInto &&
          other.events.some((event) => event.type === "reply" && event.linkedFrom === file.profile.id && event.at >= first.at),
      );
      if (peerReplied) return undefined;
    }
  }
  const one = sent.get(1);
  if (!one) return { step: 1, due: dueDay(first.day, GAP_DAYS[1]) };
  return sent.has(2) ? undefined : { step: 2, due: dueDay(one.day, GAP_DAYS[2]) };
}

/**
 * For each prospect that shares a number or an address with one earlier in the list: that earlier one.
 * Only the first is offered a first message, so one person does not get it twice. A test prospect shares with nobody.
 */
export function sameContact(files: ProspectFile[]): Map<string, ProspectFile> {
  const first = new Map<string, ProspectFile>();
  const shared = new Map<string, ProspectFile>();
  for (const file of files) {
    if (file.profile.test || file.profile.mergedInto) continue;
    const keys = contactKeys(file.profile);
    const earlier = keys.map((key) => first.get(key)).find((found) => found !== undefined);
    if (earlier) shared.set(file.profile.id, earlier);
    for (const key of keys) if (!first.has(key)) first.set(key, file);
  }
  return shared;
}

/**
 * Bidirectional contact linkage: for every non-test, non-merged prospect that shares any contact key with
 * another prospect, returns all sibling prospects in list order.
 */
export function sameContactPeers(files: ProspectFile[]): Map<string, ProspectFile[]> {
  const byKey = new Map<string, ProspectFile[]>();
  const active = files.filter((file) => !file.profile.test && !file.profile.mergedInto);
  for (const file of active) {
    for (const key of contactKeys(file.profile)) {
      const list = byKey.get(key);
      if (list) list.push(file);
      else byKey.set(key, [file]);
    }
  }
  const peers = new Map<string, ProspectFile[]>();
  for (const file of active) {
    const seen = new Set<string>([file.profile.id]);
    const list: ProspectFile[] = [];
    for (const key of contactKeys(file.profile)) {
      for (const other of byKey.get(key) ?? []) {
        if (seen.has(other.profile.id)) continue;
        seen.add(other.profile.id);
        list.push(other);
      }
    }
    if (list.length > 0) peers.set(file.profile.id, list.sort((a, b) => a.profile.n - b.profile.n));
  }
  return peers;
}

export const chosen = (file: ProspectFile): boolean => file.events.some((event) => event.type === "chosen");

/** What the owner does by hand and records here. The server refuses what his rules do not allow. */
export class OutreachSequence {
  constructor(
    private readonly store: OutreachStore,
    private readonly now: () => Date,
  ) {}

  async daily(): Promise<number> {
    return (await this.store.setting<number>(DAILY.name)) ?? DAILY.standard;
  }

  async setDaily(n: number): Promise<number> {
    if (!Number.isInteger(n) || n < DAILY.min || n > DAILY.max) throw new Refusal(`The daily number of first messages is a whole number from ${DAILY.min} to ${DAILY.max}.`);
    await this.store.saveSetting(DAILY.name, n);
    return n;
  }

  async templates(): Promise<OutreachTemplates | undefined> {
    return this.store.setting<OutreachTemplates>(TEMPLATES);
  }

  /** The owner's own change to his messages. A message that was sent keeps the text it was sent with. */
  async saveTemplates(steps: OutreachTemplates["steps"], options: { onlyFirst?: boolean } = {}): Promise<OutreachTemplates | undefined> {
    const saved: OutreachTemplates = { steps: steps.map((step, index) => checkTemplate(step, STEP_NAMES[index]!)) as OutreachTemplates["steps"], savedAt: this.now().toISOString() };
    const written = await this.store.saveSetting(TEMPLATES, saved, options.onlyFirst ? { ifNotExists: true } : {});
    return written ? saved : undefined;
  }

  private async file(id: string): Promise<{ file: ProspectFile; files: ProspectFile[]; optOuts: Set<string> }> {
    const [files, optOuts] = await Promise.all([this.store.all(), this.store.optOuts()]);
    const file = files.find((entry) => entry.profile.id === id);
    if (!file) {
      await this.store.assertWritable(id);
      throw new Refusal(`There is no prospect ${id}.`);
    }
    return { file, files, optOuts };
  }

  /** Records a message the owner sent by hand: the day, the channel and the exact text. A second mark of the same step changes nothing. */
  async send(id: string, input: { step: OutreachStep; title: 0 | 1; to?: string | undefined; channel?: OutreachChannel | undefined }): Promise<{ send: OutreachSend; already: boolean }> {
    const { file, files, optOuts } = await this.file(id);
    const { step } = input;
    const before = file.sends.find((send) => send.step === step);
    if (step === 0 && optedOut(file, optOuts)) throw new Refusal("This contact opted out. No message to it is recorded, and none should be sent.");
    if (before?.linkedFrom) throw new Refusal(`This contact was already messaged via ${before.linkedBrand ?? before.linkedFrom}. One first message covers all linked brands.`);
    if (before) return { send: before, already: true };

    const target = sendTarget(file, optOuts);
    if (step === 0 && routeCheckUnresolved(file)) throw new Refusal("The best contact for this brand changed. Check it, then send.");
    const suppliedTo = input.to;
    const suppliedChannel = input.channel;
    let recordTarget = target;
    if ((suppliedTo !== undefined && suppliedTo !== target?.to) || (suppliedChannel !== undefined && suppliedChannel !== target?.channel)) {
      let earlierTarget: typeof target = undefined;
      if (step > 0 && suppliedTo !== undefined && suppliedChannel !== undefined) {
        if (file.sends.some((send) => send.channel === suppliedChannel && send.to === suppliedTo)) {
          earlierTarget = { channel: suppliedChannel, to: suppliedTo, direct: false };
        }
      }
      if (!earlierTarget || sendTargetUnavailable(file, earlierTarget, optOuts)) {
        throw new Refusal("The contact for this brand changed. Reload the page and check it before marking.");
      }
      recordTarget = earlierTarget;
    }
    const day = singaporeDay(this.now());
    const linked = !file.profile.test ? linkedFirstSends(files).get(id) : undefined;
    const stage = stageOf(file, optOuts, linked);
    if (step === 0) {
      if (linked) throw new Refusal(`This contact was already messaged via ${linked.linkedBrand ?? linked.linkedFrom}. One first message covers all linked brands.`);
      if (stage !== "ready") throw new Refusal(`The first message goes only to a brand whose ad you said yes to. This one is at "${stage}".`);
      const earlier = sameContact(files).get(id);
      if (earlier && !chosen(file)) throw new Refusal(`This brand has the same contact as ${earlier.profile.brand}. Choose it first if you want to send to it too.`);
    } else {
      if (stage !== "contacted") throw new Refusal(`A follow-up goes only to a brand that got the first message and has not replied. This one is at "${stage}".`);
      const next = nextStep(file, files);
      if (next?.step !== step) throw new Refusal(next ? `The next message of this brand is ${STEP_NAMES[next.step]}.` : "This brand has had its last message.");
      if (next.due > day) throw new Refusal(`${STEP_NAMES[step]} of this brand is due on ${next.due}.`);
    }
    const templates = await this.templates();
    if (!templates) throw new Refusal("The message text is not loaded yet.");
    if (!recordTarget) throw new Refusal("This brand has no checked number or address.");
    const { channel } = recordTarget;
    let covered: string[] = [];
    let targetKey: string | undefined;
    if (step === 0 && !file.profile.test) {
      targetKey = sendContactKey({ channel, to: recordTarget.to });
      if (targetKey) {
        const sentPeer = files.find(
          (other) =>
            other.profile.id !== id &&
            !other.profile.test &&
            !other.profile.mergedInto &&
            other.sends.some((entry) => entry.step === 0 && !entry.linkedFrom && sendContactKey(entry) === targetKey),
        );
        if (sentPeer) throw new Refusal(`This contact was already messaged via ${sentPeer.profile.brand}. One first message covers all linked brands.`);
        covered = files
          .filter(
            (other) =>
              other.profile.id !== id &&
              !other.profile.test &&
              !other.profile.mergedInto &&
              !other.sends.some((entry) => entry.step === 0 && !entry.linkedFrom) &&
              contactKeys(other.profile).includes(targetKey!),
          )
          .map((other) => other.profile.id);
      }
    }
    const counted = step === 0 && !file.profile.test;
    // The place in the day's count is taken first, so two marks at once cannot pass the day's number.
    if (counted) {
      const daily = await this.daily();
      if (!(await this.store.takePlace(day, daily))) throw new Refusal(`Today's ${daily} first messages are sent. More can go tomorrow, or raise the daily number.`);
    }
    // Atomically claim the contact across all linked brands before writing the send, so concurrent marks on two linked brands cannot both go through.
    let contactClaimed = false;
    if (counted && targetKey) {
      contactClaimed = await this.store.claimContactFirst(targetKey, id, day);
      if (!contactClaimed) {
        await this.store.givePlace(day);
        const current = (await this.file(id)).file.sends.find((entry) => entry.step === step);
        if (current) return { send: current, already: true };
        throw new Refusal("This contact was already messaged via another linked brand. One first message covers all linked brands.");
      }
    }
    const send: OutreachSend = {
      step,
      day,
      channel,
      to: recordTarget.to,
      ...(covered.length > 0 ? { covered } : {}),
      ...fill(templates.steps[step], file.profile.brand, input.title),
      at: this.now().toISOString(),
    };
    let put = false;
    try {
      put = await this.store.putSend(id, send);
    } finally {
      // The mark was not saved, or another mark of the same step came first: this one gives its place and contact claim back.
      if (!put && contactClaimed && targetKey) await this.store.releaseContactFirst(targetKey, id, day);
      if (!put && counted) await this.store.givePlace(day);
    }
    if (put) return { send, already: false };
    const saved = (await this.file(id)).file.sends.find((entry) => entry.step === step);
    return { send: saved ?? send, already: true };
  }

  /** Takes a mark back on the day it was made. Only the newest step can be taken back. */
  async takeBack(id: string, step: OutreachStep): Promise<void> {
    const { file, files, optOuts } = await this.file(id);
    const send = file.sends.find((entry) => entry.step === step);
    if (!send) {
      const linked = step === 0 && !file.profile.test ? linkedFirstSends(files).get(id) : undefined;
      if (linked) throw new Refusal(`This first message was sent via ${linked.linkedBrand ?? linked.linkedFrom}. Take it back on that brand's page instead.`);
      throw new Refusal(`${STEP_NAMES[step]} of this brand is not marked as sent.`);
    }
    if (send.linkedFrom) throw new Refusal(`This first message was sent via ${send.linkedBrand ?? send.linkedFrom}. Take it back on that brand's page instead.`);
    if (file.sends.some((entry) => entry.step > step)) throw new Refusal("A later message of this brand is marked as sent. Take that one back first.");
    const day = singaporeDay(this.now());
    if (send.day !== day || !(await this.store.deleteSend(id, step, day))) throw new Refusal(`A mark can be taken back on its own day only. This one is of ${send.day}.`);
    // The place and contact claim go back before the note of it is written: the mark is gone, so the day must not count it.
    if (step === 0 && !file.profile.test) {
      const targetKey = sendContactKey(send);
      if (targetKey) await this.store.releaseContactFirst(targetKey, id, day);
      await this.store.givePlace(day);
    }
    const current = sendTarget(file, optOuts);
    const recheck = step === 0 && (send.channel !== current?.channel || send.to !== current?.to);
    await this.store.addEvent(id, { type: "unsent", step, ...(recheck ? { recheck: true as const } : {}) }, "owner");
  }

  /** A reply the owner got. "no" is an opt-out, at once and for good. */
  async reply(id: string, input: { reply: "more" | "no" | "other"; text?: string | undefined }): Promise<OutreachEvent> {
    const { file, files } = await this.file(id);
    const ownFirst = file.sends.some((send) => send.step === 0 && !send.linkedFrom);
    const linked = !ownFirst && !file.profile.test ? linkedFirstSends(files).get(id) : undefined;
    if (!ownFirst && !linked) throw new Refusal("A reply is logged for a brand that got the first message.");
    const event = await this.store.addEvent(
      id,
      { type: "reply", reply: input.reply, ...(input.text ? { text: input.text } : {}), ...(linked?.linkedFrom ? { linkedFrom: linked.linkedFrom } : {}) },
      "owner",
    );
    if (input.reply === "no") await this.optOut(id);
    return event;
  }

  /** Final, and kept for the contact: every brand with that number or that address leaves every list. */
  async optOut(id: string): Promise<void> {
    const { file, files } = await this.file(id);
    const { profile } = file;
    // The reply can't say which message drew it, so every address this brand was messaged at is closed.
    // The contact's own register is written first: if the second write fails, every brand with the contact is off the lists already, and a second try finishes it.
    // A test prospect's opt-out stays on the test prospect, so a test can neither block nor free a real contact.
    if (!profile.test) {
      const linked = linkedFirstSends(files).get(id);
      await this.store.addOptOut(profile, linked ? [...file.sends, linked] : file.sends);
    }
    await this.store.addEvent(id, { type: "optout" }, "owner");
  }

  /** The owner's yes or no to an ad. Only his yes puts the brand in the sending queue. */
  async verdict(id: string, input: { ad: number; yes: boolean; ownerSaid?: string | undefined }): Promise<OutreachEvent> {
    const { file } = await this.file(id);
    const ad = file.ads.find((entry) => entry.n === input.ad);
    if (!ad) throw new Refusal(`This brand has no ad ${input.ad}.`);
    if (ad.n !== newestAd(file)?.n) throw new Refusal("Only the newest ad of a brand waits for a yes or a no.");
    const said = verdictOf(file, ad);
    // The final of his own pick has his yes from the pick. He can still say no to it once he has seen it, and then chooses among the drafts again.
    const ownPick = ad.picked === true && said?.type === "ad_yes" && !file.events.some((event) => event.id === said.id);
    if (said && !(ownPick && !input.yes)) throw new Refusal("This ad has its yes or no already.");
    if (input.yes) return this.store.addEvent(id, { type: "ad_yes", ad: ad.n }, "owner");
    if (ownPick) {
      if (file.sends.some((send) => send.at >= ad.at)) throw new Refusal("A message went out after this ad was attached. Pick another draft for the next message instead.");
      return this.store.addEvent(id, { type: "ad_no", ad: ad.n, ownerSaid: input.ownerSaid ?? "Not this after all." }, "owner");
    }
    if (!input.ownerSaid) throw new Refusal("A no needs your words: the next ad is made from them.");
    return this.store.addEvent(id, { type: "ad_no", ad: ad.n, ownerSaid: input.ownerSaid }, "owner");
  }

  async answered(id: string): Promise<OutreachEvent> {
    await this.store.get(id);
    return this.store.addEvent(id, { type: "answered" }, "owner");
  }

  async note(id: string, text: string): Promise<OutreachEvent> {
    await this.store.get(id);
    return this.store.addEvent(id, { type: "note", text }, "owner");
  }

  async setStage(id: string, stage: "in_talks" | "client" | "lost" | "parked" | "auto", reason?: string): Promise<OutreachEvent> {
    await this.store.get(id);
    return this.store.addEvent(id, { type: "stage", stage, ...(reason ? { reason } : {}) }, "owner");
  }

  async setChannel(id: string, channel: OutreachChannel): Promise<OutreachEvent> {
    await this.store.get(id);
    const file = (await this.store.all()).find((entry) => entry.profile.id === id);
    if (!file || !targetForChannel(file, channel)) {
      throw new Refusal(
        channel === "whatsapp"
          ? "This brand has no WhatsApp number."
          : channel === "instagram"
            ? "This brand has no Instagram handle."
            : "This brand has no verified address.",
      );
    }
    return this.store.addEvent(id, { type: "channel", channel }, "owner");
  }

  async confirmRoute(id: string): Promise<OutreachEvent> {
    const { file, optOuts } = await this.file(id);
    if (!routeCheckUnresolved(file)) throw new Refusal("There is no changed contact waiting for confirmation.");
    if (!sendTarget(file, optOuts)) throw new Refusal("There is no contact to confirm yet.");
    return this.store.addEvent(id, { type: "route", choice: "confirmed" }, "owner");
  }

  /** The owner chooses to send to a brand that shares its contact with an earlier one. */
  async choose(id: string): Promise<OutreachEvent> {
    await this.store.get(id);
    return this.store.addEvent(id, { type: "chosen" }, "owner");
  }

  async setKind(id: string, kind: "product" | "service", by: OutreachEvent["by"]): Promise<OutreachEvent> {
    await this.store.get(id);
    return this.store.addEvent(id, { type: "kind", kind }, by);
  }
}
