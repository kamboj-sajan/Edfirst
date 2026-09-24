/**
 * The document store interface.
 *
 * EdFirst uses a single-table design: one table, composite `pk`/`sk` keys and
 * two secondary indexes. Both implementations — the local file-backed store
 * and Postgres — satisfy this same interface, including conditional writes,
 * which is what makes points, progress and settlement idempotent rather than
 * merely "usually fine".
 *
 * Key layout is documented in `docs/DATA-MODEL.md`.
 */

export interface StoredItem {
  pk: string;
  sk: string;
  gsi1pk?: string;
  gsi1sk?: string;
  gsi2pk?: string;
  gsi2sk?: string;
  /** Entity discriminator, useful for scans and the admin dashboard. */
  entity: string;
  /** Epoch seconds. Both stores honour it on read and the retention job
   *  deletes expired rows. Used for proctoring retention and short-lived
   *  nonces. */
  ttl?: number;
  [key: string]: unknown;
}

export interface QueryOptions {
  pk: string;
  /** Restrict to sort keys starting with this prefix. */
  skPrefix?: string;
  skFrom?: string;
  skTo?: string;
  index?: 'gsi1' | 'gsi2';
  limit?: number;
  cursor?: string;
  /** Descending sort-key order; the default is ascending. */
  reverse?: boolean;
}

export interface QueryResult<T> {
  items: T[];
  cursor?: string;
}

/** Thrown when a conditional write loses. Callers treat it as "already done". */
export class ConditionFailedError extends Error {
  constructor(message = 'condition failed') {
    super(message);
    this.name = 'ConditionFailedError';
  }
}

export interface DocumentStore {
  get<T extends StoredItem>(pk: string, sk: string): Promise<T | undefined>;
  /** `ifNotExists` makes the write idempotent on the key. */
  put<T extends StoredItem>(item: T, opts?: { ifNotExists?: boolean }): Promise<void>;
  /** Read-modify-write guarded by a version attribute. */
  update<T extends StoredItem>(pk: string, sk: string, mutate: (current: T | undefined) => T | undefined): Promise<T | undefined>;
  delete(pk: string, sk: string): Promise<void>;
  query<T extends StoredItem>(opts: QueryOptions): Promise<QueryResult<T>>;
  /** Batch write; used by seeding and by aggregate recomputation. */
  putMany(items: StoredItem[]): Promise<void>;
  /** Admin/operational use only. */
  scanEntity<T extends StoredItem>(entity: string, limit?: number): Promise<T[]>;
  deleteMany(keys: { pk: string; sk: string }[]): Promise<void>;
}

export const encodeCursor = (value: string): string => Buffer.from(value, 'utf8').toString('base64url');
export const decodeCursor = (cursor?: string): string | undefined =>
  cursor ? Buffer.from(cursor, 'base64url').toString('utf8') : undefined;
