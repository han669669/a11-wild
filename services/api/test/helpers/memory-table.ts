import type { Item, Table } from "../../src/store/table.js";

/** The table contract, held in a Map. */
export class MemoryTable implements Table {
  /** Every stored item. A test reads it to prove what was never stored. */
  readonly items = new Map<string, Item>();

  private key(pk: string, sk: string): string {
    return `${pk}\u0000${sk}`;
  }

  async get<T extends Item>(pk: string, sk: string): Promise<T | undefined> {
    const item = this.items.get(this.key(pk, sk));
    return item ? (structuredClone(item) as T) : undefined;
  }

  async put(
    item: Item,
    options: { ifNotExists?: boolean; ifNotExistsAttribute?: string; ifEquals?: { attribute: string; value: string | number } } = {},
  ): Promise<boolean> {
    const key = this.key(item.pk, item.sk);
    if (options.ifNotExists && this.items.has(key)) return false;
    if (options.ifNotExistsAttribute && this.items.get(key)?.[options.ifNotExistsAttribute] !== undefined) return false;
    if (options.ifEquals && this.items.get(key)?.[options.ifEquals.attribute] !== options.ifEquals.value) return false;
    this.items.set(key, structuredClone(item));
    return true;
  }

  async delete(pk: string, sk: string, options: { ifEquals?: { attribute: string; value: string } } = {}): Promise<boolean> {
    const { ifEquals } = options;
    if (ifEquals && this.items.get(this.key(pk, sk))?.[ifEquals.attribute] !== ifEquals.value) return false;
    this.items.delete(this.key(pk, sk));
    return true;
  }

  async query<T extends Item>(pk: string, options: { prefix?: string } = {}): Promise<T[]> {
    const { prefix } = options;
    const result: T[] = [];
    for (const item of this.items.values()) {
      if (item.pk !== pk) continue;
      if (prefix && !item.sk.startsWith(prefix)) continue;
      result.push(structuredClone(item) as T);
    }
    return result;
  }

  async add(pk: string, sk: string, attribute: string, amount: number, options: { ceiling?: number } = {}): Promise<boolean> {
    const key = this.key(pk, sk);
    const item = this.items.get(key) ?? { pk, sk };
    const next = (typeof item[attribute] === "number" ? item[attribute] : 0) + amount;
    if (options.ceiling !== undefined && next > options.ceiling) return false;
    this.items.set(key, { ...item, [attribute]: next });
    return true;
  }

  async set(pk: string, sk: string, attribute: string, value: unknown, options: { ifExists?: boolean } = {}): Promise<boolean> {
    return this.patch(pk, sk, { [attribute]: value }, options);
  }

  async patch(
    pk: string,
    sk: string,
    fields: Record<string, unknown>,
    options: { ifExists?: boolean; ifEquals?: { attribute: string; value: string | number } } = {},
  ): Promise<boolean> {
    const key = this.key(pk, sk);
    const item = this.items.get(key);
    if (options.ifExists && !item) return false;
    if (options.ifEquals && item?.[options.ifEquals.attribute] !== options.ifEquals.value) return false;
    const next: Item = { ...(item ?? { pk, sk }) };
    for (const [attribute, value] of Object.entries(fields)) next[attribute] = structuredClone(value);
    this.items.set(key, next);
    return true;
  }
}
