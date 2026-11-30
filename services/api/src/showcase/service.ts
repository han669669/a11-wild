import { randomUUID } from "node:crypto";
import {
  type BatchKind,
  type Reference,
  SHOWCASE_REEL_MAX_BYTES,
  SHOWCASE_REEL_UPLOAD_TYPES,
  SHOWCASE_UPLOAD_MAX_BYTES,
  SHOWCASE_UPLOAD_TYPES,
  type ShowcaseItem,
  type ShowcasePage,
  type ShowcaseReel,
  type ShowcaseReelRef,
  type ShowcaseReelUploadType,
  type ShowcaseUploadType,
} from "@a11-wild/shared";
import type { MadeCount } from "../made/count.js";
import { Refusal } from "../mcp/registry.js";
import { type Pictures, pictureType } from "../pictures/store.js";
import { type References, REFERENCES_MAX } from "../taste/references.js";
import type { ShowcaseStore } from "./store.js";

const ID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const REEL_ID = /^[a-z0-9][a-z0-9._-]{0,39}$/;
const SHOWCASE_LINK_SECONDS = 3600;
const SHOWCASE_REELS_MAX = 8;
const isUploadType = (type: string): type is ShowcaseUploadType => Object.hasOwn(SHOWCASE_UPLOAD_TYPES, type);
const isReelUploadType = (type: string): type is ShowcaseReelUploadType => Object.hasOwn(SHOWCASE_REEL_UPLOAD_TYPES, type);
const inboxKey = (uploadId: string) => `outreach/inbox/showcase/${uploadId}`;
const isMp4 = (body: Uint8Array): boolean =>
  body.byteLength >= 12 && body[4] === 0x66 && body[5] === 0x74 && body[6] === 0x79 && body[7] === 0x70;

interface Deps {
  references: References;
  store: ShowcaseStore;
  pictures: Pictures;
  made: MadeCount;
}

/** Owner-only showcase service: reads and manages the owner's best ads (shared with AI references) and showcase-only media. */
export class ShowcaseService {
  constructor(private readonly deps: Deps) {}

  private async toItem(ref: Reference): Promise<ShowcaseItem> {
    const [viewUrl, thumbUrl] = await Promise.all([
      this.deps.pictures.viewUrl(ref.picture.key, SHOWCASE_LINK_SECONDS),
      ref.thumb ? this.deps.pictures.viewUrl(ref.thumb.key, SHOWCASE_LINK_SECONDS) : undefined,
    ]);
    return {
      id: ref.id,
      brand: ref.brand,
      title: ref.title,
      why: ref.why,
      kinds: ref.kinds,
      ...(ref.loose ? { loose: true } : {}),
      ...(ref.order !== undefined ? { order: ref.order } : {}),
      viewUrl,
      ...(thumbUrl ? { thumbUrl } : {}),
      ...(ref.width !== undefined ? { width: ref.width } : {}),
      ...(ref.height !== undefined ? { height: ref.height } : {}),
      addedAt: ref.addedAt,
    };
  }

  async counts(): Promise<{ selectedAds: number; brands: number; imagesMade: number }> {
    const [refs, made] = await Promise.all([this.deps.references.all(), this.deps.made.read()]);
    return {
      selectedAds: refs.length,
      brands: new Set(refs.map((ref) => ref.brand)).size,
      imagesMade: made.images,
    };
  }

  async page(): Promise<ShowcasePage> {
    const [refs, media, made] = await Promise.all([
      this.deps.references.all(),
      this.deps.store.get(),
      this.deps.made.read(),
    ]);
    const reelRefs =
      media.reels !== undefined
        ? media.reels
        : media.reel
          ? [{ id: "classic", label: "Classic", ...media.reel }]
          : [];
    const [items, reels, appendix] = await Promise.all([
      Promise.all(refs.map((ref) => this.toItem(ref))),
      Promise.all(
        reelRefs.map(async (entry) => {
          const [viewUrl, posterUrl] = await Promise.all([
            this.deps.pictures.viewUrl(entry.key, SHOWCASE_LINK_SECONDS),
            entry.posterKey ? this.deps.pictures.viewUrl(entry.posterKey, SHOWCASE_LINK_SECONDS) : undefined,
          ]);
          return {
            id: entry.id,
            label: entry.label,
            viewUrl,
            ...(posterUrl ? { posterUrl } : {}),
            ...(entry.title ? { title: entry.title } : {}),
          };
        }),
      ),
      media.appendix
        ? this.deps.pictures.viewUrl(media.appendix.key, SHOWCASE_LINK_SECONDS).then((viewUrl) => ({
            viewUrl,
            ...(media.appendix?.title ? { title: media.appendix.title } : {}),
            ...(media.appendix?.note ? { note: media.appendix.note } : {}),
          }))
        : null,
    ]);
    const primary = reels[0];
    const reel = primary
      ? {
          viewUrl: primary.viewUrl,
          ...(primary.posterUrl ? { posterUrl: primary.posterUrl } : {}),
          ...(primary.title ? { title: primary.title } : {}),
        }
      : null;
    return { items, reel, reels, appendix, imagesMade: made.images };
  }

  async startUpload(input: { type: string; bytes: number }): Promise<{ uploadId: string; putUrl: string }> {
    if (!isUploadType(input.type)) throw new Refusal("The picture must be a JPEG, PNG or WebP.");
    if (!Number.isInteger(input.bytes) || input.bytes < 1 || input.bytes > SHOWCASE_UPLOAD_MAX_BYTES) {
      throw new Refusal("The picture can be up to 8 MB.");
    }
    if ((await this.deps.references.count()) >= REFERENCES_MAX) {
      throw new Refusal(`The studio keeps ${REFERENCES_MAX} best ads or fewer.`);
    }
    const uploadId = randomUUID();
    return {
      uploadId,
      putUrl: await this.deps.pictures.putUrl(inboxKey(uploadId), input.type, input.bytes),
    };
  }

  async createItem(input: {
    uploadId: string;
    thumbUploadId?: string;
    width?: number;
    height?: number;
    brand: string;
    title: string;
    why: string;
    kinds: BatchKind[];
    loose?: boolean;
    savedBy: string;
  }): Promise<ShowcaseItem> {
    if (!ID.test(input.uploadId)) throw new Refusal("This is not the id of an upload.");
    if (input.thumbUploadId !== undefined && !ID.test(input.thumbUploadId)) {
      throw new Refusal("This is not the id of a thumbnail upload.");
    }
    const existing = await this.deps.references.all();
    if (existing.length >= REFERENCES_MAX) {
      throw new Refusal(`The studio keeps ${REFERENCES_MAX} best ads or fewer.`);
    }
    const inbox = inboxKey(input.uploadId);
    const body = await this.deps.pictures.read(inbox, SHOWCASE_UPLOAD_MAX_BYTES);
    if (!body) throw new Refusal("The picture did not arrive, or it is over 8 MB. Choose it again.");
    const kind = pictureType(body);
    if (!kind || !isUploadType(kind.type)) {
      await this.deps.pictures.remove(inbox);
      throw new Refusal("This file is not a JPEG, PNG or WebP picture. Nothing of it was kept.");
    }
    const pictureId = randomUUID();
    let thumb: Reference["thumb"];
    if (input.thumbUploadId) {
      const thumbInbox = inboxKey(input.thumbUploadId);
      const thumbBody = await this.deps.pictures.read(thumbInbox, SHOWCASE_UPLOAD_MAX_BYTES);
      const thumbKind = thumbBody ? pictureType(thumbBody) : undefined;
      if (thumbBody && thumbKind && isUploadType(thumbKind.type)) {
        const thumbKey = `references/thumbs/${pictureId}.${thumbKind.ext}`;
        await this.deps.pictures.put(thumbKey, thumbBody, thumbKind.type);
        thumb = { key: thumbKey, sourceUrl: "owner:upload" };
      }
      await this.deps.pictures.remove(thumbInbox);
    }
    const key = `references/${pictureId}.${kind.ext}`;
    await this.deps.pictures.put(key, body, kind.type);
    await this.deps.pictures.remove(inbox);
    const minOrder = existing.reduce((min, ref) => (ref.order !== undefined && ref.order < min ? ref.order : min), 0);
    const saved = await this.deps.references.add({
      brand: input.brand,
      title: input.title,
      why: input.why,
      kinds: [...new Set(input.kinds)],
      ...(input.loose ? { loose: true } : {}),
      order: minOrder - 1,
      picture: { key, sourceUrl: "owner:upload" },
      ...(thumb ? { thumb } : {}),
      ...(input.width !== undefined && input.height !== undefined ? { width: input.width, height: input.height } : {}),
      savedBy: input.savedBy,
    });
    return this.toItem(saved);
  }

  async updateItem(
    id: string,
    patch: Partial<Pick<Reference, "brand" | "title" | "why" | "kinds" | "loose">>,
  ): Promise<ShowcaseItem | undefined> {
    const updated = await this.deps.references.update(id, patch);
    return updated ? this.toItem(updated) : undefined;
  }

  async removeItem(id: string): Promise<boolean> {
    const removed = await this.deps.references.remove(id);
    if (!removed) return false;
    if (removed.picture.key.startsWith("references/")) {
      await this.deps.pictures.remove(removed.picture.key);
    }
    if (removed.thumb?.key.startsWith("references/")) {
      await this.deps.pictures.remove(removed.thumb.key);
    }
    return true;
  }

  async reorder(ids: string[]): Promise<ShowcaseItem[]> {
    const updated = await this.deps.references.reorder(ids);
    return Promise.all(updated.map((ref) => this.toItem(ref)));
  }

  async startReelUpload(input: { type: string; bytes: number }): Promise<{ uploadId: string; putUrl: string }> {
    if (!isReelUploadType(input.type)) throw new Refusal("The upload must be an MP4 video or a JPEG, PNG or WebP poster.");
    const maxBytes = input.type === "video/mp4" ? SHOWCASE_REEL_MAX_BYTES : SHOWCASE_UPLOAD_MAX_BYTES;
    if (!Number.isInteger(input.bytes) || input.bytes < 1 || input.bytes > maxBytes) {
      throw new Refusal(
        input.type === "video/mp4"
          ? `The showreel video can be up to ${Math.round(SHOWCASE_REEL_MAX_BYTES / 1_000_000)} MB.`
          : "The poster picture can be up to 8 MB.",
      );
    }
    const uploadId = randomUUID();
    return {
      uploadId,
      putUrl: await this.deps.pictures.putUrl(inboxKey(uploadId), input.type, input.bytes),
    };
  }

  async addReel(input: {
    id: string;
    label: string;
    title?: string;
    videoUploadId: string;
    posterUploadId?: string;
    primary?: boolean;
  }): Promise<ShowcaseReel[]> {
    if (!REEL_ID.test(input.id)) throw new Refusal("The reel id must be lowercase letters, numbers, dots, underscores or hyphens.");
    if (!ID.test(input.videoUploadId)) throw new Refusal("This is not the id of a video upload.");
    if (input.posterUploadId !== undefined && !ID.test(input.posterUploadId)) {
      throw new Refusal("This is not the id of a poster upload.");
    }
    const media = await this.deps.store.get();
    const existing: ShowcaseReelRef[] =
      media.reels !== undefined
        ? media.reels
        : media.reel
          ? [{ id: "classic", label: "Classic", ...media.reel }]
          : [];
    const withoutDup = existing.filter((item) => item.id !== input.id);
    if (withoutDup.length >= SHOWCASE_REELS_MAX) {
      throw new Refusal(`The studio keeps ${SHOWCASE_REELS_MAX} showreels or fewer.`);
    }

    const videoInbox = inboxKey(input.videoUploadId);
    const videoBody = await this.deps.pictures.read(videoInbox, SHOWCASE_REEL_MAX_BYTES);
    if (!videoBody) throw new Refusal("The showreel video did not arrive, or it is over 50 MB. Upload it again.");
    if (!isMp4(videoBody)) {
      await this.deps.pictures.remove(videoInbox);
      throw new Refusal("This file is not an MP4 video. Nothing of it was kept.");
    }

    let posterKey: string | undefined;
    if (input.posterUploadId) {
      const posterInbox = inboxKey(input.posterUploadId);
      const posterBody = await this.deps.pictures.read(posterInbox, SHOWCASE_UPLOAD_MAX_BYTES);
      const posterKind = posterBody ? pictureType(posterBody) : undefined;
      if (!posterBody || !posterKind || !isUploadType(posterKind.type)) {
        await this.deps.pictures.remove(posterInbox);
        throw new Refusal("The poster file is missing or not a JPEG, PNG or WebP picture.");
      }
      posterKey = `showcase/reels/${input.id}-poster.${posterKind.ext}`;
      await this.deps.pictures.put(posterKey, posterBody, posterKind.type);
      await this.deps.pictures.remove(posterInbox);
    }

    const videoKey = `showcase/reels/${input.id}.mp4`;
    await this.deps.pictures.put(videoKey, videoBody, "video/mp4");
    await this.deps.pictures.remove(videoInbox);

    const entry: ShowcaseReelRef = {
      id: input.id,
      label: input.label,
      key: videoKey,
      ...(posterKey ? { posterKey } : {}),
      ...(input.title ? { title: input.title } : {}),
    };
    const reels = input.primary !== false ? [entry, ...withoutDup] : [...withoutDup, entry];
    await this.deps.store.save({ ...media, reels });
    return Promise.all(
      reels.map(async (item) => {
        const [viewUrl, posterUrl] = await Promise.all([
          this.deps.pictures.viewUrl(item.key, SHOWCASE_LINK_SECONDS),
          item.posterKey ? this.deps.pictures.viewUrl(item.posterKey, SHOWCASE_LINK_SECONDS) : undefined,
        ]);
        return {
          id: item.id,
          label: item.label,
          viewUrl,
          ...(posterUrl ? { posterUrl } : {}),
          ...(item.title ? { title: item.title } : {}),
        };
      }),
    );
  }
}
