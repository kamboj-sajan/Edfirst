/**
 * PostgreSQL implementation of the document store.
 *
 * The single-table design is preserved exactly — composite
 * `pk`/`sk`, two secondary indexes, an `entity` discriminator and a `ttl` — so
 * `docs/DATA-MODEL.md` describes this store too and no repository method had
 * to change. The item itself lives in a `jsonb` column; the key and index
 * attributes are projected into real columns so they can be indexed.
 *
 * The two conditional mechanisms the domain depends on map directly:
 * `put(..., { ifNotExists: true })` becomes `ON CONFLICT DO NOTHING` and
 * `update` becomes a version-guarded `UPDATE ... WHERE v = $n`. Points awards,
 * progress writes and goal settlement stay idempotent under retry for the same
 * structural reason they do anywhere else — the condition *is* the check.
 */
import { Pool, type PoolConfig } from 'pg';
import {
  ConditionFailedError, decodeCursor, encodeCursor,
  type DocumentStore, type QueryOptions, type QueryResult, type StoredItem,
} from './store.js';

export interface PostgresStoreOptions {
  connectionString: string;
  tableName?: string;
  /** Verified against the server certificate unless explicitly disabled. */
  ssl?: PoolConfig['ssl'];
  max?: number;
  pool?: Pool;
}

/** Columns projected out of the document so they can carry an index. */
const PROJECTED = ['pk', 'sk', 'gsi1pk', 'gsi1sk', 'gsi2pk', 'gsi2sk', 'entity', 'ttl'] as const;

interface Row {
  doc: Record<string, unknown>;
  v: string | number;
}

export class PostgresDocumentStore implements DocumentStore {
  private readonly pool: Pool;
  private readonly table: string;
  private ready?: Promise<void>;

  constructor(opts: PostgresStoreOptions) {
    this.pool = opts.pool ?? new Pool({
      connectionString: opts.connectionString,
      max: opts.max ?? 10,
      ...(opts.ssl === undefined ? {} : { ssl: opts.ssl }),
    });
    // Interpolated, not parameterised: an identifier cannot be a bind
    // parameter. It is validated rather than escaped so a bad value fails
    // here instead of becoming a query fragment.
    const table = opts.tableName ?? 'edfirst_items';
    if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(table)) {
      throw new Error(`Invalid table name: ${table}`);
    }
    this.table = table;
  }

  /**
   * Creates the table on first use, which keeps a fresh database one
   * connection string away from working. It is idempotent, so it is also safe
   * to run it from a migration step and never reach this path.
   *
   * The text columns are declared `COLLATE "C"`. Sort keys are compared as
   * byte strings in Postgres and as UTF-16 code units in the file store;
   * Postgres' default collation sorts differently (it ignores punctuation at
   * the first pass), which silently reorders `#`-delimited keys and paginates
   * wrongly. `"C"` restores byte ordering, and the indexes below are built in
   * that collation so range scans still use them.
   */
  private async migrate(): Promise<void> {
    this.ready ??= (async () => {
      await this.pool.query(`
        CREATE TABLE IF NOT EXISTS ${this.table} (
          pk      text COLLATE "C" NOT NULL,
          sk      text COLLATE "C" NOT NULL,
          gsi1pk  text COLLATE "C",
          gsi1sk  text COLLATE "C",
          gsi2pk  text COLLATE "C",
          gsi2sk  text COLLATE "C",
          entity  text COLLATE "C" NOT NULL,
          ttl     bigint,
          v       bigint NOT NULL DEFAULT 0,
          doc     jsonb  NOT NULL,
          PRIMARY KEY (pk, sk)
        );
        CREATE INDEX IF NOT EXISTS ${this.table}_gsi1 ON ${this.table} (gsi1pk, gsi1sk) WHERE gsi1pk IS NOT NULL;
        CREATE INDEX IF NOT EXISTS ${this.table}_gsi2 ON ${this.table} (gsi2pk, gsi2sk) WHERE gsi2pk IS NOT NULL;
        CREATE INDEX IF NOT EXISTS ${this.table}_entity ON ${this.table} (entity);
        CREATE INDEX IF NOT EXISTS ${this.table}_ttl ON ${this.table} (ttl) WHERE ttl IS NOT NULL;
      `);
    })();
    return this.ready;
  }

  /** Every read filters expired rows rather than trusting a sweeper to have
   *  run, so an expired row is gone within one sweep rather than whenever a
   *  background process gets to it. */
  private get liveClause(): string {
    return `(ttl IS NULL OR ttl * 1000 > (EXTRACT(EPOCH FROM now()) * 1000))`;
  }

  private static hydrate(row: Row): StoredItem {
    return { ...row.doc, _v: Number(row.v) } as unknown as StoredItem;
  }

  private static values(item: StoredItem): unknown[] {
    const doc: Record<string, unknown> = { ...item };
    delete doc._v;
    return [...PROJECTED.map((c) => item[c] ?? null), JSON.stringify(doc)];
  }

  async get<T extends StoredItem>(pk: string, sk: string): Promise<T | undefined> {
    await this.migrate();
    const res = await this.pool.query<Row>(
      `SELECT doc, v FROM ${this.table} WHERE pk = $1 AND sk = $2 AND ${this.liveClause}`,
      [pk, sk],
    );
    return res.rows[0] ? (PostgresDocumentStore.hydrate(res.rows[0]) as T) : undefined;
  }

  /**
   * `ifNotExists` rejects only a *live* row. An expired one is treated as
   * absent, matching the file store, and is overwritten in the same statement
   * so there is no read-then-write window for a retry to slip through.
   */
  async put<T extends StoredItem>(item: T, opts?: { ifNotExists?: boolean }): Promise<void> {
    await this.migrate();
    const cols = [...PROJECTED, 'doc'].join(', ');
    const params = PostgresDocumentStore.values(item);
    const placeholders = params.map((_, i) => `$${i + 1}`).join(', ');

    if (!opts?.ifNotExists) {
      await this.pool.query(
        `INSERT INTO ${this.table} (${cols}) VALUES (${placeholders})
         ON CONFLICT (pk, sk) DO UPDATE SET
           gsi1pk = EXCLUDED.gsi1pk, gsi1sk = EXCLUDED.gsi1sk,
           gsi2pk = EXCLUDED.gsi2pk, gsi2sk = EXCLUDED.gsi2sk,
           entity = EXCLUDED.entity, ttl = EXCLUDED.ttl,
           doc = EXCLUDED.doc, v = ${this.table}.v + 1`,
        params,
      );
      return;
    }

    const res = await this.pool.query(
      `INSERT INTO ${this.table} (${cols}) VALUES (${placeholders})
       ON CONFLICT (pk, sk) DO UPDATE SET
         gsi1pk = EXCLUDED.gsi1pk, gsi1sk = EXCLUDED.gsi1sk,
         gsi2pk = EXCLUDED.gsi2pk, gsi2sk = EXCLUDED.gsi2sk,
         entity = EXCLUDED.entity, ttl = EXCLUDED.ttl,
         doc = EXCLUDED.doc, v = ${this.table}.v + 1
       WHERE ${this.table}.ttl IS NOT NULL
         AND ${this.table}.ttl * 1000 <= (EXTRACT(EPOCH FROM now()) * 1000)`,
      params,
    );
    if (res.rowCount === 0) {
      throw new ConditionFailedError(`${item.pk}/${item.sk} already exists`);
    }
  }

  /**
   * Optimistic concurrency against the `v` column. Two concurrent updates
   * cannot silently overwrite one another: the loser sees no affected row and
   * re-reads.
   */
  async update<T extends StoredItem>(
    pk: string, sk: string, mutate: (current: T | undefined) => T | undefined,
  ): Promise<T | undefined> {
    await this.migrate();
    const cols = [...PROJECTED, 'doc'].join(', ');

    for (let attempt = 0; attempt < 5; attempt++) {
      const current = await this.get<T & { _v?: number }>(pk, sk);
      const next = mutate(current ? ({ ...current } as T) : undefined);
      if (next === undefined) return current;

      const item = { ...next, pk, sk } as StoredItem;
      const params = PostgresDocumentStore.values(item);

      if (current) {
        const res = await this.pool.query(
          `UPDATE ${this.table} SET
             gsi1pk = $3, gsi1sk = $4, gsi2pk = $5, gsi2sk = $6,
             entity = $7, ttl = $8, doc = $9, v = v + 1
           WHERE pk = $1 AND sk = $2 AND v = $10`,
          [...params, current._v ?? 0],
        );
        if (res.rowCount === 1) return PostgresDocumentStore.hydrate({ doc: JSON.parse(params[8] as string), v: (current._v ?? 0) + 1 }) as T;
      } else {
        const placeholders = params.map((_, i) => `$${i + 1}`).join(', ');
        const res = await this.pool.query(
          `INSERT INTO ${this.table} (${cols}) VALUES (${placeholders})
           ON CONFLICT (pk, sk) DO NOTHING`,
          params,
        );
        if (res.rowCount === 1) return PostgresDocumentStore.hydrate({ doc: JSON.parse(params[8] as string), v: 0 }) as T;
      }
      await new Promise((r) => setTimeout(r, 25 * (attempt + 1)));
    }
    throw new ConditionFailedError(`could not update ${pk}/${sk} after repeated contention`);
  }

  async delete(pk: string, sk: string): Promise<void> {
    await this.migrate();
    await this.pool.query(`DELETE FROM ${this.table} WHERE pk = $1 AND sk = $2`, [pk, sk]);
  }

  async deleteMany(keys: { pk: string; sk: string }[]): Promise<void> {
    if (keys.length === 0) return;
    await this.migrate();
    await this.pool.query(
      `DELETE FROM ${this.table} WHERE (pk, sk) IN (
         SELECT * FROM unnest($1::text[], $2::text[])
       )`,
      [keys.map((k) => k.pk), keys.map((k) => k.sk)],
    );
  }

  /** One statement regardless of batch size — there is no 25-item cap to work
   *  around here, which is why seeding is markedly faster than one write per
   *  row. */
  async putMany(items: StoredItem[]): Promise<void> {
    if (items.length === 0) return;
    await this.migrate();
    const cols = [...PROJECTED, 'doc'].join(', ');
    const width = PROJECTED.length + 1;
    const params: unknown[] = [];
    const tuples = items.map((item, row) => {
      params.push(...PostgresDocumentStore.values(item));
      return `(${Array.from({ length: width }, (_, i) => `$${row * width + i + 1}`).join(', ')})`;
    });

    await this.pool.query(
      `INSERT INTO ${this.table} (${cols}) VALUES ${tuples.join(', ')}
       ON CONFLICT (pk, sk) DO UPDATE SET
         gsi1pk = EXCLUDED.gsi1pk, gsi1sk = EXCLUDED.gsi1sk,
         gsi2pk = EXCLUDED.gsi2pk, gsi2sk = EXCLUDED.gsi2sk,
         entity = EXCLUDED.entity, ttl = EXCLUDED.ttl,
         doc = EXCLUDED.doc, v = ${this.table}.v + 1`,
      params,
    );
  }

  async query<T extends StoredItem>(opts: QueryOptions): Promise<QueryResult<T>> {
    await this.migrate();
    const pkField = opts.index === 'gsi1' ? 'gsi1pk' : opts.index === 'gsi2' ? 'gsi2pk' : 'pk';
    const skField = opts.index === 'gsi1' ? 'gsi1sk' : opts.index === 'gsi2' ? 'gsi2sk' : 'sk';

    const params: unknown[] = [opts.pk];
    const where = [`${pkField} = $1`, this.liveClause];

    if (opts.skPrefix) {
      // `like` with an escaped prefix rather than `starts_with`, because only
      // the former can use the btree index for a range scan.
      params.push(`${opts.skPrefix.replace(/([%_\\])/g, '\\$1')}%`);
      where.push(`${skField} LIKE $${params.length}`);
    } else {
      if (opts.skFrom) { params.push(opts.skFrom); where.push(`${skField} >= $${params.length}`); }
      if (opts.skTo) { params.push(opts.skTo); where.push(`${skField} <= $${params.length}`); }
    }

    // The cursor is the last sort key returned, as in the file store — a
    // value the caller already received, so it stays opaque and portable.
    const after = decodeCursor(opts.cursor);
    if (after) {
      params.push(after);
      where.push(`${skField} ${opts.reverse ? '<' : '>'} $${params.length}`);
    }

    // One more than asked for, purely to learn whether another page exists.
    const limit = opts.limit ?? 100;
    params.push(limit + 1);

    const res = await this.pool.query<Row & { sort: string }>(
      `SELECT doc, v, ${skField} AS sort FROM ${this.table}
       WHERE ${where.join(' AND ')}
       ORDER BY ${skField} ${opts.reverse ? 'DESC' : 'ASC'}
       LIMIT $${params.length}`,
      params,
    );

    const page = res.rows.slice(0, limit);
    const last = page[page.length - 1];
    return {
      items: page.map((r) => PostgresDocumentStore.hydrate(r)) as T[],
      cursor: res.rows.length > limit && last ? encodeCursor(last.sort) : undefined,
    };
  }

  /** Operational use only — the application's read paths all use indexes. */
  async scanEntity<T extends StoredItem>(entity: string, limit = 500): Promise<T[]> {
    await this.migrate();
    const res = await this.pool.query<Row>(
      `SELECT doc, v FROM ${this.table} WHERE entity = $1 AND ${this.liveClause} LIMIT $2`,
      [entity, limit],
    );
    return res.rows.map((r) => PostgresDocumentStore.hydrate(r)) as T[];
  }

  /**
   * Deletes rows whose TTL has passed. Reads already ignore them, so this is
   * housekeeping rather than a correctness mechanism — the same role the
   * DynamoDB TTL plays. Proctoring media is deleted by the retention job,
   * which also clears the stored keys.
   */
  async sweepExpired(): Promise<number> {
    await this.migrate();
    const res = await this.pool.query(
      `DELETE FROM ${this.table}
       WHERE ttl IS NOT NULL AND ttl * 1000 <= (EXTRACT(EPOCH FROM now()) * 1000)`,
    );
    return res.rowCount ?? 0;
  }

  /** Test and seeding helper. */
  async reset(): Promise<void> {
    await this.migrate();
    await this.pool.query(`TRUNCATE ${this.table}`);
  }

  /** Shared with the pgvector index so one process opens one pool. */
  get connectionPool(): Pool {
    return this.pool;
  }

  async close(): Promise<void> {
    await this.pool.end();
  }
}
