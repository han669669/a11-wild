import type { BatchLine, BrandPage, Fact, Measure } from "@a11-wild/shared";
import { useCallback, useState } from "react";
import { Link, useNavigate, useParams } from "react-router";
import { Batches } from "@/components/batches";
import { CanonCard, FIELD } from "@/components/canon-card";
import { Loading, OutLink } from "@/components/loading";
import { Ask, Card, Empty, Fold, PageHeader, Section } from "@/components/page";
import { Badge } from "@/components/ui/badge";
import { Banner, BannerTitle } from "@/components/ui/banner";
import { Button } from "@/components/ui/button";
import { api, describeError } from "@/lib/api";
import { useAttention } from "@/lib/attention";
import { useMe } from "@/lib/session";
import { toast } from "@/lib/toast";
import { useLoad } from "@/lib/use-load";
import { when } from "@/lib/when";

export function Brand() {
  const { brandId = "" } = useParams();
  const navigate = useNavigate();
  const isOwner = useMe().role === "owner";
  const { value: page, error, reload } = useLoad(useCallback(() => api.brand(brandId), [brandId]));
  const attention = useAttention().value;
  const [removing, setRemoving] = useState(false);

  if (page === undefined) return <Loading error={error} />;
  const { brand, logoUrl, products, batches, canon, canonVersions, notes } = page;
  const lines = attention?.batches.filter((line) => line.brand.id === brand.id);
  const canRemove = isOwner && products.length === 0 && batches.length === 0 && notes.length === 0 && canon.version === 0;

  async function removeBrand() {
    if (!window.confirm(`Remove empty brand "${brand.name}"? This cannot be undone.`)) return;
    setRemoving(true);
    try {
      await api.deleteBrand(brand.id);
      toast.success("Brand removed", { id: `brand-delete-${brand.id}` });
      void navigate("/brands", { replace: true });
    } catch (cause) {
      toast.error(describeError(cause), { id: `brand-delete-${brand.id}` });
      setRemoving(false);
    }
  }

  return (
    <>
      <div className="mb-4 flex items-center justify-between gap-3 text-caption">
        <Link to="/brands" className="text-muted-foreground underline underline-offset-4 hover:text-foreground">
          Brands
        </Link>
        {canRemove ? (
          <Button type="button" size="compact" variant="ghost" disabled={removing} onClick={() => void removeBrand()}>
            {removing ? "Removing" : "Remove empty brand"}
          </Button>
        ) : null}
      </div>
      <PageHeader title={brand.name} lead="What is in work for this brand, then your choices, its kit and what the studio can prove about each product." />
      <Work batches={batches} lines={lines} isOwner={isOwner} />

      <Section title="What you chose" count={notes.length}>
        <p className="mb-3 max-w-2xl text-caption text-muted-foreground">
          Your choices for {brand.name}, in your words: which pack to show, what to leave out. The next batch of this brand reads them. They are not product facts, and copy may not state them.
        </p>
        {isOwner ? <NoteForm brandId={brand.id} reload={reload} /> : null}
        {notes.length === 0 ? (
          <Empty>Nothing yet for this brand.</Empty>
        ) : (
          <ul className="grid gap-2">
            {notes.map((note) => (
              <li key={note.id}>
                <Card className="py-4">
                  <p className="text-body whitespace-pre-line">{note.note}</p>
                  {note.ownerSaid !== note.note ? <p className="mt-1 text-caption whitespace-pre-line text-muted-foreground">You said: {note.ownerSaid}</p> : null}
                  <p className="mt-1 text-caption text-muted-foreground">
                    {when(note.at)}
                    {note.batchId ? (
                      <>
                        {" · "}
                        <Link to={`/batches/${note.batchId}`} className="underline underline-offset-2">
                          the batch it came from
                        </Link>
                      </>
                    ) : null}
                  </p>
                </Card>
              </li>
            ))}
          </ul>
        )}
      </Section>

      <Section title="Rules for this brand">
        <CanonCard
          scope={{ kind: "brand", brandId: brand.id }}
          canon={canon}
          versions={canonVersions}
          isOwner={isOwner}
          empty={`No rule yet for ${brand.name} alone. Rules here reach only this brand's batches.`}
          reload={reload}
        />
      </Section>

      <Section title="Kit">
        <Card className="grid gap-5 sm:grid-cols-[auto_1fr]">
          <div className="flex size-24 items-center justify-center rounded-lg bg-(--tint)">
            {logoUrl ? <img src={logoUrl} alt={`${brand.name} logo`} className="max-h-16 max-w-16 object-contain" /> : <span className="text-caption text-muted-foreground">No logo</span>}
          </div>
          <dl className="grid content-start gap-x-4 gap-y-2 text-caption sm:grid-cols-[auto_1fr]">
            <dt className="text-muted-foreground">Home page</dt>
            <dd>
              <OutLink href={brand.url}>{brand.url}</OutLink>
            </dd>
            <dt className="text-muted-foreground">Colours</dt>
            <dd className="flex flex-wrap gap-x-4 gap-y-1">
              {brand.palette.length === 0
                ? "None chosen"
                : brand.palette.map((colour) => (
                    <span key={`${colour.role}${colour.hex}`} className="flex items-center gap-1.5">
                      <span className="size-3.5 rounded-full border border-border" style={{ backgroundColor: colour.hex }} aria-hidden="true" />
                      <span className="font-mono">{colour.hex}</span>
                      <span className="text-muted-foreground">{colour.note ?? colour.role}</span>
                    </span>
                  ))}
            </dd>
            <dt className="text-muted-foreground">Fonts</dt>
            <dd>
              {brand.fonts.length === 0 ? "None chosen" : brand.fonts.join(", ")}
              {brand.fontFiles && brand.fontFiles.length > 0 ? (
                <span className="block text-muted-foreground">Files held: {brand.fontFiles.map((file) => `${file.family} ${file.weight}`).join(", ")}</span>
              ) : null}
            </dd>
            {brand.voice ? (
              <>
                <dt className="text-muted-foreground">Voice</dt>
                <dd className="whitespace-pre-line">{brand.voice}</dd>
              </>
            ) : null}
            {brand.neverSay?.length ? (
              <>
                <dt className="text-muted-foreground">Never says</dt>
                <dd>
                  <ul className="list-disc pl-4">
                    {brand.neverSay.map((line) => (
                      <li key={line}>{line}</li>
                    ))}
                  </ul>
                </dd>
              </>
            ) : null}
            {brand.notes ? (
              <>
                <dt className="text-muted-foreground">Notes</dt>
                <dd className="whitespace-pre-line">{brand.notes}</dd>
              </>
            ) : null}
          </dl>
        </Card>
      </Section>

      {products.length === 0 ? (
        <Section title="Products">
          <Empty>No product yet. Ask your agent to read one of this brand's product pages.</Empty>
        </Section>
      ) : (
        products.map((entry) => <ProductSection key={entry.product.id} entry={entry} />)
      )}

      <Rest lines={lines} />
    </>
  );
}

const aside = (line: BatchLine) => line.batch.test === true || line.batch.purpose === "outreach";
const open = (line: BatchLine) => !aside(line) && line.who !== "nobody";

/** The brand's batches that move: what is asked of the owner first, then what an agent is at. */
function Work({ batches, lines, isOwner }: { batches: BrandPage["batches"]; lines: BatchLine[] | undefined; isOwner: boolean }) {
  // Without the read of who acts next, the batches are still listed, by their state.
  if (lines === undefined) {
    return (
      <Section title="Batches" count={batches.length}>
        {batches.length === 0 ? <Empty>No batch yet for this brand. Your agent starts one when you give it a product of this brand.</Empty> : <Plain batches={batches} />}
      </Section>
    );
  }
  const asked = isOwner ? lines.filter((line) => line.who === "owner") : [];
  const inWork = lines.filter((line) => open(line) && !asked.includes(line));
  return (
    <>
      {asked.length > 0 ? (
        <Section title="Needs you" count={asked.length}>
          <ul className="grid gap-3">
            {asked.map((line) =>
              line.chat ? (
                <Ask key={line.batch.id} about={`${line.batch.label ?? "Batch"} · ${line.product.name}`} ask={line.text} to={line.to} where="Your agent asks you in chat." />
              ) : (
                <Ask key={line.batch.id} about={`${line.batch.label ?? "Batch"} · ${line.product.name}`} ask={line.text} to={line.to} action={line.to.endsWith("/concepts") ? "Open the concepts" : "Open the board"} />
              ),
            )}
          </ul>
        </Section>
      ) : null}
      <Section title="In work" count={inWork.length}>
        {inWork.length === 0 ? <Empty>No batch is in work for this brand. Your agent starts one when you give it a product of this brand.</Empty> : <Batches lines={inWork} ofBrand />}
      </Section>
    </>
  );
}

/** The brand's batches that ask nothing: done, made for outreach, or a test. Folded, at the foot of the page. */
function Rest({ lines }: { lines: BatchLine[] | undefined }) {
  const rest = lines?.filter((line) => !open(line)) ?? [];
  if (rest.length === 0) return null;
  return (
    <div className="mt-10">
      <Fold title="Done, outreach and test batches" count={rest.length}>
        <Batches lines={rest} ofBrand />
      </Fold>
    </div>
  );
}

function Plain({ batches }: { batches: BrandPage["batches"] }) {
  return (
    <ul className="grid gap-3">
      {batches.map((batch) => (
        <li key={batch.id}>
          <Card className="flex flex-wrap items-center gap-x-4 gap-y-1">
            <Link to={`/batches/${batch.id}`} className="text-body font-medium underline underline-offset-2">
              {batch.label ?? "Batch"}
            </Link>
            <Badge variant="dot" color={batch.state === "done" ? "green" : "amber"}>
              {batch.state.replace("_", " ")}
            </Badge>
            <span className="text-caption text-muted-foreground">Started {when(batch.createdAt)}</span>
          </Card>
        </li>
      ))}
    </ul>
  );
}

const FACTS_SHOWN = 3;

/** A product's facts. The first few are shown; a long list opens at a click. */
function Facts({ facts }: { facts: Fact[] }) {
  const [all, setAll] = useState(false);
  const shown = all ? facts : facts.slice(0, FACTS_SHOWN);
  return (
    <Card>
      <h3 className="text-body font-medium">
        Facts <span className="text-caption font-normal text-muted-foreground">{facts.length}</span>
      </h3>
      {facts.length === 0 ? (
        <p className="mt-2 text-caption text-muted-foreground">No fact yet. A fact is kept only when its exact words are on the page it names.</p>
      ) : (
        <>
          <p className="mt-1 text-caption text-muted-foreground">Copy and pictures may state only these.</p>
          <ul className="mt-3 grid gap-4">
            {shown.map((fact) => (
              <li key={fact.id} className="text-caption">
                <p className="text-body">{fact.claim}</p>
                <blockquote className="mt-1 border-l-2 border-border pl-3 text-muted-foreground">“{fact.quote}”</blockquote>
                <p className="mt-1 text-muted-foreground">
                  <OutLink href={fact.url}>{fact.url}</OutLink> · checked {when(fact.checkedAt)}
                </p>
              </li>
            ))}
          </ul>
          {facts.length > FACTS_SHOWN ? (
            <Button type="button" variant="ghost" size="compact" className="mt-3" aria-expanded={all} onClick={() => setAll((was) => !was)}>
              {all ? `Show the first ${FACTS_SHOWN} only` : `Show all ${facts.length} facts`}
            </Button>
          ) : null}
        </>
      )}
    </Card>
  );
}

function ProductSection({ entry }: { entry: BrandPage["products"][number] }) {
  const { product, facts, truthSheet } = entry;
  return (
    <Section title={product.name}>
      <div className="grid gap-3">
        <Card>
          <p className="text-caption text-muted-foreground">
            Product page: <OutLink href={product.url}>{product.url}</OutLink>
          </p>
          {product.photos.length > 0 ? (
            <ul className="mt-4 flex flex-wrap gap-3">
              {product.photos.map((photo) => (
                <li key={photo.key} className="w-28">
                  <img src={photo.viewUrl} alt={`${product.name}, ${photo.kind} photo`} className="aspect-square w-full rounded-lg bg-(--tint) object-contain" />
                  <span className="mt-1 block text-caption text-muted-foreground">{photo.what ?? (photo.kind === "pack" ? "As sold" : photo.kind === "food" ? "The food" : "A prop")}</span>
                </li>
              ))}
            </ul>
          ) : null}
        </Card>

        <Card>
          <h3 className="text-body font-medium">
            Truth sheet
            {truthSheet ? <span className="ml-2 text-caption font-normal text-muted-foreground">Version {truthSheet.version}</span> : null}
          </h3>
          {truthSheet === null ? (
            <p className="mt-2 text-caption text-muted-foreground">Not written yet. It is saved when a batch starts for this product.</p>
          ) : (
            <>
              <dl className="mt-3 grid gap-x-4 gap-y-2 text-caption sm:grid-cols-[auto_1fr]">
                <dt className="text-muted-foreground">Shape</dt>
                <dd>{truthSheet.shape}</dd>
                <dt className="text-muted-foreground">Packaging</dt>
                <dd>{truthSheet.packaging}</dd>
                {truthSheet.food ? (
                  <>
                    <dt className="text-muted-foreground">Food</dt>
                    <dd>{truthSheet.food.proportions}</dd>
                  </>
                ) : null}
              </dl>
              {truthSheet.measures.length > 0 ? (
                <ul className="mt-4 grid gap-2">
                  {truthSheet.measures.map((measure) => (
                    <MeasureRow key={measure.name} measure={measure} />
                  ))}
                </ul>
              ) : null}
            </>
          )}
        </Card>

        <Facts facts={facts} />
      </div>
    </Section>
  );
}

function MeasureRow({ measure }: { measure: Measure }) {
  return (
    <li className="flex flex-wrap items-baseline gap-x-3 gap-y-1 text-caption">
      <span className="text-muted-foreground">{measure.name}</span>
      <span className="font-mono text-body">
        {measure.value} {measure.unit}
      </span>
      {measure.source ? (
        <span className="text-muted-foreground">
          “{measure.source.quote}” · <OutLink href={measure.source.url}>source</OutLink>
        </span>
      ) : (
        <Badge color="amber">unverified</Badge>
      )}
    </li>
  );
}

/** The owner types a choice for this brand himself, so what is saved is his own words. */
function NoteForm({ brandId, reload }: { brandId: string; reload: () => Promise<void> }) {
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();

  async function save(event: React.FormEvent) {
    event.preventDefault();
    setBusy(true);
    setError(undefined);
    try {
      await api.brandNote(brandId, note);
      await reload();
      setNote("");
      toast.success("Brand choice saved");
    } catch (cause) {
      const msg = describeError(cause);
      setError(msg);
      toast.error(msg);
    } finally {
      setBusy(false);
    }
  }

  return (
    <form onSubmit={save} className="mb-3 grid gap-2">
      {error ? (
        <Banner status="error">
          <BannerTitle>{error}</BannerTitle>
        </Banner>
      ) : null}
      <div className="flex flex-wrap items-end gap-2">
        <label className="grid min-w-0 flex-1 basis-64 gap-1.5 text-caption text-muted-foreground">
          A choice for this brand
          <input value={note} onChange={(event) => setNote(event.target.value)} maxLength={500} className={`${FIELD} text-foreground`} required />
        </label>
        <Button type="submit" variant="secondary" size="compact" loading={busy}>
          Keep it
        </Button>
      </div>
    </form>
  );
}
