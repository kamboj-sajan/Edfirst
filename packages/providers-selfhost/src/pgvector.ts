/**
 * Retrieval on pgvector, replacing the OpenSearch k-NN index.
 *
 * The entitlement filter and the ranking are one statement: the `WHERE` runs
 * before the `ORDER BY`, so a chunk the caller may not read cannot displace
 * one they can. That is the same invariant OpenSearch enforced with a filtered
 * query, expressed in a way the database can also prove — there is no code
 * path that ranks first and filters afterwards.
 */
import { Pool } from 'pg';
import type { Chunk, VectorIndexProvider } from '@edfirst/core';

export interface PgVectorOptions {
  pool: Pool;
  dimensions: number;
  tableName?: string;
}

interface ChunkRow {
  chunk_id: string;
  course_id: string;
  lecture_id: string;
  access_scope: string;
  source_type: Chunk['sourceType'];
  page: number | null;
  time_start_sec: number | null;
  time_end_sec: number | null;
  artifact_ref: string | null;
  content: string;
  structured: Chunk['structured'] | null;
  embedding_version: string;
  processing_version: number;
  score: number;
}

/** pgvector's literal format is a bracketed list, not a Postgres array. */
const toVector = (values: number[]): string => `[${values.join(',')}]`;

export function createPgVectorIndex(opts: PgVectorOptions): VectorIndexProvider & {
  migrate(): Promise<void>;
} {
  const table = opts.tableName ?? 'edfirst_chunks';
  if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(table)) {
    throw new Error(`Invalid table name: ${table}`);
  }

  let ready: Promise<void> | undefined;
  const migrate = async (): Promise<void> => {
    ready ??= (async () => {
      try {
        await opts.pool.query('CREATE EXTENSION IF NOT EXISTS vector');
      } catch (error) {
        throw new Error(
          'The pgvector extension could not be enabled. Retrieval needs it. On a managed ' +
          'Postgres it is usually available but must be enabled by a role with sufficient ' +
          'privilege; on a self-hosted server install the postgresql-pgvector package. ' +
          `Underlying error: ${(error as Error).message}`,
          { cause: error },
        );
      }

      await opts.pool.query(`
        CREATE TABLE IF NOT EXISTS ${table} (
          chunk_id           text PRIMARY KEY,
          course_id          text NOT NULL,
          lecture_id         text NOT NULL,
          access_scope       text NOT NULL,
          source_type        text NOT NULL,
          page               integer,
          time_start_sec     double precision,
          time_end_sec       double precision,
          artifact_ref       text,
          content            text NOT NULL,
          structured         jsonb,
          embedding          vector(${opts.dimensions}) NOT NULL,
          embedding_version  text NOT NULL,
          processing_version integer NOT NULL
        );
        CREATE INDEX IF NOT EXISTS ${table}_lecture ON ${table} (lecture_id);
        CREATE INDEX IF NOT EXISTS ${table}_scope ON ${table} (access_scope);
      `);

      // Built after the table so a fresh database is usable immediately. HNSW
      // is chosen over IVFFlat because it needs no training pass over existing
      // rows — an empty index is immediately correct, which matters when the
      // first lecture is indexed seconds after the table is created.
      await opts.pool.query(`
        CREATE INDEX IF NOT EXISTS ${table}_embedding
        ON ${table} USING hnsw (embedding vector_cosine_ops)
      `);
    })();
    return ready;
  };

  return {
    migrate,

    async upsert(chunks: Chunk[]): Promise<void> {
      if (chunks.length === 0) return;
      await migrate();

      const WIDTH = 14;
      const params: unknown[] = [];
      const tuples = chunks.map((chunk, row) => {
        params.push(
          chunk.chunkId, chunk.courseId, chunk.lectureId, chunk.accessScope, chunk.sourceType,
          chunk.page ?? null, chunk.timeStartSec ?? null, chunk.timeEndSec ?? null,
          chunk.artifactRef ?? null, chunk.content,
          chunk.structured ? JSON.stringify(chunk.structured) : null,
          toVector(chunk.embedding), chunk.embeddingVersion, chunk.processingVersion,
        );
        const base = row * WIDTH;
        return `(${Array.from({ length: WIDTH }, (_, i) => `$${base + i + 1}`).join(', ')})`;
      });

      await opts.pool.query(
        `INSERT INTO ${table} (
           chunk_id, course_id, lecture_id, access_scope, source_type,
           page, time_start_sec, time_end_sec, artifact_ref, content,
           structured, embedding, embedding_version, processing_version
         ) VALUES ${tuples.join(', ')}
         ON CONFLICT (chunk_id) DO UPDATE SET
           course_id = EXCLUDED.course_id, lecture_id = EXCLUDED.lecture_id,
           access_scope = EXCLUDED.access_scope, source_type = EXCLUDED.source_type,
           page = EXCLUDED.page, time_start_sec = EXCLUDED.time_start_sec,
           time_end_sec = EXCLUDED.time_end_sec, artifact_ref = EXCLUDED.artifact_ref,
           content = EXCLUDED.content, structured = EXCLUDED.structured,
           embedding = EXCLUDED.embedding, embedding_version = EXCLUDED.embedding_version,
           processing_version = EXCLUDED.processing_version`,
        params,
      );
    },

    async query({ embedding, topK, filter }) {
      await migrate();

      // The caller may read shared course material and their own uploads, and
      // nothing else. Building the scope list here rather than trusting a
      // caller-supplied filter is what keeps the rule in one place.
      const scopes = [
        ...filter.courseIds.map((id) => `course:${id}`),
        `user:${filter.userId}`,
      ];
      if (scopes.length === 0) return [];

      const params: unknown[] = [toVector(embedding), scopes];
      let where = 'access_scope = ANY($2)';
      if (filter.lectureId) {
        params.push(filter.lectureId);
        where += ` AND lecture_id = $${params.length}`;
      }
      params.push(topK);

      const res = await opts.pool.query<ChunkRow>(
        `SELECT chunk_id, course_id, lecture_id, access_scope, source_type, page,
                time_start_sec, time_end_sec, artifact_ref, content, structured,
                embedding_version, processing_version,
                1 - (embedding <=> $1::vector) AS score
         FROM ${table}
         WHERE ${where}
         ORDER BY embedding <=> $1::vector
         LIMIT $${params.length}`,
        params,
      );

      return res.rows.map((row) => ({
        chunk: {
          chunkId: row.chunk_id,
          courseId: row.course_id,
          lectureId: row.lecture_id,
          accessScope: row.access_scope,
          sourceType: row.source_type,
          ...(row.page !== null ? { page: row.page } : {}),
          ...(row.time_start_sec !== null ? { timeStartSec: row.time_start_sec } : {}),
          ...(row.time_end_sec !== null ? { timeEndSec: row.time_end_sec } : {}),
          ...(row.artifact_ref !== null ? { artifactRef: row.artifact_ref } : {}),
          content: row.content,
          ...(row.structured ? { structured: row.structured } : {}),
          // The vector is not read back: nothing downstream uses it and it is
          // the largest column in the row.
          embedding: [],
          embeddingVersion: row.embedding_version,
          processingVersion: row.processing_version,
        } as Chunk,
        score: Number(row.score),
      }));
    },

    async deleteByLecture(lectureId: string): Promise<number> {
      await migrate();
      const res = await opts.pool.query(
        `DELETE FROM ${table} WHERE lecture_id = $1`,
        [lectureId],
      );
      return res.rowCount ?? 0;
    },
  };
}
