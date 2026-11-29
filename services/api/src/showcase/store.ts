import type { ShowcaseMedia } from "@a11-wild/shared";
import { type Item, record, type Table } from "../store/table.js";

const PK = "SHOWCASE";
const SK = "media";

/** Holds showcase-only media (showreel video and appendix sheet), separate from AI references. */
export class ShowcaseStore {
  constructor(private readonly table: Table) {}

  async get(): Promise<ShowcaseMedia> {
    const item = await this.table.get<Item & ShowcaseMedia>(PK, SK);
    return item ? record<ShowcaseMedia>(item) : {};
  }

  async save(media: ShowcaseMedia): Promise<void> {
    await this.table.put({ pk: PK, sk: SK, ...media });
  }
}
