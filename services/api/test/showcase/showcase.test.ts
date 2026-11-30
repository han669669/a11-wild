import { describe, expect, it } from "vitest";
import { MADE_BEFORE } from "../../src/made/count.js";
import { approvedClient, callTool, createStudio, json, sessionCookie } from "../helpers/deps.js";

const JPEG = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46]);
const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00]);

describe("owner showcase", () => {
  it("is readable and writable by the owner alone", async () => {
    const studio = await createStudio();
    const member = await sessionCookie(studio, "member");
    const owner = await sessionCookie(studio);

    expect((await studio.app.request("/api/showcase")).status).toBe(401);
    expect((await studio.app.request("/api/showcase", { headers: { cookie: member } })).status).toBe(403);
    expect(
      (
        await studio.app.request("/api/showcase/upload", {
          method: "POST",
          headers: { cookie: member, origin: studio.deps.config.publicOrigin, "content-type": "application/json" },
          body: JSON.stringify({ type: "image/jpeg", bytes: 10 }),
        })
      ).status,
    ).toBe(403);

    const page = await json(await studio.app.request("/api/showcase", { headers: { cookie: owner } }));
    expect(page).toEqual({ items: [], reel: null, reels: [], appendix: null, imagesMade: MADE_BEFORE });
  });

  it("uploads, lists, edits, reorders, and removes best ads in sync with references and made count", async () => {
    const studio = await createStudio();
    const owner = await sessionCookie(studio);
    const post = (path: string, body: unknown, method = "POST") =>
      studio.app.request(path, {
        method,
        headers: { cookie: owner, origin: studio.deps.config.publicOrigin, "content-type": "application/json" },
        body: JSON.stringify(body),
      });

    // Save showcase-only media (showreel + appendix); neither should count toward best ads.
    await studio.pictures.put("showcase/reel.mp4", new Uint8Array([0x00, 0x00, 0x00, 0x18]), "video/mp4");
    await studio.pictures.put("showcase/reel-poster.jpg", JPEG, "image/jpeg");
    await studio.pictures.put("showcase/real-slices-sheet.jpg", JPEG, "image/jpeg");
    await studio.deps.studio.showcaseStore.save({
      reel: { key: "showcase/reel.mp4", posterKey: "showcase/reel-poster.jpg", title: "Showreel" },
      appendix: { key: "showcase/real-slices-sheet.jpg", title: "Real cake slices", note: "Actual studio reference slices." },
    });

    // Upload first ad
    const up1 = (await json(await post("/api/showcase/upload", { type: "image/jpeg", bytes: JPEG.byteLength }))) as { uploadId: string; putUrl: string };
    await studio.pictures.put(`outreach/inbox/showcase/${up1.uploadId}`, JPEG, "image/jpeg");
    const res1 = await post("/api/showcase/items", {
      uploadId: up1.uploadId,
      brand: "Oatside",
      title: "Last one already?",
      why: "Sharp fridge-door product truth.",
      kinds: ["v2", "v3"],
    });
    expect(res1.status).toBe(201);
    const item1 = (await json(res1)) as { id: string; brand: string };
    expect(item1.brand).toBe("Oatside");

    // Upload second ad
    const up2 = (await json(await post("/api/showcase/upload", { type: "image/png", bytes: PNG.byteLength }))) as { uploadId: string; putUrl: string };
    await studio.pictures.put(`outreach/inbox/showcase/${up2.uploadId}`, PNG, "image/png");
    const item2 = (await json(
      await post("/api/showcase/items", {
        uploadId: up2.uploadId,
        brand: "IRVINS",
        title: "ONCE YOU START.",
        why: "Unmistakable pouch presence.",
        kinds: ["v2", "v3"],
      }),
    )) as { id: string };

    // Count matches 2 (reel + appendix excluded)
    expect(await json(await studio.app.request("/api/made", { headers: { cookie: owner } }))).toEqual({
      images: MADE_BEFORE,
      chosen: 2,
    });

    // Newly uploaded item2 sits before item1; reorder swaps them
    const before = (await json(
      await studio.app.request("/api/showcase", { headers: { cookie: owner } }),
    )) as { items: { id: string }[]; reel: { viewUrl: string; posterUrl?: string } | null; appendix: { viewUrl: string } | null };
    expect(before.items.map((item) => item.id)).toEqual([item2.id, item1.id]);
    expect(before.reel?.viewUrl).toContain("showcase/reel.mp4");
    expect(before.reel?.posterUrl).toContain("showcase/reel-poster.jpg");
    expect(before.appendix?.viewUrl).toContain("showcase/real-slices-sheet.jpg");

    const reordered = (await json(await post("/api/showcase/reorder", { ids: [item1.id, item2.id] }))) as { items: { id: string }[] };
    expect(reordered.items.map((item) => item.id)).toEqual([item1.id, item2.id]);
    expect((await studio.deps.studio.references.of("v2")).map((ref) => ref.id)).toEqual([item1.id, item2.id]);

    // Edit item1
    const edited = (await json(await post(`/api/showcase/items/${item1.id}`, { title: "Updated title" }, "PATCH"))) as { title: string };
    expect(edited.title).toBe("Updated title");

    // Remove item2
    const del = await studio.app.request(`/api/showcase/items/${item2.id}`, {
      method: "DELETE",
      headers: { cookie: owner, origin: studio.deps.config.publicOrigin },
    });
    expect(del.status).toBe(200);
    expect(await json(await studio.app.request("/api/made", { headers: { cookie: owner } }))).toEqual({
      images: MADE_BEFORE,
      chosen: 1,
    });
  });

  it("refuses non-image bytes uploaded to the showcase inbox", async () => {
    const studio = await createStudio();
    const owner = await sessionCookie(studio);
    const post = (path: string, body: unknown) =>
      studio.app.request(path, {
        method: "POST",
        headers: { cookie: owner, origin: studio.deps.config.publicOrigin, "content-type": "application/json" },
        body: JSON.stringify(body),
      });

    const up = (await json(await post("/api/showcase/upload", { type: "image/jpeg", bytes: 12 }))) as { uploadId: string };
    await studio.pictures.put(`outreach/inbox/showcase/${up.uploadId}`, new TextEncoder().encode("not an image"), "image/jpeg");
    const res = await post("/api/showcase/items", {
      uploadId: up.uploadId,
      brand: "Test",
      title: "Bad file",
      why: "Should be refused.",
      kinds: ["v2"],
    });
    expect(res.status).toBe(400);
    expect(await studio.deps.studio.references.count()).toBe(0);
  });

  it("stores an optional grid thumbnail and dimensions and removes the thumbnail on delete", async () => {
    const studio = await createStudio();
    const cookie = await sessionCookie(studio);
    const post = (path: string, body: unknown) =>
      studio.app.request(path, {
        method: "POST",
        headers: { cookie, origin: studio.deps.config.publicOrigin, "content-type": "application/json" },
        body: JSON.stringify(body),
      });

    const origUp = (await json(await post("/api/showcase/upload", { type: "image/jpeg", bytes: JPEG.byteLength }))) as { uploadId: string };
    const thumbUp = (await json(await post("/api/showcase/upload", { type: "image/png", bytes: PNG.byteLength }))) as { uploadId: string };
    await studio.pictures.put(`outreach/inbox/showcase/${origUp.uploadId}`, JPEG, "image/jpeg");
    await studio.pictures.put(`outreach/inbox/showcase/${thumbUp.uploadId}`, PNG, "image/png");

    const createdRes = await post("/api/showcase/items", {
      uploadId: origUp.uploadId,
      thumbUploadId: thumbUp.uploadId,
      width: 1536,
      height: 1920,
      brand: "WonGi",
      title: "Penguin crisp",
      why: "High contrast.",
      kinds: ["v2"],
    });
    expect(createdRes.status).toBe(201);
    const created = (await json(createdRes)) as { id: string; viewUrl: string; thumbUrl?: string; width?: number; height?: number };
    const thumbMatch = created.thumbUrl?.match(/references\/thumbs\/([0-9a-f-]+\.png)/);
    expect(thumbMatch).not.toBeNull();
    const thumbKey = `references/thumbs/${thumbMatch?.[1]}`;
    expect(created.thumbUrl).not.toContain(origUp.uploadId);
    expect(await studio.pictures.read(thumbKey, 1024)).toBeDefined();
    expect(created.width).toBe(1536);
    expect(created.height).toBe(1920);

    const del = await studio.app.request(`/api/showcase/items/${created.id}`, {
      method: "DELETE",
      headers: { cookie, origin: studio.deps.config.publicOrigin },
    });
    expect(del.status).toBe(200);
    expect(await studio.pictures.read(thumbKey, 1024)).toBeUndefined();
  });

  it("lets only the owner record external batches idempotently via made_add", async () => {
    const studio = await createStudio();
    const owner = await sessionCookie(studio);
    await sessionCookie(studio, "member");
    await approvedClient(studio);

    const refused = await callTool(studio, "made_add", { count: 50, key: "2026-11-30-ext" }, { sub: "sub-member" });
    expect(refused.error).toMatch(/owner/i);

    const first = await callTool(studio, "made_add", { count: 50, key: "2026-11-30-ext" });
    expect(first.error).toBeUndefined();
    expect(first.value.added).toBe(true);
    expect(first.value.made.images).toBe(MADE_BEFORE + 50);
    expect(first.value.counts.imagesMade).toBe(MADE_BEFORE + 50);

    // Retrying with the same key is a safe no-op and does not double-count.
    const retry = await callTool(studio, "made_add", { count: 50, key: "2026-11-30-ext" });
    expect(retry.error).toBeUndefined();
    expect(retry.value.added).toBe(false);
    expect(retry.value.made.images).toBe(MADE_BEFORE + 50);
    expect(retry.value.counts.imagesMade).toBe(MADE_BEFORE + 50);

    const page = (await json(await studio.app.request("/api/showcase", { headers: { cookie: owner } }))) as {
      imagesMade: number;
    };
    expect(page.imagesMade).toBe(MADE_BEFORE + 50);
  });

  it("returns multiple signed showreels in order, respects explicit empty reels, and supports owner MCP reel upload", async () => {
    const studio = await createStudio();
    const owner = await sessionCookie(studio);
    await sessionCookie(studio, "member");
    await approvedClient(studio);

    // Explicit empty reels list does not restore a stored legacy reel
    await studio.deps.studio.showcaseStore.save({
      reel: { key: "showcase/reel-classic.mp4", title: "Classic" },
      reels: [],
    });
    const emptyPage = (await json(await studio.app.request("/api/showcase", { headers: { cookie: owner } }))) as {
      reel: unknown;
      reels: unknown[];
    };
    expect(emptyPage.reels).toEqual([]);
    expect(emptyPage.reel).toBeNull();

    // Legacy single reel migrates cleanly when owner uploads a new reel via MCP
    await studio.pictures.put("showcase/reel-classic.mp4", new Uint8Array([0, 0, 0, 24, 0x66, 0x74, 0x79, 0x70, 0x69, 0x73, 0x6f, 0x6d]), "video/mp4");
    await studio.deps.studio.showcaseStore.save({
      reel: { key: "showcase/reel-classic.mp4", title: "Classic Reel" },
    });

    const memberDenied = await callTool(studio, "showcase_reel_upload_start", { type: "video/mp4", bytes: 12 }, { sub: "sub-member" });
    expect(memberDenied.error).toMatch(/owner/i);

    const mp4 = new Uint8Array([0, 0, 0, 24, 0x66, 0x74, 0x79, 0x70, 0x69, 0x73, 0x6f, 0x6d]);
    const vidUp = await callTool(studio, "showcase_reel_upload_start", { type: "video/mp4", bytes: mp4.byteLength });
    expect(vidUp.error).toBeUndefined();
    const posterUp = await callTool(studio, "showcase_reel_upload_start", { type: "image/jpeg", bytes: JPEG.byteLength });
    expect(posterUp.error).toBeUndefined();

    await studio.pictures.put(`outreach/inbox/showcase/${vidUp.value.uploadId}`, mp4, "video/mp4");
    await studio.pictures.put(`outreach/inbox/showcase/${posterUp.value.uploadId}`, JPEG, "image/jpeg");

    const added = await callTool(studio, "showcase_reel_add", {
      id: "v4.3",
      label: "v4.3",
      title: "Play Showreel (v4.3)",
      videoUploadId: vidUp.value.uploadId,
      posterUploadId: posterUp.value.uploadId,
      primary: true,
    });
    expect(added.error).toBeUndefined();

    const page = (await json(await studio.app.request("/api/showcase", { headers: { cookie: owner } }))) as {
      reel: { viewUrl: string; posterUrl?: string; title?: string } | null;
      reels: Array<{ id: string; label: string; viewUrl: string; posterUrl?: string; title?: string }>;
    };
    expect(page.reels).toHaveLength(2);
    expect(page.reels[0]).toMatchObject({ id: "v4.3", label: "v4.3", title: "Play Showreel (v4.3)" });
    expect(page.reels[0]?.posterUrl).toBeTruthy();
    expect(page.reels[1]).toMatchObject({ id: "classic", label: "Classic", title: "Classic Reel" });
    expect(page.reel?.viewUrl).toBe(page.reels[0]?.viewUrl);
  });
});
