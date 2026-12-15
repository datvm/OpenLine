import { readdirSync, readFileSync } from "node:fs";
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
  const migrations = readdirSync(migrationsDir)
    .filter((file) => file.endsWith(".sql"))
    .sort();
  for (const file of migrations) {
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
    async batch(statements: Array<{ run: () => Promise<{ success: boolean; meta: { changes: number } }> }>) {
      db.exec("BEGIN");
      try {
        const results = [];
        for (const stmt of statements) {
          results.push(await stmt.run());
        }
        db.exec("COMMIT");
        return results;
      } catch (error) {
        db.exec("ROLLBACK");
        throw error;
      }
    },
  } as unknown as D1Database;
}
