import {
  BATCH_KINDS,
  type BatchKind,
  SHOWCASE_UPLOAD_MAX_BYTES,
  SHOWCASE_UPLOAD_TYPES,
  type ShowcaseItem,
  type ShowcaseUploadType,
} from "@a11-wild/shared";
import { ArrowLeft, ChevronLeft, ChevronRight, Pencil, Play, Plus, SlidersHorizontal, Trash2, X } from "lucide-react";
import { type FormEvent, type KeyboardEvent as ReactKeyboardEvent, useEffect, useMemo, useRef, useState } from "react";
import { Link } from "react-router";
import { Viewer } from "@/components/viewer";
import { api, describeError } from "@/lib/api";
import { useMe } from "@/lib/session";
import { toast } from "@/lib/toast";
import { useQuery } from "@/lib/query";

const BY_EXT: Record<string, ShowcaseUploadType> = {
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  png: "image/png",
  webp: "image/webp",
};
const uploadTypeOf = (file: File): ShowcaseUploadType | undefined => {
  if (Object.hasOwn(SHOWCASE_UPLOAD_TYPES, file.type)) return file.type as ShowcaseUploadType;
  return BY_EXT[file.name.split(".").at(-1)?.toLowerCase() ?? ""];
};

const number = (value: number) => value.toLocaleString("en-GB");

/** Full-bleed private dark gallery for the owner: hero showreel, 35 curated best ads, tucked-away manage mode, and real photography reference far below. */
export function Showcase() {
  const me = useMe();
  const { value: page, error, reload, setValue } = useQuery("showcase", api.showcase, { staleMs: 30_000 });
  const [brand, setBrand] = useState<string>("all");
  const [viewer, setViewer] = useState<{ kind: "ads"; at: number } | { kind: "appendix" } | null>(null);
  const [managing, setManaging] = useState(false);
  const [adding, setAdding] = useState(false);
  const [editing, setEditing] = useState<ShowcaseItem | null>(null);
  const [busyId, setBusyId] = useState<string>();
  const [notice, setNotice] = useState<string>();
  const [reelStarted, setReelStarted] = useState(false);
  const [selectedReelId, setSelectedReelId] = useState<string>();
  const reelTabRefs = useRef<Array<HTMLButtonElement | null>>([]);
  const videoRef = useRef<HTMLVideoElement>(null);

  const items = page?.items ?? [];
  const reels = useMemo(() => {
    if (page?.reels && page.reels.length > 0) return page.reels;
    if (page?.reel) return [{ id: "default", label: "Showreel", ...page.reel }];
    return [];
  }, [page]);
  const activeReel = useMemo(
    () => reels.find((entry) => entry.id === selectedReelId) ?? reels[0] ?? null,
    [reels, selectedReelId],
  );

  const brands = useMemo(() => {
    const counts = new Map<string, number>();
    for (const item of items) counts.set(item.brand, (counts.get(item.brand) ?? 0) + 1);
    return [...counts.entries()];
  }, [items]);

  const visible = useMemo(() => (brand === "all" ? items : items.filter((item) => item.brand === brand)), [items, brand]);

  if (me.role !== "owner") {
    return (
      <div className="grid min-h-dvh place-items-center bg-[#070709] px-6 text-zinc-200">
        <div className="max-w-sm text-center">
          <p className="text-body text-zinc-400">This showcase is private to the studio owner.</p>
          <Link to="/" className="mt-4 inline-flex items-center gap-1.5 text-caption text-white underline underline-offset-4">
            <ArrowLeft className="size-3.5" />
            Back to Studio
          </Link>
        </div>
      </div>
    );
  }

  function startReel() {
    setReelStarted(true);
    const node = videoRef.current;
    if (!node) return;
    node.muted = false;
    void node.play().catch(() => {
      node.muted = true;
      void node.play().catch(() => undefined);
    });
  }

  function selectReel(id: string) {
    if (id === activeReel?.id) return;
    const node = videoRef.current;
    if (node) {
      node.pause();
      node.currentTime = 0;
    }
    setReelStarted(false);
    setSelectedReelId(id);
  }

  function onReelTabKeyDown(event: ReactKeyboardEvent<HTMLButtonElement>, index: number) {
    if (reels.length < 2 || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
    let next: number | undefined;
    if (event.key === "ArrowRight") next = (index + 1) % reels.length;
    else if (event.key === "ArrowLeft") next = (index - 1 + reels.length) % reels.length;
    else if (event.key === "Home") next = 0;
    else if (event.key === "End") next = reels.length - 1;
    if (next === undefined) return;
    event.preventDefault();
    const target = reels[next];
    if (!target) return;
    selectReel(target.id);
    reelTabRefs.current[next]?.focus();
  }

  async function move(id: string, delta: -1 | 1) {
    if (!page) return;
    const index = page.items.findIndex((item) => item.id === id);
    const target = index + delta;
    if (index < 0 || target < 0 || target >= page.items.length) return;
    const next = [...page.items];
    const [moved] = next.splice(index, 1);
    if (!moved) return;
    next.splice(target, 0, moved);
    setValue({ ...page, items: next });
    setBusyId(id);
    setNotice(undefined);
    try {
      const saved = await api.reorderShowcase(next.map((item) => item.id));
      setValue({ ...page, items: saved.items });
      toast.success("Order saved", { id: "showcase-reorder" });
    } catch (cause: unknown) {
      const msg = describeError(cause);
      setNotice(msg);
      toast.error(msg, { id: "showcase-reorder" });
      void reload();
    } finally {
      setBusyId(undefined);
    }
  }

  async function remove(item: ShowcaseItem) {
    if (!page) return;
    if (!window.confirm(`Remove "${item.title}" (${item.brand}) from your Showcase and AI reference ads?`)) return;
    setBusyId(item.id);
    setNotice(undefined);
    try {
      await api.removeShowcaseItem(item.id);
      const next = page.items.filter((entry) => entry.id !== item.id);
      setValue({ ...page, items: next });
      if (brand !== "all" && !next.some((entry) => entry.brand === brand)) setBrand("all");
      toast.success("Removed from Showcase");
    } catch (cause: unknown) {
      const msg = describeError(cause);
      setNotice(msg);
      toast.error(msg);
    } finally {
      setBusyId(undefined);
    }
  }

  return (
    <div className="relative min-h-dvh overflow-x-clip bg-[#070709] text-zinc-100 selection:bg-white/20">
      {/* Subtle ambient overhead studio light */}
      <div
        aria-hidden
        className="pointer-events-none absolute inset-x-0 top-0 h-[420px] bg-[radial-gradient(ellipse_75%_55%_at_50%_-10%,rgba(255,255,255,0.065),transparent_72%)]"
      />

      {/* Quiet floating top bar */}
      <header className="sticky top-0 z-30 border-b border-white/[0.06] bg-[#070709]/80 backdrop-blur-xl">
        <div className="mx-auto flex h-14 max-w-6xl items-center justify-between gap-3 px-4 sm:px-6">
          <div className="flex items-center gap-3">
            <Link
              to="/"
              aria-label="Back to Studio"
              className="t-interactive inline-flex items-center gap-1.5 rounded-full px-2.5 py-1.5 text-caption text-zinc-400 hover:bg-white/[0.06] hover:text-white"
            >
              <ArrowLeft className="size-3.5" />
              <span className="hidden sm:inline">Studio</span>
            </Link>
            <span className="h-3.5 w-px bg-white/10" aria-hidden />
            <span className="text-[15px] font-semibold tracking-tight text-white">
              a11 <span className="font-normal text-zinc-500">studio</span>
            </span>
          </div>

          <div className="flex items-center gap-2">
            {page ? (
              <span className="rounded-full border border-white/[0.08] bg-white/[0.03] px-2.5 py-1 text-micro tabular-nums text-zinc-400">
                {items.length} selected
              </span>
            ) : null}
            <button
              type="button"
              onClick={() => {
                setManaging((was) => !was);
                setAdding(false);
                setEditing(null);
              }}
              aria-pressed={managing}
              className={`t-interactive inline-flex items-center gap-1.5 rounded-full px-2.5 py-1.5 text-micro ${
                managing
                  ? "bg-white text-zinc-950 font-medium"
                  : "text-zinc-600 hover:bg-white/[0.05] hover:text-zinc-300"
              }`}
            >
              <SlidersHorizontal className="size-3" />
              <span>{managing ? "Done" : "Manage"}</span>
            </button>
          </div>
        </div>
      </header>

      <main className="relative mx-auto max-w-6xl px-4 pt-8 pb-24 sm:px-6 sm:pt-14">
        {page === undefined ? (
          <div className="py-24 text-center">
            {error ? (
              <p className="text-body text-red-400">{error}</p>
            ) : (
              <p className="text-caption tracking-wide text-zinc-500">Loading showcase…</p>
            )}
          </div>
        ) : (
          <>
            {/* Hero + 4:5 Showreel */}
            <section className="grid items-center gap-10 lg:grid-cols-[1fr_minmax(0,400px)] lg:gap-14">
              <div className="max-w-xl">
                <p className="text-micro font-medium tracking-[0.2em] text-zinc-500 uppercase">Selected Work · Private Reel</p>
                <h1 className="mt-3 text-[32px] leading-[1.08] font-semibold tracking-[-0.03em] text-white sm:text-[48px]">
                  Static ads built to stop the scroll.
                </h1>
                <p className="mt-4 text-[15px] leading-relaxed text-zinc-400 sm:text-[16px]">
                  Crafted from real product photography, sharp consumer truths and art direction made for paid social.
                </p>

                <dl className="mt-8 grid max-w-md grid-cols-3 gap-6 border-t border-white/[0.08] pt-6">
                  <div>
                    <dt className="text-micro text-zinc-500">Selected ads</dt>
                    <dd className="mt-1 text-[22px] font-semibold tracking-tight tabular-nums text-white sm:text-[26px]">
                      {items.length}
                    </dd>
                  </div>
                  <div>
                    <dt className="text-micro text-zinc-500">Brands</dt>
                    <dd className="mt-1 text-[22px] font-semibold tracking-tight tabular-nums text-white sm:text-[26px]">
                      {brands.length}
                    </dd>
                  </div>
                  <div>
                    <dt className="text-micro text-zinc-500">Iterations</dt>
                    <dd className="mt-1 text-[22px] font-semibold tracking-tight tabular-nums text-white sm:text-[26px]">
                      {number(page.imagesMade)}+
                    </dd>
                  </div>
                </dl>
              </div>

              {activeReel ? (
                <div className="mx-auto w-full max-w-[400px] lg:mx-0">
                  {reels.length > 1 ? (
                    <div className="mb-3 flex justify-center lg:justify-start">
                      <div
                        role="tablist"
                        aria-label="Showreel versions"
                        className="inline-flex max-w-full items-center gap-1 overflow-x-auto rounded-full border border-white/[0.08] bg-white/[0.04] p-1 backdrop-blur-md"
                      >
                        {reels.map((entry, index) => {
                          const active = entry.id === activeReel.id;
                          return (
                            <button
                              key={entry.id}
                              ref={(el) => {
                                reelTabRefs.current[index] = el;
                              }}
                              type="button"
                              role="tab"
                              aria-selected={active}
                              tabIndex={active ? 0 : -1}
                              onClick={() => selectReel(entry.id)}
                              onKeyDown={(event) => onReelTabKeyDown(event, index)}
                              className={`t-interactive rounded-full px-3.5 py-1 text-micro font-medium ${
                                active
                                  ? "bg-white text-zinc-950 shadow-sm"
                                  : "text-zinc-400 hover:text-white"
                              }`}
                            >
                              {entry.label}
                            </button>
                          );
                        })}
                      </div>
                    </div>
                  ) : null}
                  <div className="relative aspect-[4/5] overflow-hidden rounded-2xl bg-zinc-950 ring-1 ring-white/[0.12] shadow-[0_32px_90px_-20px_rgba(0,0,0,0.9)]">
                    <video
                      key={activeReel.id}
                      ref={videoRef}
                      src={activeReel.viewUrl}
                      poster={activeReel.posterUrl}
                      controls={reelStarted}
                      playsInline
                      preload="none"
                      onPlay={() => setReelStarted(true)}
                      className="h-full w-full object-cover"
                    />
                    {!reelStarted ? (
                      <button
                        type="button"
                        onClick={startReel}
                        aria-label={
                          activeReel.title && /^play\b/i.test(activeReel.title)
                            ? activeReel.title
                            : `Play ${activeReel.title ?? activeReel.label}`
                        }
                        className="t-interactive group absolute inset-0 flex flex-col items-center justify-center bg-gradient-to-t from-black/70 via-black/15 to-transparent hover:bg-black/30"
                      >
                        <span className="t-interactive grid size-16 place-items-center rounded-full border border-white/25 bg-white/15 text-white backdrop-blur-md group-hover:scale-105">
                          <Play className="ml-0.5 size-6 fill-current" />
                        </span>
                        <span className="mt-3 text-caption font-medium tracking-wide text-white/90">
                          {activeReel.title ?? `Play ${activeReel.label}`}
                        </span>
                      </button>
                    ) : null}
                  </div>
                </div>
              ) : null}
            </section>

            {/* Tucked-away Manage toolbar */}
            {managing ? (
              <section
                aria-label="Manage showcase"
                className="mt-10 rounded-2xl border border-white/10 bg-white/[0.03] p-4 sm:p-5"
              >
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <div>
                    <h2 className="text-subtitle font-medium text-white">Manage Showcase &amp; AI References</h2>
                    <p className="text-caption text-zinc-400">
                      Every ad here also sets the bar for the studio&apos;s AI writers and updates your Studio count.
                    </p>
                  </div>
                  <button
                    type="button"
                    onClick={() => setAdding((was) => !was)}
                    className="t-interactive inline-flex items-center gap-1.5 rounded-full bg-white px-3.5 py-2 text-caption font-medium text-zinc-950 hover:opacity-90"
                  >
                    {adding ? <X className="size-3.5" /> : <Plus className="size-3.5" />}
                    {adding ? "Close" : "Add best ad"}
                  </button>
                </div>
                {notice ? <p className="mt-3 text-caption text-red-400">{notice}</p> : null}
                {adding ? (
                  <AddAdForm
                    onAdded={() => {
                      setAdding(false);
                      void reload();
                    }}
                  />
                ) : null}
              </section>
            ) : null}

            {/* Curated Gallery */}
            <section aria-label="Selected ads" className="mt-16 sm:mt-24">
              <div className="flex flex-col gap-4 sm:flex-row sm:items-end sm:justify-between">
                <div>
                  <p className="text-micro font-medium tracking-[0.2em] text-zinc-500 uppercase">The Archive</p>
                  <h2 className="mt-1.5 text-[22px] font-semibold tracking-tight text-white sm:text-[26px]">
                    Selected Ads
                  </h2>
                </div>
              </div>

              {/* Brand filter pills */}
              {brands.length > 1 ? (
                <div
                  role="tablist"
                  aria-label="Filter by brand"
                  className="-mx-4 mt-5 flex gap-2 overflow-x-auto px-4 pb-2 sm:mx-0 sm:flex-wrap sm:overflow-visible sm:px-0"
                >
                  <button
                    type="button"
                    role="tab"
                    aria-selected={brand === "all"}
                    onClick={() => setBrand("all")}
                    className={`t-interactive shrink-0 rounded-full px-3.5 py-1.5 text-caption ${
                      brand === "all"
                        ? "bg-white font-medium text-zinc-950"
                        : "border border-white/[0.09] bg-white/[0.03] text-zinc-400 hover:border-white/20 hover:text-white"
                    }`}
                  >
                    All <span className="ml-1 opacity-60 tabular-nums">{items.length}</span>
                  </button>
                  {brands.map(([name, count]) => (
                    <button
                      key={name}
                      type="button"
                      role="tab"
                      aria-selected={brand === name}
                      onClick={() => setBrand(name)}
                      className={`t-interactive shrink-0 rounded-full px-3.5 py-1.5 text-caption ${
                        brand === name
                          ? "bg-white font-medium text-zinc-950"
                          : "border border-white/[0.09] bg-white/[0.03] text-zinc-400 hover:border-white/20 hover:text-white"
                      }`}
                    >
                      {name} <span className="ml-1 opacity-60 tabular-nums">{count}</span>
                    </button>
                  ))}
                </div>
              ) : null}

              {visible.length === 0 ? (
                <p className="mt-10 text-body text-zinc-500">No ads in the showcase yet.</p>
              ) : (
                <div className="mt-6 grid grid-cols-2 items-start gap-3 sm:gap-4 md:grid-cols-3 lg:grid-cols-4">
                  {visible.map((item, idx) => {
                    const globalIndex = items.findIndex((entry) => entry.id === item.id);
                    const busy = busyId === item.id;
                    return (
                      <article
                        key={item.id}
                        className="t-interactive group relative overflow-hidden rounded-xl bg-white/[0.03] ring-1 ring-white/[0.08] hover:ring-white/25"
                      >
                        <button
                          type="button"
                          onClick={() => setViewer({ kind: "ads", at: idx })}
                          className="block w-full text-left focus-visible:outline-none"
                          aria-label={`Open ${item.brand}: ${item.title}`}
                        >
                          <img
                            src={item.thumbUrl ?? item.viewUrl}
                            alt={`${item.brand} — ${item.title}`}
                            width={item.width}
                            height={item.height}
                            style={item.width && item.height ? { aspectRatio: `${item.width} / ${item.height}` } : undefined}
                            loading={idx < 8 ? "eager" : "lazy"}
                            fetchPriority={idx < 4 ? "high" : "auto"}
                            decoding="async"
                            className="block h-auto w-full"
                          />
                          <div className="t-interactive pointer-events-none absolute inset-x-0 bottom-0 bg-gradient-to-t from-black/75 via-black/25 to-transparent px-3 pt-10 pb-2.5 opacity-0 sm:group-hover:opacity-100">
                            <p className="truncate text-micro font-medium text-white">{item.brand}</p>
                            <p className="truncate text-micro text-zinc-300">{item.title}</p>
                          </div>
                        </button>

                        {managing ? (
                          <div className="flex items-center justify-between gap-1 border-t border-white/10 bg-zinc-950/95 px-2 py-1.5">
                            <div className="flex items-center gap-0.5">
                              {brand === "all" ? (
                                <>
                                  <button
                                    type="button"
                                    disabled={busy || globalIndex <= 0}
                                    onClick={() => void move(item.id, -1)}
                                    aria-label={`Move ${item.title} earlier`}
                                    className="rounded p-1 text-zinc-400 hover:bg-white/10 hover:text-white disabled:opacity-30"
                                  >
                                    <ChevronLeft className="size-3.5" />
                                  </button>
                                  <button
                                    type="button"
                                    disabled={busy || globalIndex >= items.length - 1}
                                    onClick={() => void move(item.id, 1)}
                                    aria-label={`Move ${item.title} later`}
                                    className="rounded p-1 text-zinc-400 hover:bg-white/10 hover:text-white disabled:opacity-30"
                                  >
                                    <ChevronRight className="size-3.5" />
                                  </button>
                                </>
                              ) : null}
                            </div>
                            <div className="flex items-center gap-0.5">
                              <button
                                type="button"
                                disabled={busy}
                                onClick={() => setEditing(item)}
                                aria-label={`Edit ${item.title}`}
                                className="rounded p-1 text-zinc-400 hover:bg-white/10 hover:text-white disabled:opacity-30"
                              >
                                <Pencil className="size-3.5" />
                              </button>
                              <button
                                type="button"
                                disabled={busy}
                                onClick={() => void remove(item)}
                                aria-label={`Remove ${item.title}`}
                                className="rounded p-1 text-zinc-400 hover:bg-red-500/20 hover:text-red-300 disabled:opacity-30"
                              >
                                <Trash2 className="size-3.5" />
                              </button>
                            </div>
                          </div>
                        ) : null}
                      </article>
                    );
                  })}
                </div>
              )}
            </section>

            {/* Way, way below: subtle separate real-photography reference sheet */}
            {page.appendix ? (
              <section
                aria-label={page.appendix.title ?? "Real product photography reference"}
                className="mt-40 border-t border-white/[0.06] pt-16 sm:mt-56"
              >
                <div className="mx-auto max-w-3xl">
                  <p className="text-micro font-medium tracking-[0.2em] text-zinc-600 uppercase">
                    Behind the Craft · Real Product Reference
                  </p>
                  <h2 className="mt-2 text-title font-medium text-zinc-300">
                    {page.appendix.title ?? "Real Cake Slices"}
                  </h2>
                  {page.appendix.note ? (
                    <p className="mt-1.5 text-caption text-zinc-500">{page.appendix.note}</p>
                  ) : null}
                  <button
                    type="button"
                    onClick={() => setViewer({ kind: "appendix" })}
                    className="t-interactive mt-6 block w-full overflow-hidden rounded-xl bg-white p-3 ring-1 ring-white/10 hover:opacity-95 sm:p-5"
                    aria-label="Enlarge real cake slices reference sheet"
                  >
                    <img
                      src={page.appendix.viewUrl}
                      alt={page.appendix.title ?? "Real cake slices reference sheet"}
                      loading="lazy"
                      decoding="async"
                      className="block h-auto w-full"
                    />
                  </button>
                </div>
              </section>
            ) : null}
          </>
        )}
      </main>

      {/* Edit modal in Manage mode */}
      {editing ? (
        <EditAdDialog
          item={editing}
          onClose={() => setEditing(null)}
          onSaved={(updated) => {
            setEditing(null);
            if (page) {
              const next = page.items.map((entry) => (entry.id === updated.id ? updated : entry));
              setValue({ ...page, items: next });
              if (brand !== "all" && !next.some((entry) => entry.brand === brand)) setBrand("all");
            }
          }}
        />
      ) : null}

      {/* Full-screen swipe + pinch-zoom viewer */}
      {viewer?.kind === "ads" && visible[viewer.at] ? (
        <Viewer
          shots={visible.map((item) => ({ url: item.viewUrl, poster: item.thumbUrl, alt: `${item.brand} — ${item.title}` }))}
          at={viewer.at}
          onAt={(at) => setViewer({ kind: "ads", at })}
          onClose={() => setViewer(null)}
        >
          <div className="rounded-2xl bg-[rgba(20,12,7,.62)] px-4 py-2 text-center backdrop-blur-sm">
            <p className="text-caption font-medium text-white">{visible[viewer.at]!.brand}</p>
            <p className="text-micro text-white/80">{visible[viewer.at]!.title}</p>
          </div>
        </Viewer>
      ) : null}

      {viewer?.kind === "appendix" && page?.appendix ? (
        <Viewer
          shots={[{ url: page.appendix.viewUrl, alt: page.appendix.title ?? "Real cake slices reference sheet" }]}
          at={0}
          onAt={() => undefined}
          onClose={() => setViewer(null)}
        >
          <p className="text-caption text-white/80">{page.appendix.title ?? "Real Cake Slices"}</p>
        </Viewer>
      ) : null}
    </div>
  );
}

const INPUT =
  "w-full rounded-lg border border-white/15 bg-zinc-950 px-3 py-2 text-body text-white placeholder:text-zinc-600 focus:border-white/40 focus:outline-none";

function AddAdForm({ onAdded }: { onAdded: () => void }) {
  const [file, setFile] = useState<File | null>(null);
  const [brand, setBrand] = useState("");
  const [title, setTitle] = useState("");
  const [why, setWhy] = useState("");
  const [kinds, setKinds] = useState<BatchKind[]>(["v2", "v3"]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();

  function toggleKind(kind: BatchKind) {
    setKinds((prev) => (prev.includes(kind) ? (prev.length > 1 ? prev.filter((k) => k !== kind) : prev) : [...prev, kind]));
  }

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (!file) return setError("Choose an image file first.");
    const type = uploadTypeOf(file);
    if (!type) return setError("Use a JPEG, PNG or WebP image.");
    if (file.size > SHOWCASE_UPLOAD_MAX_BYTES) return setError("The image must be 8 MB or smaller.");
    setBusy(true);
    setError(undefined);
    try {
      await api.uploadShowcaseAd(file, type, {
        brand: brand.trim(),
        title: title.trim(),
        why: why.trim(),
        kinds,
        ...(kinds.length === 1 && kinds[0] === "v1" ? { loose: true } : {}),
      });
      toast.success("Added to Showcase");
      onAdded();
    } catch (cause: unknown) {
      setError(describeError(cause));
    } finally {
      setBusy(false);
    }
  }

  return (
    <form onSubmit={(event) => void submit(event)} className="mt-4 grid gap-3 border-t border-white/10 pt-4 sm:grid-cols-2">
      <label className="grid gap-1 text-caption text-zinc-400 sm:col-span-2">
        Ad picture (JPEG, PNG or WebP, up to 8 MB)
        <input
          type="file"
          accept=".jpg,.jpeg,.png,.webp"
          onChange={(event) => setFile(event.target.files?.[0] ?? null)}
          className="text-caption text-zinc-300 file:mr-3 file:rounded-full file:border-0 file:bg-white/10 file:px-3 file:py-1.5 file:text-caption file:text-white hover:file:bg-white/20"
        />
      </label>
      <label className="grid gap-1 text-caption text-zinc-400">
        Brand
        <input required maxLength={80} value={brand} onChange={(e) => setBrand(e.target.value)} placeholder="e.g. Oatside" className={INPUT} />
      </label>
      <label className="grid gap-1 text-caption text-zinc-400">
        Headline / Title
        <input required maxLength={200} value={title} onChange={(e) => setTitle(e.target.value)} placeholder="e.g. Last one already?" className={INPUT} />
      </label>
      <label className="grid gap-1 text-caption text-zinc-400 sm:col-span-2">
        Why it works (for AI writers &amp; critics)
        <input required maxLength={500} value={why} onChange={(e) => setWhy(e.target.value)} placeholder="One line on what makes this ad work." className={INPUT} />
      </label>
      <div className="flex flex-wrap items-center gap-3 sm:col-span-2">
        <span className="text-caption text-zinc-400">Reference for:</span>
        {BATCH_KINDS.map((kind) => (
          <label key={kind} className="inline-flex items-center gap-1.5 text-caption text-zinc-300">
            <input type="checkbox" checked={kinds.includes(kind)} onChange={() => toggleKind(kind)} />
            {kind}
          </label>
        ))}
        <button
          type="submit"
          disabled={busy}
          className="ml-auto rounded-full bg-white px-4 py-1.5 text-caption font-medium text-zinc-950 disabled:opacity-50"
        >
          {busy ? "Uploading…" : "Save to Showcase"}
        </button>
      </div>
      {error ? <p className="text-caption text-red-400 sm:col-span-2">{error}</p> : null}
    </form>
  );
}

function EditAdDialog({
  item,
  onClose,
  onSaved,
}: {
  item: ShowcaseItem;
  onClose: () => void;
  onSaved: (item: ShowcaseItem) => void;
}) {
  const [brand, setBrand] = useState(item.brand);
  const [title, setTitle] = useState(item.title);
  const [why, setWhy] = useState(item.why);
  const [kinds, setKinds] = useState<BatchKind[]>(item.kinds);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();

  function toggleKind(kind: BatchKind) {
    setKinds((prev) => (prev.includes(kind) ? (prev.length > 1 ? prev.filter((k) => k !== kind) : prev) : [...prev, kind]));
  }

  async function submit(event: FormEvent) {
    event.preventDefault();
    setBusy(true);
    setError(undefined);
    try {
      const updated = await api.updateShowcaseItem(item.id, {
        brand: brand.trim(),
        title: title.trim(),
        why: why.trim(),
        kinds,
      });
      toast.success("Showcase ad updated");
      onSaved(updated);
    } catch (cause: unknown) {
      setError(describeError(cause));
    } finally {
      setBusy(false);
    }
  }

  const [open, setOpen] = useState(false);
  const dialogRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const previous = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const raf = requestAnimationFrame(() => {
      setOpen(true);
      dialogRef.current?.querySelector<HTMLElement>("input, button")?.focus();
    });
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape" && !event.isComposing) {
        event.preventDefault();
        onClose();
        return;
      }
      if (event.key !== "Tab" || !dialogRef.current) return;
      const focusable = Array.from(
        dialogRef.current.querySelectorAll<HTMLElement>('button:not([disabled]), input:not([disabled]), [tabindex]:not([tabindex="-1"])'),
      );
      if (focusable.length === 0) return;
      const first = focusable[0]!;
      const last = focusable[focusable.length - 1]!;
      if (event.shiftKey && document.activeElement === first) {
        event.preventDefault();
        last.focus();
      } else if (!event.shiftKey && document.activeElement === last) {
        event.preventDefault();
        first.focus();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => {
      cancelAnimationFrame(raf);
      window.removeEventListener("keydown", onKeyDown);
      previous?.focus();
    };
  }, [onClose]);

  return (
    <div className={`t-modal-backdrop fixed inset-0 z-50 flex items-center justify-center overflow-y-auto bg-black/75 p-4 backdrop-blur-sm ${open ? "is-open" : ""}`}>
      <div
        ref={dialogRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby="edit-showcase-ad-title"
        className={`t-modal my-auto max-h-[90dvh] w-full max-w-md overflow-y-auto rounded-2xl border border-white/15 bg-zinc-950 p-5 shadow-2xl ${open ? "is-open" : ""}`}
      >
        <div className="flex items-center justify-between">
          <h3 id="edit-showcase-ad-title" className="text-subtitle font-medium text-white">Edit Showcase Ad</h3>
          <button type="button" onClick={onClose} aria-label="Close" className="rounded p-1 text-zinc-400 hover:text-white">
            <X className="size-4" />
          </button>
        </div>
        <form onSubmit={(event) => void submit(event)} className="mt-4 grid gap-3">
          <label className="grid gap-1 text-caption text-zinc-400">
            Brand
            <input required maxLength={80} value={brand} onChange={(e) => setBrand(e.target.value)} className={INPUT} />
          </label>
          <label className="grid gap-1 text-caption text-zinc-400">
            Title
            <input required maxLength={200} value={title} onChange={(e) => setTitle(e.target.value)} className={INPUT} />
          </label>
          <label className="grid gap-1 text-caption text-zinc-400">
            Why it works
            <input required maxLength={500} value={why} onChange={(e) => setWhy(e.target.value)} className={INPUT} />
          </label>
          <div className="flex items-center gap-3">
            <span className="text-caption text-zinc-400">Reference for:</span>
            {BATCH_KINDS.map((kind) => (
              <label key={kind} className="inline-flex items-center gap-1.5 text-caption text-zinc-300">
                <input type="checkbox" checked={kinds.includes(kind)} onChange={() => toggleKind(kind)} />
                {kind}
              </label>
            ))}
          </div>
          {error ? <p className="text-caption text-red-400">{error}</p> : null}
          <div className="mt-2 flex justify-end gap-2">
            <button type="button" onClick={onClose} className="rounded-full px-3.5 py-1.5 text-caption text-zinc-400 hover:text-white">
              Cancel
            </button>
            <button
              type="submit"
              disabled={busy}
              className="rounded-full bg-white px-4 py-1.5 text-caption font-medium text-zinc-950 disabled:opacity-50"
            >
              {busy ? "Saving…" : "Save"}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
