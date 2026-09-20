/**
 * DynamoDB implementation of the document store.
 *
 * `put(..., { ifNotExists: true })` becomes a real conditional expression, and
 * `update` uses an optimistic version attribute — the two mechanisms that make
 * points awards, progress writes and goal settlement safe under retry.
 */
import { DynamoDBClient } from '@aws-sdk/client-dynamodb';
import {
  BatchWriteCommand, DeleteCommand, DynamoDBDocumentClient, GetCommand,
  PutCommand, QueryCommand, ScanCommand,
} from '@aws-sdk/lib-dynamodb';
import {
  ConditionFailedError, decodeCursor, encodeCursor,
  type DocumentStore, type QueryOptions, type QueryResult, type StoredItem,
} from './store.js';

export interface DynamoStoreOptions {
  tableName: string;
  region: string;
  client?: DynamoDBDocumentClient;
}

const chunk = <T>(items: T[], size: number): T[][] => {
  const out: T[][] = [];
  for (let i = 0; i < items.length; i += size) out.push(items.slice(i, i + size));
  return out;
};

export class DynamoDocumentStore implements DocumentStore {
  private readonly doc: DynamoDBDocumentClient;

  constructor(private readonly opts: DynamoStoreOptions) {
    this.doc = opts.client ?? DynamoDBDocumentClient.from(
      new DynamoDBClient({ region: opts.region }),
      { marshallOptions: { removeUndefinedValues: true, convertClassInstanceToMap: true } },
    );
  }

  async get<T extends StoredItem>(pk: string, sk: string): Promise<T | undefined> {
    const res = await this.doc.send(new GetCommand({ TableName: this.opts.tableName, Key: { pk, sk } }));
    return res.Item as T | undefined;
  }

  async put<T extends StoredItem>(item: T, opts?: { ifNotExists?: boolean }): Promise<void> {
    try {
      await this.doc.send(new PutCommand({
        TableName: this.opts.tableName,
        Item: item,
        ...(opts?.ifNotExists
          ? { ConditionExpression: 'attribute_not_exists(pk) AND attribute_not_exists(sk)' }
          : {}),
      }));
    } catch (error) {
      if ((error as { name?: string }).name === 'ConditionalCheckFailedException') {
        throw new ConditionFailedError(`${item.pk}/${item.sk} already exists`);
      }
      throw error;
    }
  }

  /**
   * Optimistic concurrency: the write only lands if `_v` is unchanged since
   * the read. Two concurrent updates cannot silently overwrite one another.
   */
  async update<T extends StoredItem>(
    pk: string, sk: string, mutate: (current: T | undefined) => T | undefined,
  ): Promise<T | undefined> {
    for (let attempt = 0; attempt < 5; attempt++) {
      const current = await this.get<T & { _v?: number }>(pk, sk);
      const next = mutate(current ? ({ ...current } as T) : undefined);
      if (next === undefined) return current;

      const version = current?._v ?? 0;
      try {
        await this.doc.send(new PutCommand({
          TableName: this.opts.tableName,
          Item: { ...next, pk, sk, _v: version + 1 },
          ...(current
            ? { ConditionExpression: '_v = :v', ExpressionAttributeValues: { ':v': version } }
            : { ConditionExpression: 'attribute_not_exists(pk)' }),
        }));
        return next;
      } catch (error) {
        if ((error as { name?: string }).name !== 'ConditionalCheckFailedException') throw error;
        await new Promise((r) => setTimeout(r, 25 * (attempt + 1)));
      }
    }
    throw new ConditionFailedError(`could not update ${pk}/${sk} after repeated contention`);
  }

  async delete(pk: string, sk: string): Promise<void> {
    await this.doc.send(new DeleteCommand({ TableName: this.opts.tableName, Key: { pk, sk } }));
  }

  async deleteMany(keys: { pk: string; sk: string }[]): Promise<void> {
    for (const batch of chunk(keys, 25)) {
      await this.doc.send(new BatchWriteCommand({
        RequestItems: { [this.opts.tableName]: batch.map((Key) => ({ DeleteRequest: { Key } })) },
      }));
    }
  }

  async putMany(items: StoredItem[]): Promise<void> {
    for (const batch of chunk(items, 25)) {
      await this.doc.send(new BatchWriteCommand({
        RequestItems: { [this.opts.tableName]: batch.map((Item) => ({ PutRequest: { Item } })) },
      }));
    }
  }

  async query<T extends StoredItem>(opts: QueryOptions): Promise<QueryResult<T>> {
    const pkField = opts.index === 'gsi1' ? 'gsi1pk' : opts.index === 'gsi2' ? 'gsi2pk' : 'pk';
    const skField = opts.index === 'gsi1' ? 'gsi1sk' : opts.index === 'gsi2' ? 'gsi2sk' : 'sk';

    const values: Record<string, unknown> = { ':pk': opts.pk };
    const names: Record<string, string> = { '#pk': pkField };
    let condition = '#pk = :pk';

    if (opts.skPrefix) {
      names['#sk'] = skField;
      values[':prefix'] = opts.skPrefix;
      condition += ' AND begins_with(#sk, :prefix)';
    } else if (opts.skFrom || opts.skTo) {
      names['#sk'] = skField;
      if (opts.skFrom && opts.skTo) {
        values[':from'] = opts.skFrom; values[':to'] = opts.skTo;
        condition += ' AND #sk BETWEEN :from AND :to';
      } else if (opts.skFrom) {
        values[':from'] = opts.skFrom; condition += ' AND #sk >= :from';
      } else {
        values[':to'] = opts.skTo; condition += ' AND #sk <= :to';
      }
    }

    const res = await this.doc.send(new QueryCommand({
      TableName: this.opts.tableName,
      ...(opts.index ? { IndexName: opts.index } : {}),
      KeyConditionExpression: condition,
      ExpressionAttributeNames: names,
      ExpressionAttributeValues: values,
      Limit: opts.limit ?? 100,
      ScanIndexForward: !opts.reverse,
      ...(opts.cursor ? { ExclusiveStartKey: JSON.parse(decodeCursor(opts.cursor)!) } : {}),
    }));

    return {
      items: (res.Items ?? []) as T[],
      cursor: res.LastEvaluatedKey ? encodeCursor(JSON.stringify(res.LastEvaluatedKey)) : undefined,
    };
  }

  /** Operational use only — the application's read paths all use indexes. */
  async scanEntity<T extends StoredItem>(entity: string, limit = 500): Promise<T[]> {
    const res = await this.doc.send(new ScanCommand({
      TableName: this.opts.tableName,
      FilterExpression: '#e = :e',
      ExpressionAttributeNames: { '#e': 'entity' },
      ExpressionAttributeValues: { ':e': entity },
      Limit: limit,
    }));
    return (res.Items ?? []) as T[];
  }
}
