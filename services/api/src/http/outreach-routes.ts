import type { OutreachAd, OutreachChannel, OutreachStep, ProspectContact, ProspectFile, ProspectPage, ProspectRoute, ProspectsPage, TemplatesPage } from "@a11-wild/shared";
import type { Hono, MiddlewareHandler } from "hono";
import { z } from "zod";
import type { Deps } from "../app.js";
import { log } from "../log.js";
import { Refusal } from "../mcp/registry.js";
import { singaporeDay } from "../outreach/days.js";
import { makeTestProspect } from "../outreach/load.js";
import { BRAND, mailLink, messagesFor, profileLink } from "../outreach/messages.js";
import { filtered, filterOf, numbersOf } from "../outreach/numbers.js";
import { DAILY, linkedFirstSends, linkedReplyMaxAt, nextStep, sameContact, sameContactPeers } from "../outreach/sequence.js";
import { blockedValues, instagramHandle, isInstagramClosed, scrubInstagramText, scrubRouteInstagram, textShowsClosedInstagram } from "../outreach/blocked.js";
import { approvedAd, owedAnswer, optedOut, routeCheckUnresolved, sendTarget, sendTargetUnavailable, sellsOf, stageOf, targetForChannel } from "../outreach/stage.js";
import { adView, rowOf, todayPage } from "../outreach/today.js";
import { labelShowsClosed, routeOf } from "../outreach/routes.js";
import { contactKeys } from "../outreach/store.js";
import { requireOwner, type SessionEnv } from "./guards.js";

const STEP = z.union([z.literal(0), z.literal(1), z.literal(2)]);
const TEXT = z.string().trim().min(1).max(2000);
const NONE = z.strictObject({});
const TEMPLATE = z.strictObject({ titles: z.tuple([z.string().max(200), z.string().max(200)]), body: z.string().max(4000) });

/** The bodies of the owner's writes. Each is strict: an unknown field is refused. */
const BODY = {
  ad: z.strictObject({ ad: z.number().int().min(1).max(99), yes: z.boolean(), ownerSaid: TEXT.optional() }),
  sent: z.strictObject({
    step: STEP,
    title: z.union([z.literal(0), z.literal(1)]),
    channel: z.enum(["whatsapp", "email", "instagram"]).optional(),
    to: z.string().min(1).max(254).optional(),
  }),
  unsent: z.strictObject({ step: STEP }),
  reply: z.strictObject({ reply: z.enum(["more", "no", "other"]), text: TEXT.optional() }),
  answered: NONE,
  optout: NONE,
  stage: z.strictObject({ stage: z.enum(["in_talks", "client", "lost", "parked", "auto"]), reason: z.string().trim().min(1).max(500).optional() }),
  note: z.strictObject({ text: TEXT }),
  channel: z.strictObject({ channel: z.enum(["whatsapp", "email", "instagram"]) }),
  route: NONE,
  kind: z.strictObject({ kind: z.enum(["product", "service"]) }),
  choose: NONE,
  remove: NONE,
} as const;
/** The owner's choice among the drafts of a brand. */
const CHOICE = {
  pick: z.strictObject({ imageId: z.string().min(1).max(64) }),
  none: z.strictObject({ ownerSaid: TEXT }),
  words: z.strictObject({ imageId: z.string().min(1).max(64), ownerSaid: TEXT }),
} as const;
const TEMPLATES = z.strictObject({ steps: z.tuple([TEMPLATE, TEMPLATE, TEMPLATE]) });
const DAILY_BODY = z.strictObject({ daily: z.number().int() });
const PICTURE = z.strictObject({ type: z.string().max(40), bytes: z.number().int() });
const TEST = z.strictObject({ whatsapp: z.string().max(40).optional(), email: z.string().max(254).optional() });

/** The picture of a test prospect's ad: a small grey block. One file, written again each time, so a test leaves nothing new behind. */
const TEST_AD = { key: "outreach/test-ad.png", png: "iVBORw0KGgoAAAANSUhEUgAAAAQAAAAFCAIAAADtz9qMAAAAEUlEQVR42mO4efMKHDGQwQEAaTsyeReyIfkAAAAASUVORK5CYII=" } as const;

/**
 * The owner's outreach pages. Every route, read or write, needs a dashboard session in the owner's role; a write also needs the dashboard's own origin.
 * These routes hold contacts of people, so no MCP token opens them: only the session cookie does.
 */
export function outreachRoutes(
  routes: Hono<SessionEnv>,
  deps: Deps,
  session: MiddlewareHandler<SessionEnv>,
  ownerWrite: readonly [MiddlewareHandler<SessionEnv>, MiddlewareHandler, MiddlewareHandler<SessionEnv>],
): void {
  const { store, sequence, picture, picks } = deps.studio.outreach;
  const ownerRead = [session, requireOwner] as const;
  const numberKey = (value: string) => {
    const digits = value.replace(/\D/g, "");
    return `W#${digits.length === 8 ? `65${digits}` : digits}`;
  };
  const routeOpen = (route: Pick<ProspectRoute, "channel" | "to"> | undefined, closed: ReadonlySet<string>) => {
    if (!route) return false;
    if (route.channel === "instagram") return !isInstagramClosed(route.to, closed);
    if (route.channel === "facebook") return !closed.has(`F#${route.to.toLowerCase()}`) && !textShowsClosedInstagram(route.to, closed);
    const key =
      route.channel === "email"
        ? `E#${route.to.toLowerCase()}`
        : numberKey(route.to);
    return !closed.has(key);
  };
  const refused = (error: unknown) => {
    if (error instanceof Refusal) return { error: "refused", message: error.message };
    throw error;
  };

  const contactOf = (file: ProspectFile, optOuts: ReadonlySet<string>, closed: ReadonlySet<string>): ProspectContact => {
    const { profile } = file;
    const blocked = blockedValues(profile.flags ?? []);
    const hidden = blocked.instagram.size > 0 ? new Set([...closed, ...blocked.instagram]) : closed;
    const link = (href: string | undefined) => (href ? { href } : {});
    const openNumber = (value: string | undefined) => Boolean(value && !closed.has(numberKey(value)));
    const openEmail = (value: string | undefined) => Boolean(value && !closed.has(`E#${value.toLowerCase()}`));
    const openInstagram = (value: string | undefined) => Boolean(value && !isInstagramClosed(value, hidden));
    const openRouteLabel = (value: string | undefined, instagramClosed: ReadonlySet<string> = hidden) => {
      const route = routeOf(value);
      const emails = value?.match(/[^\s<>()[\]"',;:|@]+@[^\s<>()[\]"',;:|\x2f@]+\.[a-z]{2,}/gi) ?? [];
      return (!route || routeOpen(route, hidden)) && emails.every(openEmail) && !labelShowsClosed(value, closed) && (!value || !textShowsClosedInstagram(value, instagramClosed));
    };
    const cleanOpenRoute = (route: ProspectRoute | undefined): ProspectRoute | undefined => {
      if (!route || !routeOpen(route, hidden)) return undefined;
      const scrubbed = route.channel === "instagram" || route.channel === "facebook" ? route : scrubRouteInstagram(route, blocked.instagram);
      return openRouteLabel(scrubbed.label, closed) ? scrubbed : undefined;
    };
    if (optedOut(file, optOuts)) return { whatsapp: [] };
    const target = sendTarget(file, optOuts);
    const rawSendTo = target && !sendTargetUnavailable(file, target, optOuts) && routeOpen(target, closed) ? target : undefined;
    const channels = (["whatsapp", "email", "instagram"] as const).filter((channel): channel is OutreachChannel => {
      const candidate = targetForChannel(file, channel);
      return Boolean(candidate && !sendTargetUnavailable(file, candidate, optOuts) && routeOpen(candidate, closed));
    });
    const openRoutes = [cleanOpenRoute(profile.route), cleanOpenRoute(profile.second)].filter((route): route is ProspectRoute => Boolean(route));
    const normalizeHost = (value: string): string =>
      value.toLowerCase().replace(/\bhttps?:\/\/(?:www\.|m\.|mbasic\.)?/g, "").replace(/\b(?:www\.|m\.|mbasic\.)(?=[a-z0-9-]+\.)/g, "");
    const textShowsClosedFacebook = (text: string, closedSet: ReadonlySet<string>): boolean => {
      const lower = normalizeHost(text);
      for (const key of closedSet) {
        if (!key.startsWith("F#")) continue;
        const target = normalizeHost(key.slice(2)).replace(/\/+$/, "");
        if (target.length < 2) continue;
        let pos = lower.indexOf(target);
        while (pos !== -1) {
          const before = pos > 0 ? lower[pos - 1]! : "";
          const end = pos + target.length;
          const after = end < lower.length ? lower[end]! : "";
          const afterNext = end + 1 < lower.length ? lower[end + 1]! : "";
          const beforeOk = !/[a-z0-9._-]/i.test(before);
          const afterOk = !/[a-z0-9_-]/i.test(after) && !(after === "." && /[a-z0-9]/i.test(afterNext));
          if (beforeOk && afterOk) return true;
          pos = lower.indexOf(target, pos + 1);
        }
      }
      return false;
    };
    const cleanNote = (note: string | undefined): string | undefined => {
      if (!note) return undefined;
      const scrubbed = blocked.instagram.size > 0 ? scrubInstagramText(note, blocked.instagram) : note;
      return scrubbed && openRouteLabel(scrubbed, closed) && !textShowsClosedFacebook(scrubbed, closed) ? scrubbed : undefined;
    };
    const whatsappNoteFor = (number: string): string | undefined => cleanNote(profile.whatsappNotes?.[number]);
    const whatsappRouteNoteFor = (number: string): string | undefined => {
      for (const route of openRoutes) {
        if (route.channel !== "whatsapp" || !route.note || numberKey(route.to) !== numberKey(number)) continue;
        const cleaned = cleanNote(route.note);
        if (cleaned) return cleaned;
      }
      return undefined;
    };
    const noteForNumber = (number: string) => {
      const direct = whatsappNoteFor(number) ?? whatsappRouteNoteFor(number);
      if (direct) return direct;
      for (const route of openRoutes) {
        if (!route.note || numberKey(route.to) !== numberKey(number)) continue;
        const cleaned = cleanNote(route.note);
        if (cleaned) return cleaned;
      }
      return undefined;
    };
    const sendTo = (() => {
      if (!rawSendTo) return undefined;
      const ownNote = cleanNote(rawSendTo.note);
      const resolvedNote =
        rawSendTo.channel === "whatsapp"
          ? whatsappNoteFor(rawSendTo.to) ?? ownNote ?? whatsappRouteNoteFor(rawSendTo.to)
          : ownNote;
      const { note: _oldNote, ...rest } = rawSendTo;
      return { ...rest, ...(resolvedNote ? { note: resolvedNote } : {}) };
    })();
    const phoneKey = profile.phone ? numberKey(profile.phone) : undefined;
    const phoneNote =
      phoneKey && openNumber(profile.phone)
        ? openRoutes.find(
            (route) =>
              route.channel === "call" &&
              route.note &&
              numberKey(route.to) === phoneKey,
          )?.note
        : undefined;
    const second = cleanOpenRoute(profile.second);
    const secondHref =
      second?.channel === "whatsapp" && /^\d{10,15}$/.test(second.to)
        ? link(`https://wa.me/${second.to}`).href
        : second?.channel === "email"
          ? link(mailLink(second.to, "", "")?.split("?")[0]).href
          : second?.channel === "instagram"
            ? link(instagramHandle(second.to) ? profileLink("instagram", `@${instagramHandle(second.to)}`) : undefined).href
            : undefined;
    const dmCheck = { valid: "checked", risky: "risky", invalid: "invalid", unknown: "not checked" } as const;
    return {
      whatsapp: profile.whatsapp.filter(openNumber).map((number) => {
        const note = noteForNumber(number);
        return { number, ...link(/^\d{10,15}$/.test(number) ? `https://wa.me/${number}` : undefined), ...(note ? { note } : {}) };
      }),
      ...(openEmail(profile.email) && profile.email ? { email: { address: profile.email, ...link(mailLink(profile.email, "", "")?.split("?")[0]) } } : {}),
      ...(openNumber(profile.phone) && profile.phone ? { phone: profile.phone, ...(phoneNote ? { phoneNote } : {}) } : {}),
      ...(openInstagram(profile.instagram) && profile.instagram ? { instagram: { name: profile.instagram, ...link(profileLink("instagram", profile.instagram)) } } : {}),
      ...(profile.decisionMaker ? { decisionMaker: profile.decisionMaker } : {}),
      ...(profile.dmTitle ? { dmTitle: profile.dmTitle } : {}),
      ...(profile.linkedin ? { linkedin: { text: profile.linkedin, ...link(profileLink("linkedin", profile.linkedin)) } } : {}),
      ...(profile.bestRoute && openRouteLabel(profile.bestRoute) ? { bestRoute: profile.bestRoute } : {}),
      ...(profile.secondRoute && openRouteLabel(profile.secondRoute) ? { secondRoute: profile.secondRoute } : {}),
      ...(sendTo ? { sendTo } : {}),
      ...(channels.length > 0 ? { channels } : {}),
      others: {
        ...(second ? { second } : {}),
        ...(secondHref ? { secondHref } : {}),
        ...(openEmail(profile.dmEmail) && profile.dmEmail ? { dmEmail: { address: profile.dmEmail, check: dmCheck[profile.dmVerify ?? "unknown"] } } : {}),
        ...(openNumber(profile.dmPhone) && profile.dmPhone ? { dmPhone: profile.dmPhone } : {}),
        ...(openInstagram(profile.instagram) && profile.instagram ? { instagram: { name: profile.instagram, ...link(profileLink("instagram", profile.instagram)) } } : {}),
        ...(profile.linkedin ? { linkedin: { text: profile.linkedin, ...link(profileLink("linkedin", profile.linkedin)) } } : {}),
      },
    };
  };

  async function prospectPage(id: string): Promise<ProspectPage | undefined> {
    const day = singaporeDay(deps.now());
    const [files, optOuts, templates, daily, firstsSent] = await Promise.all([store.all(), store.optOuts(), sequence.templates(), sequence.daily(), store.placesTaken(day)]);
    const file = files.find((entry) => entry.profile.id === id);
    if (!file) return undefined;
    const linkedMap = linkedFirstSends(files);
    const linkedSend = linkedMap.get(file.profile.id);
    const stage = stageOf(file, optOuts, linkedSend);
    const sells = sellsOf(file);
    const reply = owedAnswer(file);
    // The message that can be sent now, on any day: the first one for a brand that is ready, or a follow-up that is due.
    const due = stage === "contacted" && !linkedSend ? nextStep(file, files) : undefined;
    const step: OutreachStep | undefined = stage === "ready" ? 0 : due && due.due <= day ? due.step : undefined;
    const ads = await Promise.all([...file.ads].sort((a, b) => b.n - a.n).map((ad: OutreachAd) => adView(file, ad, deps.pictures)));
    const candidates = await picks.view(file, optOuts);
    const closed = new Set(optOuts);
    for (const opted of files) if (!opted.profile.test && optedOut(opted, optOuts)) contactKeys(opted.profile).forEach((key) => closed.add(key));
    const check = stage !== "opted_out" && routeCheckUnresolved(file);
    const target = step === undefined ? undefined : sendTarget(file, optOuts);
    const messageTarget = target && !sendTargetUnavailable(file, target, optOuts) && routeOpen(target, closed) ? target : undefined;
    const sends = [...file.sends, ...(linkedSend && !file.sends.some((s) => s.step === 0) ? [linkedSend] : [])]
      .sort((a, b) => a.step - b.step)
      .map((send) => {
        if (stage !== "opted_out" && (!send.to || routeOpen({ channel: send.channel, to: send.to }, closed))) return send;
        const { to: _to, ...withoutTarget } = send;
        return withoutTarget;
    });
    const message =
      step !== undefined && templates && approvedAd(file)
        ? { step, ...(messageTarget ? { channel: messageTarget.channel } : {}), messages: messagesFor(templates.steps[step], file.profile, messageTarget) }
        : undefined;
    const pitchOpen = (value: string | undefined) => {
      if (!value || stage === "opted_out") return false;
      const emails = value.match(/[^\s<>()[\]"',;:|@]+@[^\s<>()[\]"',;:|\x2f@]+\.[a-z]{2,}/gi) ?? [];
      return emails.every((address) => !closed.has(`E#${address.toLowerCase()}`)) && !labelShowsClosed(value, closed) && !textShowsClosedInstagram(value, closed);
    };
    const linkedBrands =
      stage === "opted_out"
        ? []
        : (sameContactPeers(files).get(file.profile.id) ?? []).map((peer) => ({
            id: peer.profile.id,
            brand: peer.profile.brand,
            contacted: peer.sends.some((entry) => entry.step === 0) || linkedMap.has(peer.profile.id),
          }));
    return {
      prospect: rowOf(file, optOuts, sameContact(files), deps.now(), linkedMap, files),
      ...(file.profile.newestAd ? { newestAd: file.profile.newestAd } : {}),
      ...(sells ? { sells } : {}),
      contact: contactOf(file, optOuts, closed),
      ...(pitchOpen(file.profile.pitch) ? { pitch: file.profile.pitch } : {}),
      ...(linkedBrands.length > 0 ? { linkedBrands } : {}),
      flags: stage === "opted_out" ? [] : file.profile.flags ?? [],
      ...(check ? { check } : {}),
      ads,
      sends,
      events: [...file.events]
        .filter((event) => event.type !== "route" || event.choice === "confirmed")
        .map((event) =>
          event.type === "route" ? { type: event.type, choice: event.choice, id: event.id, at: event.at, by: event.by } : event,
        )
        .sort((a, b) => b.at.localeCompare(a.at)),
      day,
      ...(message ? { message } : {}),
      ...(message && step === 0 && !file.profile.test && firstsSent >= daily ? { dailyLimitReached: true } : {}),
      ...(reply && (stage === "replied" || stage === "in_talks") ? { owed: { ...(reply.text ? { text: reply.text } : {}), at: reply.at } } : {}),
      ...(candidates ? { candidates } : {}),
    };
  }

  routes.get("/api/outreach/today", ...ownerRead, async (c) => c.json(await todayPage({ store, sequence, pictures: deps.pictures, now: deps.now })));

  routes.get("/api/outreach/prospects", ...ownerRead, async (c) => {
    const filter = filterOf(c.req.query());
    if (!filter) return c.json({ error: "bad_request", message: "The ads-running or stage filter is not one the list has." }, 400);
    const [files, optOuts] = await Promise.all([store.all(), store.optOuts()]);
    const shared = sameContact(files);
    const linked = linkedFirstSends(files);
    const linkedReplies = linkedReplyMaxAt(files);
    const now = deps.now();
    const rows = files.map((file) => rowOf(file, optOuts, shared, now, linked, undefined, linkedReplies));
    return c.json({
      numbers: numbersOf(files, optOuts),
      sectors: [...new Set(files.map((file) => file.profile.sector))].sort(),
      rows: filtered(rows, filter),
    } satisfies ProspectsPage);
  });

  routes.get("/api/outreach/prospects/:id", ...ownerRead, async (c) => {
    const page = await prospectPage(c.req.param("id"));
    return page ? c.json(page) : c.json({ error: "not_found" }, 404);
  });

  routes.get("/api/outreach/templates", ...ownerRead, async (c) => {
    const [templates, daily] = await Promise.all([sequence.templates(), sequence.daily()]);
    return c.json({ ...(templates ? { templates } : {}), daily, dailyMin: DAILY.min, dailyMax: DAILY.max, placeholder: BRAND } satisfies TemplatesPage);
  });

  /** One write on one prospect: a strict body, the change, then the prospect as it now stands. */
  const write = <K extends keyof typeof BODY>(action: K, change: (id: string, body: z.infer<(typeof BODY)[K]>) => Promise<unknown>) =>
    routes.post(`/api/outreach/prospects/:id/${action}`, ...ownerWrite, async (c) => {
      const body = BODY[action].safeParse(await c.req.json().catch(() => undefined));
      if (!body.success) return c.json({ error: "bad_request", message: "The request has a field that is missing, wrong or not known." }, 400);
      // The path is built from the action, so the type of its parameter is not known to the compiler.
      const id = c.req.param("id") ?? "";
      try {
        await change(id, body.data as z.infer<(typeof BODY)[K]>);
      } catch (error) {
        return c.json(refused(error), 400);
      }
      // The id and the action only: a note, a reply or a number never goes to a log.
      log.info("outreach_write", { action, prospect: id, by: c.get("session").sub });
      return action === "remove" ? c.json({ removed: true }) : c.json((await prospectPage(id)) ?? { error: "not_found" });
    });

  write("ad", (id, body) => sequence.verdict(id, body));
  write("sent", (id, body) => sequence.send(id, body));
  write("unsent", (id, body) => sequence.takeBack(id, body.step));
  write("reply", (id, body) => sequence.reply(id, body));
  write("answered", (id) => sequence.answered(id));
  write("optout", (id) => sequence.optOut(id));
  write("stage", (id, body) => sequence.setStage(id, body.stage, body.reason));
  write("note", (id, body) => sequence.note(id, body.text));
  write("channel", (id, body) => sequence.setChannel(id, body.channel));
  write("route", (id) => sequence.confirmRoute(id));
  write("kind", (id, body) => sequence.setKind(id, body.kind, "owner"));
  write("choose", (id) => sequence.choose(id));
  write("remove", async (id) => {
    const file = await store.file(id);
    // A picture the owner uploaded to try the page goes with the test prospect, and only with a test prospect: a real one is refused below with its pictures untouched.
    // The pictures go first: if one cannot be removed, the prospect still names it and the removal can be run again.
    if (file?.profile.test) for (const ad of file.ads) if (ad.from === "owner") await deps.pictures.remove(ad.key);
    await store.removeTest(id);
  });

  /**
   * The owner's choice among every draft the studio made for a brand: one to send, one with other words, or none of them.
   * It makes no picture and sends nothing: the agent makes the final of his pick, and he sends the message himself.
   */
  const choice = <K extends keyof typeof CHOICE>(action: K, change: (id: string, body: z.infer<(typeof CHOICE)[K]>, by: string) => Promise<void>) =>
    routes.post(`/api/outreach/prospects/:id/${action}`, ...ownerWrite, async (c) => {
      const body = CHOICE[action].safeParse(await c.req.json().catch(() => undefined));
      if (!body.success) return c.json({ error: "bad_request", message: "The request has a field that is missing, wrong or not known." }, 400);
      const id = c.req.param("id") ?? "";
      try {
        await change(id, body.data as z.infer<(typeof CHOICE)[K]>, c.get("session").email);
      } catch (error) {
        return c.json(refused(error), 400);
      }
      // The id and the action only: the owner's words never go to a log.
      log.info("outreach_choice", { action, prospect: id, by: c.get("session").sub });
      return c.json((await prospectPage(id)) ?? { error: "not_found" });
    });
  choice("pick", (id, body, by) => picks.pick(id, body.imageId, by));
  choice("none", (id, body) => picks.none(id, body.ownerSaid));
  choice("words", (id, body) => picks.words(id, body.imageId, body.ownerSaid));

  /**
   * The owner's own picture for a prospect, in two steps: an address for exactly one file, then the studio's own read of it.
   * The bytes go from the owner's browser to the store, never through this function. Only a file whose first bytes are a JPEG or a PNG is kept.
   */
  routes.post("/api/outreach/prospects/:id/picture", ...ownerWrite, async (c) => {
    const body = PICTURE.safeParse(await c.req.json().catch(() => undefined));
    if (!body.success) return c.json({ error: "bad_request", message: "Send the type and the size of one JPEG or PNG picture." }, 400);
    try {
      return c.json(await picture.start(c.req.param("id"), body.data));
    } catch (error) {
      return c.json(refused(error), 400);
    }
  });

  routes.post("/api/outreach/prospects/:id/picture/:uploadId/done", ...ownerWrite, async (c) => {
    if (!NONE.safeParse(await c.req.json().catch(() => undefined)).success) return c.json({ error: "bad_request", message: "This request takes no field." }, 400);
    const id = c.req.param("id");
    try {
      const ad = await picture.done(id, c.req.param("uploadId"));
      log.info("outreach_own_picture", { prospect: id, ad: ad.n, by: c.get("session").sub });
    } catch (error) {
      return c.json(refused(error), 400);
    }
    return c.json((await prospectPage(id)) ?? { error: "not_found" });
  });

  routes.post("/api/outreach/templates", ...ownerWrite, async (c) => {
    const body = TEMPLATES.safeParse(await c.req.json().catch(() => undefined));
    if (!body.success) return c.json({ error: "bad_request", message: "Send the three messages, each with two titles and its text." }, 400);
    try {
      const templates = await sequence.saveTemplates(body.data.steps);
      log.info("outreach_templates_saved", { by: c.get("session").sub });
      return c.json({ templates });
    } catch (error) {
      return c.json(refused(error), 400);
    }
  });

  routes.post("/api/outreach/daily", ...ownerWrite, async (c) => {
    const body = DAILY_BODY.safeParse(await c.req.json().catch(() => undefined));
    if (!body.success) return c.json({ error: "bad_request", message: "Send the daily number of first messages." }, 400);
    try {
      const daily = await sequence.setDaily(body.data.daily);
      log.info("outreach_daily_set", { daily, by: c.get("session").sub });
      return c.json({ daily });
    } catch (error) {
      return c.json(refused(error), 400);
    }
  });

  /** A prospect to try the pages with, and a grey block as its ad. It is in no number and takes no place of the day. */
  routes.post("/api/outreach/test-prospect", ...ownerWrite, async (c) => {
    const body = TEST.safeParse(await c.req.json().catch(() => undefined));
    if (!body.success) return c.json({ error: "bad_request", message: "A test prospect takes a WhatsApp number, an address, or neither." }, 400);
    try {
      const profile = await makeTestProspect(store, { brand: "TEST prospect", ...body.data }, deps.now);
      await deps.pictures.put(TEST_AD.key, Uint8Array.from(Buffer.from(TEST_AD.png, "base64")), "image/png");
      await store.addAd(profile.id, { batchId: "test", imageId: "test", kind: "v1", key: TEST_AD.key, why: "A grey block, to try the pages." });
      log.info("outreach_test_prospect_made", { prospect: profile.id, by: c.get("session").sub });
      return c.json({ id: profile.id });
    } catch (error) {
      return c.json(refused(error), 400);
    }
  });
}
