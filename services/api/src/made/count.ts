import type { Made } from "@a11-wild/shared";
import type { Table } from "../store/table.js";

const PK = "STATS";
const SK = "made";
const EXT_PREFIX = "made#ext#";

type MadeItem = { pk: string; sk: string; images?: number; count?: number };

/**
 * The pictures the image models returned before the studio kept its own count: 1,075 on Replicate's
 * invoices and 505 in fal's activity, read on 23-11-2026 (docs/decisions.md). It holds the work of the
 * earlier tools on the same two accounts, and this studio's own up to that day.
 */
export const MADE_BEFORE = 1580;

/** The count of the pictures a model returned. It goes up by one when a render ends with its picture, or via an idempotent external-batch record. */
export class MadeCount {
  constructor(
    private readonly table: Table,
    private readonly references: { count(): Promise<number> },
  ) {}

  async one(): Promise<void> {
    await this.table.add(PK, SK, "images", 1);
  }

  /**
   * Records images generated outside the studio (e.g. another fal.ai tool) under an idempotency key.
   * Uses a single conditional put so SDK or caller retries never double-count the batch.
   * Returns true when recorded, false when that key was already recorded.
   */
  async add(count: number, key: string): Promise<boolean> {
    if (!Number.isInteger(count) || count < 1) {
      throw new RangeError("count must be a positive integer");
    }
    const clean = key.trim();
    if (!clean) {
      throw new RangeError("key must be non-empty");
    }
    return this.table.put({ pk: PK, sk: `${EXT_PREFIX}${clean}`, count }, { ifNotExists: true });
  }

  async read(): Promise<Made> {
    const [items, chosen] = await Promise.all([this.table.query<MadeItem>(PK, { prefix: SK }), this.references.count()]);
    let counted = 0;
    for (const item of items) {
      if (item.sk === SK) counted += item.images ?? 0;
      else if (item.sk.startsWith(EXT_PREFIX)) counted += item.count ?? 0;
    }
    return { images: MADE_BEFORE + counted, chosen };
  }
}
