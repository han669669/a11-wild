import type { BatchLine, BrandSummary } from "@a11-wild/shared";

export type BrandFilter = "all" | "needs_you" | "in_work";

export interface EnrichedBrand extends BrandSummary {
  asked: number;
  inWork: number;
  nameLower: string;
  productNamesLower: string[];
}

export interface IndexedBrands {
  enriched: EnrichedBrand[];
  counts: { all: number; needs_you: number; in_work: number };
  duplicateNames: Set<string>;
}

/** Single-pass O(N_brands + N_batches) brand enrichment + pre-sorted order, independent of search keystrokes. */
export function indexBrands(
  brands: readonly BrandSummary[],
  attentionBatches: readonly BatchLine[] | undefined,
  isOwner: boolean,
): IndexedBrands {
  const byBrand = new Map<string, { asked: number; inWork: number }>();
  for (const line of attentionBatches ?? []) {
    if (line.batch.test || line.batch.purpose === "outreach" || line.who === "nobody") continue;
    const stats = byBrand.get(line.brand.id) ?? { asked: 0, inWork: 0 };
    if (isOwner && line.who === "owner") stats.asked += 1;
    else stats.inWork += 1;
    byBrand.set(line.brand.id, stats);
  }

  const nameCounts = new Map<string, number>();
  for (const entry of brands) {
    const key = entry.brand.name.trim().toLowerCase();
    nameCounts.set(key, (nameCounts.get(key) ?? 0) + 1);
  }
  const duplicateNames = new Set<string>();
  for (const [key, n] of nameCounts) {
    if (n > 1) duplicateNames.add(key);
  }

  let needsYou = 0;
  let inWorkCount = 0;
  const enriched: EnrichedBrand[] = brands.map((entry) => {
    const stats = byBrand.get(entry.brand.id);
    const asked = stats?.asked ?? 0;
    const inWork = stats?.inWork ?? 0;
    if (asked > 0) needsYou += 1;
    if (asked > 0 || inWork > 0) inWorkCount += 1;
    return {
      ...entry,
      asked,
      inWork,
      nameLower: entry.brand.name.toLowerCase(),
      productNamesLower: entry.products.map((product) => product.name.toLowerCase()),
    };
  });

  // Sort once when brands or attention changes; filtering preserves this order without re-sorting per keystroke.
  enriched.sort((a, b) => {
    if (a.asked !== b.asked) return b.asked - a.asked;
    if (a.inWork !== b.inWork) return b.inWork - a.inWork;
    return a.brand.name.localeCompare(b.brand.name);
  });

  return {
    enriched,
    counts: { all: enriched.length, needs_you: needsYou, in_work: inWorkCount },
    duplicateNames,
  };
}

/** O(N_brands) keystroke filter over pre-indexed, pre-sorted brands. */
export function filterBrands(enriched: readonly EnrichedBrand[], query: string, filter: BrandFilter): EnrichedBrand[] {
  const needle = query.trim().toLowerCase();
  if (!needle && filter === "all") return enriched as EnrichedBrand[];
  return enriched.filter((entry) => {
    if (filter === "needs_you" && entry.asked === 0) return false;
    if (filter === "in_work" && entry.asked === 0 && entry.inWork === 0) return false;
    if (!needle) return true;
    return entry.nameLower.includes(needle) || entry.productNamesLower.some((name) => name.includes(needle));
  });
}
