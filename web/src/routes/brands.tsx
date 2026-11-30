import { useMemo, useState } from "react";
import { Link } from "react-router";
import { FIELD } from "@/components/canon-card";
import { Loading } from "@/components/loading";
import { Card, Empty, PageHeader, Waiting } from "@/components/page";
import { Button } from "@/components/ui/button";
import { api } from "@/lib/api";
import { useAttention } from "@/lib/attention";
import { useMe } from "@/lib/session";
import { useQuery } from "@/lib/query";
import { cn } from "@/lib/utils";
import { when } from "@/lib/when";

type Filter = "all" | "needs_you" | "in_work";

export function Brands() {
  const { value: brands, error, signedOut, reload } = useQuery("brands", api.brands);
  const isOwner = useMe().role === "owner";
  const [query, setQuery] = useState("");
  const [filter, setFilter] = useState<Filter>("all");
  const attentionBatches = useAttention().value?.batches;

  const { items, counts, duplicateNames } = useMemo(() => {
    const moving = (attentionBatches ?? []).filter((line) => !line.batch.test && line.batch.purpose !== "outreach" && line.who !== "nobody");
    const list = brands ?? [];
    const nameCounts = new Map<string, number>();
    for (const entry of list) {
      const key = entry.brand.name.trim().toLowerCase();
      nameCounts.set(key, (nameCounts.get(key) ?? 0) + 1);
    }
    const dups = new Set([...nameCounts.entries()].filter(([, n]) => n > 1).map(([k]) => k));
    const enriched = list.map((entry) => {
      const own = moving.filter((line) => line.brand.id === entry.brand.id);
      const asked = isOwner ? own.filter((line) => line.who === "owner").length : 0;
      const inWork = own.length - asked;
      return { ...entry, asked, inWork };
    });
    const needle = query.trim().toLowerCase();
    const filtered = enriched
      .filter((entry) => {
        if (filter === "needs_you" && entry.asked === 0) return false;
        if (filter === "in_work" && entry.asked === 0 && entry.inWork === 0) return false;
        if (!needle) return true;
        return (
          entry.brand.name.toLowerCase().includes(needle) ||
          entry.products.some((product) => product.name.toLowerCase().includes(needle))
        );
      })
      .sort((a, b) => {
        if (a.asked !== b.asked) return b.asked - a.asked;
        if (a.inWork !== b.inWork) return b.inWork - a.inWork;
        return a.brand.name.localeCompare(b.brand.name);
      });
    return {
      items: filtered,
      counts: {
        all: enriched.length,
        needs_you: enriched.filter((e) => e.asked > 0).length,
        in_work: enriched.filter((e) => e.asked > 0 || e.inWork > 0).length,
      },
      duplicateNames: dups,
    };
  }, [brands, attentionBatches, isOwner, query, filter]);

  const filterOptions: { id: Filter; label: string; count: number }[] = [
    { id: "all", label: "All", count: counts.all },
    ...(isOwner ? [{ id: "needs_you" as const, label: "Needs you", count: counts.needs_you }] : []),
    { id: "in_work", label: "Active", count: counts.in_work },
  ];

  return (
    <>
      <PageHeader title="Brands" lead="Each brand the studio knows, sorted with what needs you first." />
      {brands === undefined ? (
        <Loading error={error} signedOut={signedOut} onRetry={() => void reload()} />
      ) : brands.length === 0 ? (
        <Empty>No brand yet. Ask your agent to read a brand's home page; you choose the logo and colours it finds.</Empty>
      ) : (
        <>
          <div className="mb-5 flex flex-wrap items-center gap-3">
            <label className="min-w-0 flex-1 basis-56">
              <span className="sr-only">Search brands or products</span>
              <input
                type="search"
                value={query}
                onChange={(event) => setQuery(event.target.value)}
                placeholder={`Search ${brands.length} brands or products…`}
                className={`${FIELD} text-foreground`}
              />
            </label>
            <div role="group" aria-label="Filter brands" className="flex flex-wrap items-center gap-1.5">
              {filterOptions.map((opt) => (
                <button
                  key={opt.id}
                  type="button"
                  aria-pressed={filter === opt.id}
                  onClick={() => setFilter(opt.id)}
                  className={cn(
                    "rounded-md border px-3 py-1.5 text-caption font-medium transition-colors",
                    filter === opt.id ? "border-foreground bg-foreground text-background" : "border-border bg-card text-muted-foreground hover:text-foreground",
                  )}
                >
                  {opt.label} <span className="ml-0.5 tabular-nums opacity-75">{opt.count}</span>
                </button>
              ))}
            </div>
          </div>

          {items.length === 0 ? (
            <Empty>
              No brand matches your search or filter.{" "}
              <Button
                type="button"
                variant="tertiary"
                size="compact"
                className="ml-1"
                onClick={() => {
                  setQuery("");
                  setFilter("all");
                }}
              >
                Clear filters
              </Button>
            </Empty>
          ) : (
            <ul className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              {items.map(({ brand, logoUrl, products, asked, inWork }) => {
                const isDup = duplicateNames.has(brand.name.trim().toLowerCase());
                return (
                  <li key={brand.id}>
                    <Link to={`/brands/${brand.id}`} className="block rounded-xl focus-visible:outline-2 focus-visible:outline-offset-2">
                      <Card className="flex items-center gap-4 transition-colors hover:bg-(--tint)">
                        <div className="flex size-12 shrink-0 items-center justify-center rounded-lg bg-(--tint)">
                          {logoUrl ? <img src={logoUrl} alt="" className="max-h-9 max-w-9 object-contain" /> : <span className="text-caption font-semibold text-muted-foreground">{brand.name.slice(0, 2).toUpperCase()}</span>}
                        </div>
                        <div className="min-w-0 flex-1">
                          <span className="flex items-center gap-2">
                            <span className="truncate text-subtitle font-medium">{brand.name}</span>
                            <Waiting count={asked} className="shrink-0" />
                          </span>
                          <span className="block truncate text-caption text-muted-foreground">
                            {products.length === 0 ? "No product yet" : products.map((product) => product.name).join(", ")}
                          </span>
                          {isDup ? (
                            <span className="mt-0.5 block text-micro text-muted-foreground">
                              {products.length} {products.length === 1 ? "product" : "products"} · added {when(brand.createdAt)}
                            </span>
                          ) : null}
                          <Moves asked={asked} inWork={inWork} />
                        </div>
                      </Card>
                    </Link>
                  </li>
                );
              })}
            </ul>
          )}
        </>
      )}
    </>
  );
}

/** What moves for a brand, in a few words. Nothing is said for a brand at rest. */
function Moves({ asked, inWork }: { asked: number; inWork: number }) {
  const parts = [asked > 0 ? `${asked} ${asked === 1 ? "batch waits" : "batches wait"} for you` : "", inWork > 0 ? `${inWork} in work` : ""].filter(Boolean);
  if (parts.length === 0) return null;
  return <span className="mt-1 block text-caption font-medium text-foreground">{parts.join(" · ")}</span>;
}
