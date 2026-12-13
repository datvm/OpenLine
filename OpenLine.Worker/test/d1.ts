import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { fileURLToPath } from "node:url";

const migrationsDir = join(dirname(fileURLToPath(import.meta.url)), "../migrations");

/**
 * In-memory D1 that executes the Worker migrations with Node's SQLite.
 * `run().meta.changes` matches the first-writer contract `transitionCall` uses.
 */
export function createMemoryD1(): D1Database {
  const db = new DatabaseSync(":memory:");
  for (const file of ["0001_init.sql", "0002_voice_active.sql", "0003_hold_music.sql"]) {
    db.exec(readFileSync(join(migrationsDir, file), "utf8"));
  }

  const statement = (sql: string, values: unknown[]) => {
    const args = values.map((value) => (value === undefined ? null : value)) as Array<
      string | number | null | bigint | Uint8Array
    >;
    return {
      bind(...next: unknown[]) {
        return statement(sql, next);
      },
      async first<T>(): Promise<T | null> {
        const row = db.prepare(sql).get(...args);
        return (row as T | undefined) ?? null;
      },
      async all<T>() {
        const results = db.prepare(sql).all(...args);
        return { results: results as T[], success: true, meta: {} };
      },
      async run() {
        const info = db.prepare(sql).run(...args);
        return { success: true, meta: { changes: Number(info.changes) } };
      },
    };
  };

  return {
    prepare(sql: string) {
      return statement(sql, []);
    },
  } as unknown as D1Database;
}
