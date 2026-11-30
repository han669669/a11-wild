import { randomUUID } from "node:crypto";
import type { OutreachAd, OutreachEvent, OutreachEventBody, OutreachSend, OutreachStep, Prospect, ProspectFile } from "@a11-wild/shared";
import { Refusal } from "../mcp/registry.js";
import { type Item, record, type Table } from "../store/table.js";
import { blockedValues, instagramKey, numberKey } from "./blocked.js";
import { phoneRouteNumbers } from "./routes.js";

/**
 * Every outreach item sits in one partition, in order by prospect: the profile, then its ads, then its events, then its sends.
 * One read gives the whole list with each history. Nothing but the load rewrites a profile, and a history is only added to,
 * so two writers at once cannot lose each other's change.
 */
const PK = "OUTREACH";
const OPT_OUTS = "OUTREACH#OPTOUT";
const DAYS = "OUTREACH#DAY";
const FIRST_CONTACTS = "OUTREACH#FIRST";
const SETTINGS = "OUTREACH#SET";

const profileKey = (id: string) => `P#${id}`;
const adKey = (id: string, n: number) => `P#${id}#AD#${String(n).padStart(2, "0")}`;
const eventKey = (id: string, at: string, eventId: string) => `P#${id}#E#${at}#${eventId}`;
const sendKey = (id: string, step: OutreachStep) => `P#${id}#S#${step}`;
const uploadKey = (id: string, uploadId: string) => `P#${id}#U#${uploadId}`;
const onceKey = (id: string, mark: string) => `P#${id}#O#${mark}`;
/** Longer than any one call can run. */
const HOLD_MS = 60_000;

/** The id of a list row: its number, padded so that the table's order is the list's order. */
export const prospectId = (n: number): string => String(n).padStart(5, "0");

/** The normalised contact key of a recorded send, or undefined when the send has no destination. */
export const sendContactKey = (send: Pick<OutreachSend, "channel" | "to">): string | undefined => {
  if (!send.to?.trim()) return undefined;
  if (send.channel === "email") return `E#${send.to.toLowerCase()}`;
  if (send.channel === "instagram") return instagramKey(send.to);
  const digits = send.to.replace(/\D/g, "");
  return digits ? `W#${digits.length === 8 ? `65${digits}` : digits}` : undefined;
};

/** The key of a contact in the opt-out register. Phone routes share a key with WhatsApp. */
export const contactKeys = (profile: Prospect, sends: readonly Pick<OutreachSend, "channel" | "to">[] = []): string[] => {
  const keys = new Set<string>();
  const number = (value: string | undefined) => {
    const digits = value?.replace(/\D/g, "") ?? "";
    if (digits) keys.add(`W#${digits.length === 8 ? `65${digits}` : digits}`);
  };
  const email = (value: string | undefined) => {
    if (value) keys.add(`E#${value.toLowerCase()}`);
  };
  const blocked = blockedValues(profile.flags ?? []);
  const routeLabel = (value: string | undefined) => {
    for (const candidate of phoneRouteNumbers(value)) {
      if (!blocked.numbers.has(numberKey(candidate))) number(candidate);
    }
  };
  const route = (value: Prospect["route"]) => {
    if (!value?.to.trim()) return;
    if (value.channel === "email") email(value.to);
    else if (value.channel === "whatsapp" || value.channel === "call") number(value.to);
    else if (value.channel === "instagram") {
      const key = instagramKey(value.to);
      if (!blocked.instagram.has(key)) keys.add(key);
    } else keys.add(`F#${value.to.toLowerCase()}`);
  };
  profile.whatsapp.forEach(number);
  number(profile.phone);
  number(profile.dmPhone);
  email(profile.email);
  email(profile.dmEmail);
  if (profile.instagram?.trim()) {
    const key = instagramKey(profile.instagram);
    if (!blocked.instagram.has(key)) keys.add(key);
  }
  route(profile.route);
  route(profile.second);
  routeLabel(profile.bestRoute);
  routeLabel(profile.secondRoute);
  for (const send of sends) {
    const key = sendContactKey(send);
    if (key) keys.add(key);
  }
  return [...keys];
};

/** One ad at most for each "more" reply, and two tries at a first ad: the store keeps no more than this for a prospect. */
const ADS_MAX = 20;

export class OutreachStore {
  constructor(
    private readonly table: Table,
    private readonly now: () => Date,
  ) {}

  /** Every active prospect with its history, in list order. Test prospects come last. */
  async all(options: { includeMerged?: boolean } = {}): Promise<ProspectFile[]> {
    const files = new Map<string, ProspectFile>();
    // The profile's key sorts before the keys of its ads, events and sends.
    for (const item of await this.table.query<Item>(PK)) {
      const sk = item.sk;
      if (!sk.startsWith("P#")) continue;
      const secondHash = sk.indexOf("#", 2);
      if (secondHash === -1) {
        const id = sk.slice(2);
        if (!id) continue;
        files.set(id, { profile: record<Prospect>(item as Item & Prospect), ads: [], sends: [], events: [] });
        continue;
      }
      const id = sk.slice(2, secondHash);
      const file = files.get(id);
      if (!file) continue;
      const thirdHash = sk.indexOf("#", secondHash + 1);
      const part = thirdHash === -1 ? sk.slice(secondHash + 1) : sk.slice(secondHash + 1, thirdHash);
      if (part === "AD") file.ads.push(record<OutreachAd>(item as unknown as Item & OutreachAd));
      else if (part === "S") file.sends.push(record<OutreachSend>(item as unknown as Item & OutreachSend));
      else if (part === "E") file.events.push(record<OutreachEvent>(item as unknown as Item & OutreachEvent));
    }
    return [...files.values()]
      .filter((file) => options.includeMerged || !file.profile.mergedInto)
      .sort((a, b) => Number(a.profile.test ?? false) - Number(b.profile.test ?? false) || a.profile.n - b.profile.n || a.profile.id.localeCompare(b.profile.id));
  }

  /** One prospect with its ads, sends and events, via a prefix-scoped query instead of a full partition scan. */
  async file(id: string, options: { includeMerged?: boolean } = {}): Promise<ProspectFile | undefined> {
    const base = profileKey(id);
    const items = await this.table.query<Item>(PK, { prefix: base });
    let profile: Prospect | undefined;
    const ads: OutreachAd[] = [];
    const sends: OutreachSend[] = [];
    const events: OutreachEvent[] = [];
    const subPrefix = `${base}#`;
    for (const item of items) {
      if (item.sk === base) {
        profile = record<Prospect>(item as Item & Prospect);
        continue;
      }
      if (!item.sk.startsWith(subPrefix)) continue;
      const rest = item.sk.slice(subPrefix.length);
      const sep = rest.indexOf("#");
      const part = sep === -1 ? rest : rest.slice(0, sep);
      if (part === "AD") ads.push(record<OutreachAd>(item as unknown as Item & OutreachAd));
      else if (part === "S") sends.push(record<OutreachSend>(item as unknown as Item & OutreachSend));
      else if (part === "E") events.push(record<OutreachEvent>(item as unknown as Item & OutreachEvent));
    }
    if (!profile || (!options.includeMerged && profile.mergedInto)) return undefined;
    return { profile, ads, sends, events };
  }

  async find(id: string): Promise<Prospect | undefined> {
    const item = await this.table.get<Item & Prospect>(PK, profileKey(id));
    return item && record<Prospect>(item);
  }

  async get(id: string): Promise<Prospect> {
    const profile = await this.find(id);
    if (!profile) throw new Refusal(`There is no prospect ${id}.`);
    if (profile.mergedInto) {
      const survivor = await this.find(profile.mergedInto);
      throw new Refusal(`This brand is merged into ${survivor?.brand ?? profile.mergedInto}.`);
    }
    return profile;
  }

  async assertWritable(id: string): Promise<void> {
    await this.get(id);
  }

  /** Only the load and the making of a test prospect call this. */
  async saveProfile(profile: Prospect): Promise<void> {
    await this.table.put({ pk: PK, sk: profileKey(profile.id), ...profile });
  }

  async addEvent(id: string, body: OutreachEventBody, by: OutreachEvent["by"]): Promise<OutreachEvent> {
    const event = { ...body, id: randomUUID().slice(0, 8), at: this.now().toISOString(), by } as OutreachEvent;
    await this.table.put({ pk: PK, sk: eventKey(id, event.at, event.id), ...event });
    return event;
  }

  /** Attaches an ad under the next free number. */
  async addAd(id: string, ad: Omit<OutreachAd, "n" | "at">, from = 1): Promise<OutreachAd> {
    for (let n = from; n <= ADS_MAX; n++) {
      const saved: OutreachAd = { ...ad, n, at: this.now().toISOString() };
      if (await this.table.put({ pk: PK, sk: adKey(id, n), ...saved }, { ifNotExists: true })) return saved;
    }
    throw new Refusal(`Prospect ${id} has ${ADS_MAX} ads already.`);
  }

  /**
   * Takes a hold for one call to work under, returning its unique token, or undefined when another call has it.
   * A call that was cut off (the server stops one after 29 seconds) cannot give its hold back, so a hold older than a minute is taken over.
   */
  private async hold(sk: string): Promise<string | undefined> {
    const token = randomUUID();
    const take = () => this.table.put({ pk: PK, sk, at: this.now().toISOString(), token }, { ifNotExists: true });
    if (await take()) return token;
    const held = await this.table.get<Item & { at: string }>(PK, sk);
    if (!held) return (await take()) ? token : undefined;
    if (this.now().getTime() - Date.parse(held.at) < HOLD_MS) return undefined;
    // Only one call removes the old hold: the others find its time changed or the hold gone.
    return (await this.table.delete(PK, sk, { ifEquals: { attribute: "at", value: held.at } })) && (await take()) ? token : undefined;
  }

  /** Takes an owner's upload for one call to work on. Undefined when another call holds it, so one upload is one ad. */
  async claimUpload(id: string, uploadId: string): Promise<string | undefined> {
    return this.hold(uploadKey(id, uploadId));
  }

  /** Gives an upload back when the call that took it could not attach it, only if this call still owns the hold. */
  async releaseUpload(id: string, uploadId: string, token?: string): Promise<void> {
    await this.table.delete(PK, uploadKey(id, uploadId), token ? { ifEquals: { attribute: "token", value: token } } : {});
  }

  /**
   * Takes a one-time mark for a prospect, returning its hold token. Undefined when it is taken, so an answer that arrives twice at one moment is saved once.
   * Ask only while the answer is not saved yet: a mark whose call was cut off before it saved is taken over after a minute.
   */
  async once(id: string, mark: string): Promise<string | undefined> {
    return this.hold(onceKey(id, mark));
  }

  /** Gives a mark back when the call that took it could not save its answer, only if this call still owns the hold. */
  async giveBack(id: string, mark: string, token?: string): Promise<void> {
    await this.table.delete(PK, onceKey(id, mark), token ? { ifEquals: { attribute: "token", value: token } } : {});
  }

  /**
   * Claims the single first-message slot for a contact across all linked brands. False when another brand already claimed it.
   * If a prior call crashed after claiming but before writing its step-0 send, the orphaned claim is reclaimed after HOLD_MS.
   */
  async claimContactFirst(contactKey: string, prospectId: string, day: string): Promise<boolean> {
    const take = () =>
      this.table.put(
        { pk: FIRST_CONTACTS, sk: contactKey, prospectId, day, claim: `${prospectId}#${day}`, at: this.now().toISOString() },
        { ifNotExists: true },
      );
    if (await take()) return true;
    const existing = await this.table.get<Item & { prospectId?: string; day?: string; at?: string }>(FIRST_CONTACTS, contactKey);
    if (!existing) return take();
    if (!existing.at || this.now().getTime() - Date.parse(existing.at) < HOLD_MS) return false;
    // Only reclaim if the previous holder never saved its step-0 send.
    if (existing.prospectId && (await this.table.get(PK, sendKey(existing.prospectId, 0)))) return false;
    if (!(await this.table.delete(FIRST_CONTACTS, contactKey, { ifEquals: { attribute: "at", value: existing.at } }))) return false;
    // The orphaned claim held a daily slot from takePlace() that was never returned; give it back once.
    if (existing.day) await this.givePlace(existing.day);
    return take();
  }

  /** Releases a contact's first-message claim only when it belongs to this prospect and day. */
  async releaseContactFirst(contactKey: string, prospectId: string, day: string): Promise<boolean> {
    return this.table.delete(FIRST_CONTACTS, contactKey, { ifEquals: { attribute: "claim", value: `${prospectId}#${day}` } });
  }

  /** Saves an ad under one exact number. False when that number is taken: another attach came first. */
  async putAd(id: string, n: number, ad: Omit<OutreachAd, "n" | "at">): Promise<OutreachAd | undefined> {
    if (n > ADS_MAX) throw new Refusal(`Prospect ${id} has ${ADS_MAX} ads already.`);
    const saved: OutreachAd = { ...ad, n, at: this.now().toISOString() };
    return (await this.table.put({ pk: PK, sk: adKey(id, n), ...saved }, { ifNotExists: true })) ? saved : undefined;
  }

  /** Saves a step of the sequence once. False when that step is saved already. */
  async putSend(id: string, send: OutreachSend): Promise<boolean> {
    return this.table.put({ pk: PK, sk: sendKey(id, send.step), ...send }, { ifNotExists: true });
  }

  /** Takes a step back, only while it is still the send of that day. */
  async deleteSend(id: string, step: OutreachStep, day: string): Promise<boolean> {
    return this.table.delete(PK, sendKey(id, step), { ifEquals: { attribute: "day", value: day } });
  }

  /** The contacts that opted out, as register keys. */
  async optOuts(): Promise<Set<string>> {
    return new Set((await this.table.query<Item>(OPT_OUTS)).map((item) => item.sk));
  }

  /** An opt-out is kept for the contact, so it holds for every brand that shares it. It is never removed. */
  async addOptOut(profile: Prospect, sends: readonly Pick<OutreachSend, "channel" | "to">[] = []): Promise<void> {
    const at = this.now().toISOString();
    for (const key of contactKeys(profile, sends)) await this.table.put({ pk: OPT_OUTS, sk: key, at, prospectId: profile.id });
  }

  /** Takes one place in a day's count of first messages. False when the day is full. */
  async takePlace(day: string, ceiling: number): Promise<boolean> {
    return this.table.add(DAYS, day, "n", 1, { ceiling });
  }

  async givePlace(day: string): Promise<void> {
    await this.table.add(DAYS, day, "n", -1);
  }

  async placesTaken(day: string): Promise<number> {
    return (await this.table.get<Item & { n?: number }>(DAYS, day))?.n ?? 0;
  }

  async setting<T>(name: string): Promise<T | undefined> {
    const item = await this.table.get<Item & { value: T }>(SETTINGS, name);
    return item?.value;
  }

  async saveSetting<T>(name: string, value: T, options: { ifNotExists?: boolean } = {}): Promise<boolean> {
    return this.table.put({ pk: SETTINGS, sk: name, value, at: this.now().toISOString() }, options);
  }

  /** Removes a test prospect with all its items. Nothing else can be removed. */
  async removeTest(id: string): Promise<number> {
    const profile = await this.get(id);
    if (!profile.test) throw new Refusal("Only a test prospect can be removed.");
    const base = profileKey(id);
    const items = (await this.table.query<Item>(PK, { prefix: base })).filter((item) => item.sk === base || item.sk.startsWith(`${base}#`));
    // The profile goes last: a removal that stops half way can be run again.
    for (const item of items.sort((a, b) => b.sk.localeCompare(a.sk))) await this.table.delete(PK, item.sk);
    return items.length;
  }
}
