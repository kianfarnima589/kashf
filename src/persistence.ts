import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';

/**
 * SQLite key/value store for the app state.
 * One row per collection (channels, posts, labels, audit log, ...).
 * Uses Node's built-in node:sqlite module (no extra dependency).
 */
export class StateDB {
  readonly file: string;
  private db: DatabaseSync;

  constructor(file: string) {
    this.file = file;
    if (file !== ':memory:') fs.mkdirSync(path.dirname(file), { recursive: true });
    this.db = new DatabaseSync(file);
    this.db.exec(
      'PRAGMA journal_mode = WAL;' +
        'CREATE TABLE IF NOT EXISTS state_kv (key TEXT PRIMARY KEY, value TEXT NOT NULL, updated_at TEXT NOT NULL);'
    );
  }

  loadAll(): Record<string, any> {
    const rows = this.db.prepare('SELECT key, value FROM state_kv').all() as Array<{ key: string; value: string }>;
    const out: Record<string, any> = {};
    for (const r of rows) {
      try {
        out[String(r.key)] = JSON.parse(String(r.value));
      } catch {
        // Skip corrupt rows; the next save overwrites them.
      }
    }
    return out;
  }

  saveAll(state: Record<string, any>): void {
    const now = new Date().toISOString();
    const stmt = this.db.prepare(
      'INSERT INTO state_kv (key, value, updated_at) VALUES (?, ?, ?) ' +
        'ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at'
    );
    this.db.exec('BEGIN');
    try {
      for (const [k, v] of Object.entries(state)) {
        stmt.run(k, JSON.stringify(v === undefined ? null : v), now);
      }
      this.db.exec('COMMIT');
    } catch (e) {
      this.db.exec('ROLLBACK');
      throw e;
    }
  }

  close(): void {
    try {
      this.db.close();
    } catch {
      // Ignore close errors on shutdown.
    }
  }
}
