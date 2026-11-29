import { randomUUID } from "node:crypto";
import type { BatchKind, Reference } from "@a11-wild/shared";
import { type Item, record, type Table } from "../store/table.js";

const PK = "REFS";
export const REFERENCES_MAX = 60;

const compareRefs = (a: Reference, b: Reference): number =>
  (a.order ?? Number.MAX_SAFE_INTEGER) - (b.order ?? Number.MAX_SAFE_INTEGER) ||
  a.addedAt.localeCompare(b.addedAt) ||
  a.id.localeCompare(b.id);

/** The owner's reference ads: the bar a writer and a critic hold new work against, and the owner's showcase. */
export class References {
  constructor(
    private readonly table: Table,
    private readonly now: () => Date,
  ) {}

  async add(input: Omit<Reference, "id" | "addedAt">): Promise<Reference> {
    const saved: Reference = { ...input, id: randomUUID(), addedAt: this.now().toISOString() };
    await this.table.put({ pk: PK, sk: saved.id, ...saved });
    return saved;
  }

  /** All references, in showcase order (then oldest first). */
  async all(): Promise<Reference[]> {
    const items = await this.table.query<Item & Reference>(PK);
    return items.map((item) => record<Reference>(item)).sort(compareRefs);
  }

  async get(id: string): Promise<Reference | undefined> {
    const item = await this.table.get<Item & Reference>(PK, id);
    return item ? record<Reference>(item) : undefined;
  }

  /** The references of one kind of ad, in showcase order (then oldest first), so the order is the same on every read. */
  async of(kind: BatchKind): Promise<Reference[]> {
    return (await this.all()).filter((reference) => reference.kinds.includes(kind));
  }

  async update(
    id: string,
    patch: Partial<Pick<Reference, "brand" | "title" | "why" | "kinds" | "loose" | "order">>,
  ): Promise<Reference | undefined> {
    const existing = await this.get(id);
    if (!existing) return undefined;
    const next: Reference = {
      ...existing,
      ...(patch.brand !== undefined ? { brand: patch.brand } : {}),
      ...(patch.title !== undefined ? { title: patch.title } : {}),
      ...(patch.why !== undefined ? { why: patch.why } : {}),
      ...(patch.kinds !== undefined ? { kinds: [...new Set(patch.kinds)] } : {}),
      ...(patch.order !== undefined ? { order: patch.order } : {}),
    };
    if (patch.loose === true) {
      next.loose = true;
    } else if (patch.loose === false) {
      delete next.loose;
    }
    await this.table.put({ pk: PK, sk: next.id, ...next });
    return next;
  }

  async remove(id: string): Promise<Reference | undefined> {
    const existing = await this.get(id);
    if (!existing) return undefined;
    await this.table.delete(PK, id);
    return existing;
  }

  async reorder(ids: string[]): Promise<Reference[]> {
    const existing = await this.all();
    const byId = new Map(existing.map((ref) => [ref.id, ref]));
    const ordered: Reference[] = [];
    const seen = new Set<string>();
    for (const id of ids) {
      const found = byId.get(id);
      if (found && !seen.has(id)) {
        seen.add(id);
        ordered.push(found);
      }
    }
    for (const ref of existing) {
      if (!seen.has(ref.id)) ordered.push(ref);
    }
    await Promise.all(ordered.map((ref, index) => this.table.set(PK, ref.id, "order", index, { ifExists: true })));
    return this.all();
  }

  async count(): Promise<number> {
    return (await this.table.query(PK)).length;
  }
}
