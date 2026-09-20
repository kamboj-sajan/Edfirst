/**
 * File-backed implementation of the document store.
 *
 * Writes go through a queue and land via write-to-temp-then-rename, so a crash
 * mid-write cannot leave a half-written table behind. Everything is held in
 * memory, which is appropriate for a demo or a single-node local run and is not
 * what connected mode uses.
 */
import { promises as fs } from 'node:fs';
import path from 'node:path';
import {
  ConditionFailedError, decodeCursor, encodeCursor,
  type DocumentStore, type QueryOptions, type QueryResult, type StoredItem,
} from './store.js';

const keyOf = (pk: string, sk: string): string => `${pk}\u0000${sk}`;

export class FileDocumentStore implements DocumentStore {
  private items = new Map<string, StoredItem>();
  private loaded = false;
  private writing: Promise<void> = Promise.resolve();
  private dirty = false;

  constructor(private readonly filePath: string) {}

  private async load(): Promise<void> {
    if (this.loaded) return;
    try {
      const raw = await fs.readFile(this.filePath, 'utf8');
      for (const item of JSON.parse(raw) as StoredItem[]) {
        this.items.set(keyOf(item.pk, item.sk), item);
      }
    } catch {
      // No table yet: start empty.
    }
    this.loaded = true;
  }

  /** Serialised so concurrent requests cannot interleave a rename. */
  private schedulePersist(): Promise<void> {
    this.dirty = true;
    this.writing = this.writing.then(async () => {
      if (!this.dirty) return;
      this.dirty = false;
      const tmp = `${this.filePath}.${process.pid}.tmp`;
      await fs.mkdir(path.dirname(this.filePath), { recursive: true });
      await fs.writeFile(tmp, JSON.stringify([...this.items.values()]), 'utf8');
      await fs.rename(tmp, this.filePath);
    }).catch(() => { /* persistence is best-effort; the request still succeeded */ });
    return this.writing;
  }

  private live(item: StoredItem | undefined): StoredItem | undefined {
    if (!item) return undefined;
    if (item.ttl && item.ttl * 1000 <= Date.now()) return undefined;
    return item;
  }

  async get<T extends StoredItem>(pk: string, sk: string): Promise<T | undefined> {
    await this.load();
    return this.live(this.items.get(keyOf(pk, sk))) as T | undefined;
  }

  async put<T extends StoredItem>(item: T, opts?: { ifNotExists?: boolean }): Promise<void> {
    await this.load();
    const key = keyOf(item.pk, item.sk);
    if (opts?.ifNotExists && this.live(this.items.get(key))) {
      throw new ConditionFailedError(`${item.pk}/${item.sk} already exists`);
    }
    this.items.set(key, structuredClone(item));
    await this.schedulePersist();
  }

  async update<T extends StoredItem>(
    pk: string, sk: string, mutate: (current: T | undefined) => T | undefined,
  ): Promise<T | undefined> {
    await this.load();
    const key = keyOf(pk, sk);
    const current = this.live(this.items.get(key)) as T | undefined;
    const next = mutate(current ? structuredClone(current) : undefined);
    if (next === undefined) return current;
    this.items.set(key, structuredClone(next));
    await this.schedulePersist();
    return next;
  }

  async delete(pk: string, sk: string): Promise<void> {
    await this.load();
    this.items.delete(keyOf(pk, sk));
    await this.schedulePersist();
  }

  async deleteMany(keys: { pk: string; sk: string }[]): Promise<void> {
    await this.load();
    for (const k of keys) this.items.delete(keyOf(k.pk, k.sk));
    await this.schedulePersist();
  }

  async putMany(items: StoredItem[]): Promise<void> {
    await this.load();
    for (const item of items) this.items.set(keyOf(item.pk, item.sk), structuredClone(item));
    await this.schedulePersist();
  }

  async query<T extends StoredItem>(opts: QueryOptions): Promise<QueryResult<T>> {
    await this.load();
    const pkField = opts.index === 'gsi1' ? 'gsi1pk' : opts.index === 'gsi2' ? 'gsi2pk' : 'pk';
    const skField = opts.index === 'gsi1' ? 'gsi1sk' : opts.index === 'gsi2' ? 'gsi2sk' : 'sk';

    let rows = [...this.items.values()]
      .filter((item) => this.live(item))
      .filter((item) => item[pkField] === opts.pk);

    if (opts.skPrefix) rows = rows.filter((i) => String(i[skField] ?? '').startsWith(opts.skPrefix!));
    if (opts.skFrom) rows = rows.filter((i) => String(i[skField] ?? '') >= opts.skFrom!);
    if (opts.skTo) rows = rows.filter((i) => String(i[skField] ?? '') <= opts.skTo!);

    rows.sort((a, b) => {
      const av = String(a[skField] ?? '');
      const bv = String(b[skField] ?? '');
      return opts.reverse ? (av < bv ? 1 : av > bv ? -1 : 0) : (av < bv ? -1 : av > bv ? 1 : 0);
    });

    const after = decodeCursor(opts.cursor);
    if (after) {
      const index = rows.findIndex((i) => String(i[skField] ?? '') === after);
      rows = index >= 0 ? rows.slice(index + 1) : rows;
    }

    const limit = opts.limit ?? 100;
    const page = rows.slice(0, limit);
    const last = page[page.length - 1];
    return {
      items: page.map((i) => structuredClone(i)) as T[],
      cursor: rows.length > limit && last ? encodeCursor(String(last[skField] ?? '')) : undefined,
    };
  }

  async scanEntity<T extends StoredItem>(entity: string, limit = 500): Promise<T[]> {
    await this.load();
    return [...this.items.values()]
      .filter((i) => this.live(i) && i.entity === entity)
      .slice(0, limit)
      .map((i) => structuredClone(i)) as T[];
  }

  /** Test and seeding helper. */
  async reset(): Promise<void> {
    await this.load();
    this.items.clear();
    await this.schedulePersist();
  }

  async flush(): Promise<void> {
    await this.writing;
  }
}
