import type { OutreachAd, OutreachAdView, OutreachSend, OutreachStep, OutreachTemplates, ProspectFile, ProspectRow, TodayLine, TodayPage } from "@a11-wild/shared";
import { isSendingDay, nextSendingDay, singaporeDay } from "./days.js";
import { messagesFor } from "./messages.js";
import { chosen, linkedFirstSends, linkedReplyMaxAt, nextStep, sameContact, type OutreachSequence } from "./sequence.js";
import { adWaits, approvedAd, candidatesWait, channelOf, newestAd, owedAnswer, routeCheckUnresolved, sendTarget, sendTargetUnavailable, stageOf, verdictOf } from "./stage.js";
import type { OutreachStore } from "./store.js";
import type { Pictures } from "../pictures/store.js";

/** A prospect as a line of a list: no number and no address. */
const utcDay = (day: string): number => {
  const [year, month, date] = day.split("-").map(Number);
  return Date.UTC(year!, month! - 1, date!);
};

const staleDaysOf = (newestAd: string | undefined, todayMs: number): number | undefined =>
  newestAd ? Math.max(0, Math.floor((todayMs - utcDay(newestAd)) / 86_400_000)) : undefined;

export function rowOf(
  file: ProspectFile,
  optOuts: ReadonlySet<string>,
  shared: ReadonlyMap<string, ProspectFile>,
  now = new Date(),
  linked: ReadonlyMap<string, OutreachSend> = new Map(),
  files?: readonly ProspectFile[],
  linkedReplies?: ReadonlyMap<string, string>,
): ProspectRow {
  const { profile } = file;
  const linkedSend = linked.get(profile.id);
  const stage = stageOf(file, optOuts, linkedSend);
  const channel = channelOf(file);
  const target = sendTarget(file);
  const openTarget = target && !sendTargetUnavailable(file, target, optOuts) ? target : undefined;
  const staleDays = staleDaysOf(profile.newestAd, utcDay(singaporeDay(now)));
  const next = stage === "contacted" && !linkedSend ? nextStep(file, files, linkedReplies) : undefined;
  const earlier = shared.get(profile.id);
  return {
    id: profile.id,
    n: profile.n,
    brand: profile.brand,
    sector: profile.sector,
    liveAds: profile.liveAds,
    tier: profile.tier,
    stage,
    ...(channel ? { channel } : {}),
    ...(stage !== "opted_out" && openTarget?.direct && openTarget.person ? { person: openTarget.person } : {}),
    ...(staleDays !== undefined ? { staleDays } : {}),
    flags: {
      duplicate: profile.flags?.some((flag) => flag.kind === "duplicate") ?? false,
      blocked: profile.flags?.some((flag) => flag.kind === "blocked") ?? false,
      check: routeCheckUnresolved(file),
    },
    adWaits: adWaits(file) && stage !== "opted_out",
    ...(next ? { next } : {}),
    ...(earlier && !chosen(file) ? { sameContactAs: earlier.profile.brand } : {}),
    ...(profile.test ? { test: true as const } : {}),
  };
}

/** The two links of a picture: one to look at, one to save as a file. */
export type AdLinks = Pick<Pictures, "viewUrl" | "downloadUrl">;

export async function adView(file: ProspectFile, ad: OutreachAd, pictures: AdLinks): Promise<OutreachAdView> {
  const verdict = verdictOf(file, ad)?.type;
  const name = `${file.profile.brand}-ad-${ad.n}.${ad.key.split(".").at(-1) ?? "png"}`;
  const [viewUrl, downloadUrl] = await Promise.all([pictures.viewUrl(ad.key), pictures.downloadUrl(ad.key, name)]);
  return { ...ad, viewUrl, downloadUrl, ...(verdict ? { verdict: verdict === "ad_yes" ? ("yes" as const) : ("no" as const) } : {}) };
}

/** The prospects that wait for the owner today, before any picture link is made for them. */
export interface TodayLists {
  day: string;
  daily: number;
  firstsSent: number;
  templates: OutreachTemplates | undefined;
  optOuts: ReadonlySet<string>;
  shared: ReadonlyMap<string, ProspectFile>;
  linked: ReadonlyMap<string, OutreachSend>;
  linkedReplies: ReadonlyMap<string, string>;
  /** The answer that has waited longest is first. */
  owed: { file: ProspectFile; reply: { text?: string; at: string } }[];
  followUps: { file: ProspectFile; step: OutreachStep }[];
  firsts: ProspectFile[];
  /** Ready brands that can actually be sent today: real brands up to the remaining daily allowance plus any test brands. */
  actionableFirsts: number;
  adsWaiting: ProspectFile[];
  /** The brands whose drafts wait for the owner's pick, with how many he can pick from. */
  picks: { file: ProspectFile; drafts: number }[];
  contacted: ProspectFile[];
  lost: ProspectFile[];
}

/**
 * Which prospects wait for the owner today. The Today page and the count on the start page both read this, so they cannot disagree.
 * The weekdays are the plan, and a follow-up is due on one. The lists are the same on every day: the owner sends when he chooses.
 */
export async function todayLists(deps: { store: OutreachStore; sequence: OutreachSequence; now: () => Date }): Promise<TodayLists> {
  const { store, sequence } = deps;
  const now = deps.now();
  const day = singaporeDay(now);
  const [files, optOuts, daily, firstsSent, templates] = await Promise.all([store.all(), store.optOuts(), sequence.daily(), store.placesTaken(day), sequence.templates()]);
  const shared = sameContact(files);
  const linked = linkedFirstSends(files);
  const linkedReplies = linkedReplyMaxAt(files);
  const lists: TodayLists = { day, daily, firstsSent, templates, optOuts, shared, linked, linkedReplies, owed: [], followUps: [], firsts: [], actionableFirsts: 0, adsWaiting: [], picks: [], contacted: [], lost: [] };
  const firstCandidates: ProspectFile[] = [];

  for (const file of files) {
    const linkedSend = linked.get(file.profile.id);
    const stage = stageOf(file, optOuts, linkedSend);
    if (stage === "opted_out") continue;
    const reply = owedAnswer(file);
    if (reply && (stage === "replied" || stage === "in_talks")) lists.owed.push({ file, reply: { ...(reply.text ? { text: reply.text } : {}), at: reply.at } });
    if (adWaits(file) && stage !== "lost" && stage !== "parked") lists.adsWaiting.push(file);
    const shown = candidatesWait(file);
    if (shown && stage !== "lost" && stage !== "parked") lists.picks.push({ file, drafts: shown.drafts });
    if (stage === "contacted") {
      lists.contacted.push(file);
      if (!linkedSend) {
        const next = nextStep(file, undefined, linkedReplies);
        if (next && next.due <= day) lists.followUps.push({ file, step: next.step });
      }
    }
    if (stage === "lost") lists.lost.push(file);
    if (stage === "ready") {
      // A test prospect takes no place of the day. A brand that shares its contact waits for the owner's choice.
      if (shared.has(file.profile.id) && !chosen(file)) continue;
      firstCandidates.push(file);
    }
  }
  lists.owed.sort((a, b) => a.reply.at.localeCompare(b.reply.at));
  const todayMs = utcDay(day);
  const sortedFirsts = firstCandidates
    .map((file) => ({
      file,
      isTest: Number(file.profile.test),
      stale: Number((staleDaysOf(file.profile.newestAd, todayMs) ?? 0) >= 30),
      n: file.profile.n,
    }))
    .sort((a, b) => a.isTest - b.isTest || b.stale - a.stale || a.n - b.n);
  let places = Math.max(0, daily - firstsSent);
  for (const { file } of sortedFirsts) {
    lists.firsts.push(file);
    if (file.profile.test) lists.actionableFirsts += 1;
    else if (places > 0) {
      places -= 1;
      lists.actionableFirsts += 1;
    }
  }
  return lists;
}

/** What the owner does today, in his order: answers that are owed, follow-ups that are due, new first messages, and ads that wait for his look. */
export async function todayPage(deps: { store: OutreachStore; sequence: OutreachSequence; pictures: AdLinks; now: () => Date }): Promise<TodayPage> {
  const { pictures } = deps;
  const now = deps.now();
  const { day, daily, firstsSent, templates, optOuts, shared, linked, linkedReplies, owed, followUps, firsts, adsWaiting, picks, contacted, lost } = await todayLists(deps);

  const line = async (file: ProspectFile, step: OutreachStep | undefined, ad: OutreachAd | undefined, extra: Partial<TodayLine> = {}): Promise<TodayLine> => {
    const routeCheck = routeCheckUnresolved(file);
    const checkTarget = routeCheck ? sendTarget(file, optOuts) : undefined;
    const routeCheckTo = checkTarget && !sendTargetUnavailable(file, checkTarget, optOuts) ? checkTarget : undefined;
    const currentTarget = (step !== undefined && templates !== undefined) || routeCheck ? sendTarget(file, optOuts) : undefined;
    const target = currentTarget;
    const sendTo = target && !sendTargetUnavailable(file, target, optOuts) ? target : undefined;
    return {
      prospect: rowOf(file, optOuts, shared, now),
      ...(ad ? { ad: await adView(file, ad, pictures) } : {}),
      ...(step !== undefined ? { step } : {}),
      ...(step !== undefined && templates ? { messages: messagesFor(templates.steps[step], file.profile, sendTo) } : {}),
      ...(sendTo ? { sendTo } : {}),
      ...(routeCheckTo ? { routeCheckTo } : {}),
      ...(routeCheck ? { routeCheck: true } : {}),
      ...(file.profile.flags?.length ? { flags: file.profile.flags } : {}),
      ...extra,
    };
  };

  const [owedLines, followUpLines, firstLines, waitingLines, pickLines] = await Promise.all([
    Promise.all(owed.map(({ file, reply }) => line(file, undefined, approvedAd(file), { reply }))),
    Promise.all(followUps.map(({ file, step }) => line(file, step, approvedAd(file)))),
    Promise.all(firsts.map((file) => line(file, 0, approvedAd(file)))),
    Promise.all(adsWaiting.map((file) => line(file, undefined, newestAd(file)))),
    Promise.all(picks.map(({ file, drafts }) => line(file, undefined, undefined, { drafts }))),
  ]);
  return {
    day,
    sendingDay: isSendingDay(day),
    nextSendingDay: nextSendingDay(day),
    daily,
    firstsSent,
    templates: templates !== undefined,
    owed: owedLines,
    followUps: followUpLines,
    firsts: firstLines,
    adsWaiting: waitingLines,
    picks: pickLines,
    contacted: contacted.map((file) => rowOf(file, optOuts, shared, now, linked, undefined, linkedReplies)),
    lost: lost.map((file) => rowOf(file, optOuts, shared, now, linked, undefined, linkedReplies)),
  };
}
