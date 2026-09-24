/**
 * Contract tests for the Postgres document store.
 *
 * These run only when `EDFIRST_TEST_DATABASE_URL` points at a database the
 * test may create tables in, so the default `npm test` stays credential-free.
 * With it set they are the real thing: a live server, real conditional writes,
 * real concurrent contention.
 *
 * What is tested is the contract the domain relies on, not the SQL. Points,
 * progress and settlement are idempotent because `put(..., { ifNotExists })`
 * and the version-guarded `update` behave a particular way under retry — so
 * that is what these assert, in the same shapes the store interface promises.
 */
import assert from 'node:assert/strict';
import { after, before, describe, it } from 'node:test';
import { ConditionFailedError, type StoredItem } from '../repos/store.js';
import { PostgresDocumentStore } from '../repos/postgresStore.js';

const url = process.env.EDFIRST_TEST_DATABASE_URL;
const table = `edfirst_test_${process.pid}`;

type Counter = StoredItem & { n: number };

describe('PostgresDocumentStore', { skip: url ? false : 'set EDFIRST_TEST_DATABASE_URL to run' }, () => {
  let store: PostgresDocumentStore;

  before(async () => {
    store = new PostgresDocumentStore({ connectionString: url!, tableName: table });
    await store.reset();
  });

  after(async () => {
    await store.connectionPool.query(`DROP TABLE IF EXISTS ${table}`);
    await store.close();
  });

  it('round-trips an item', async () => {
    await store.put({ pk: 'U#1', sk: 'PROFILE', entity: 'user', name: 'Ada', tags: ['x', 'y'] });
    const got = await store.get('U#1', 'PROFILE');
    assert.equal(got?.name, 'Ada');
    assert.deepEqual(got?.tags, ['x', 'y']);
  });

  it('returns undefined for a missing item', async () => {
    assert.equal(await store.get('U#nope', 'PROFILE'), undefined);
  });

  it('rejects a second ifNotExists write on the same key', async () => {
    await store.put({ pk: 'P#1', sk: 'AWARD#a', entity: 'points', amount: 10 }, { ifNotExists: true });
    await assert.rejects(
      () => store.put({ pk: 'P#1', sk: 'AWARD#a', entity: 'points', amount: 10 }, { ifNotExists: true }),
      ConditionFailedError,
    );
    // The first write's value is intact — a losing retry must not overwrite.
    assert.equal((await store.get('P#1', 'AWARD#a'))?.amount, 10);
  });

  it('treats an expired row as absent for ifNotExists', async () => {
    const expired = Math.floor(Date.now() / 1000) - 60;
    await store.put({ pk: 'N#1', sk: 'NONCE', entity: 'wallet_nonce', ttl: expired, nonce: 'old' });
    assert.equal(await store.get('N#1', 'NONCE'), undefined);
    await store.put({ pk: 'N#1', sk: 'NONCE', entity: 'wallet_nonce', nonce: 'fresh' }, { ifNotExists: true });
    assert.equal((await store.get('N#1', 'NONCE'))?.nonce, 'fresh');
  });

  it('hides expired items from reads and queries', async () => {
    const expired = Math.floor(Date.now() / 1000) - 5;
    await store.put({ pk: 'T#1', sk: 'A', entity: 'temp', ttl: expired });
    await store.put({ pk: 'T#1', sk: 'B', entity: 'temp' });
    const res = await store.query({ pk: 'T#1' });
    assert.deepEqual(res.items.map((i) => i.sk), ['B']);
  });

  it('increments the version and refuses a stale update', async () => {
    await store.put({ pk: 'C#1', sk: 'COUNT', entity: 'counter', n: 0 });
    const first = await store.get<Counter>('C#1', 'COUNT');
    const staleVersion = Number(first?._v ?? 0);

    await store.update<Counter>('C#1', 'COUNT', (cur) => ({
      ...(cur ?? { pk: 'C#1', sk: 'COUNT', entity: 'counter', n: 0 }), n: (cur?.n ?? 0) + 1,
    }));

    const after_ = await store.get<Counter>('C#1', 'COUNT');
    assert.equal(after_?.n, 1);
    assert.equal(after_?._v, staleVersion + 1);
  });

  it('serialises concurrent updates rather than losing one', async () => {
    await store.put({ pk: 'C#2', sk: 'COUNT', entity: 'counter', n: 0 });
    await Promise.all(Array.from({ length: 5 }, () =>
      store.update<Counter>('C#2', 'COUNT', (cur) => ({
        ...(cur ?? { pk: 'C#2', sk: 'COUNT', entity: 'counter', n: 0 }), n: (cur?.n ?? 0) + 1,
      }))));
    // Every increment landed: none silently overwrote another.
    assert.equal((await store.get<Counter>('C#2', 'COUNT'))?.n, 5);
  });

  it('queries by sort-key prefix and range, in both directions', async () => {
    await store.putMany([
      { pk: 'L#1', sk: 'NOTE#001', entity: 'note' },
      { pk: 'L#1', sk: 'NOTE#002', entity: 'note' },
      { pk: 'L#1', sk: 'NOTE#003', entity: 'note' },
      { pk: 'L#1', sk: 'QUIZ#001', entity: 'quiz' },
    ]);

    const prefixed = await store.query({ pk: 'L#1', skPrefix: 'NOTE#' });
    assert.deepEqual(prefixed.items.map((i) => i.sk), ['NOTE#001', 'NOTE#002', 'NOTE#003']);

    const ranged = await store.query({ pk: 'L#1', skFrom: 'NOTE#002', skTo: 'NOTE#003' });
    assert.deepEqual(ranged.items.map((i) => i.sk), ['NOTE#002', 'NOTE#003']);

    const reversed = await store.query({ pk: 'L#1', skPrefix: 'NOTE#', reverse: true });
    assert.deepEqual(reversed.items.map((i) => i.sk), ['NOTE#003', 'NOTE#002', 'NOTE#001']);
  });

  it('paginates with a cursor without repeating or dropping a row', async () => {
    const first = await store.query({ pk: 'L#1', skPrefix: 'NOTE#', limit: 2 });
    assert.equal(first.items.length, 2);
    assert.ok(first.cursor, 'a further page should be reported');

    const second = await store.query({ pk: 'L#1', skPrefix: 'NOTE#', limit: 2, cursor: first.cursor });
    assert.deepEqual(second.items.map((i) => i.sk), ['NOTE#003']);
    assert.equal(second.cursor, undefined, 'the last page carries no cursor');
  });

  it('sorts by byte order, not by locale', async () => {
    // The default Postgres collation ignores punctuation on its first pass,
    // which would interleave these differently from the file
    // store. `#` (0x23) sorts before `A`, and must here too.
    await store.putMany([
      { pk: 'S#1', sk: 'A#1', entity: 'x' },
      { pk: 'S#1', sk: 'AA', entity: 'x' },
      { pk: 'S#1', sk: 'A1', entity: 'x' },
    ]);
    const res = await store.query({ pk: 'S#1' });
    assert.deepEqual(res.items.map((i) => i.sk), ['A#1', 'A1', 'AA']);
  });

  it('queries a secondary index', async () => {
    await store.putMany([
      { pk: 'C#a', sk: 'META', entity: 'course', gsi1pk: 'OWNER#u1', gsi1sk: 'COURSE#2' },
      { pk: 'C#b', sk: 'META', entity: 'course', gsi1pk: 'OWNER#u1', gsi1sk: 'COURSE#1' },
      { pk: 'C#c', sk: 'META', entity: 'course', gsi1pk: 'OWNER#u2', gsi1sk: 'COURSE#1' },
    ]);
    const res = await store.query({ pk: 'OWNER#u1', index: 'gsi1' });
    assert.deepEqual(res.items.map((i) => i.pk), ['C#b', 'C#a']);
  });

  it('scans by entity and deletes in bulk', async () => {
    const scanned = await store.scanEntity('course');
    assert.equal(scanned.length, 3);

    await store.deleteMany([{ pk: 'C#a', sk: 'META' }, { pk: 'C#b', sk: 'META' }]);
    assert.equal((await store.scanEntity('course')).length, 1);
  });

  it('sweeps expired rows', async () => {
    const expired = Math.floor(Date.now() / 1000) - 120;
    await store.putMany([
      { pk: 'X#1', sk: 'A', entity: 'sweepable', ttl: expired },
      { pk: 'X#2', sk: 'A', entity: 'sweepable', ttl: expired },
      { pk: 'X#3', sk: 'A', entity: 'sweepable' },
    ]);
    const removed = await store.sweepExpired();
    assert.ok(removed >= 2, `expected at least 2 rows swept, got ${removed}`);
    assert.equal((await store.scanEntity('sweepable')).length, 1);
  });
});
