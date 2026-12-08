// dig-db.ts: the database of oracle-dig, opened once, read and write. The ONE place that knows where it is: when the
// handler context carries a db handle (#3133, ctx.host) this file is the only thing to delete.
// ORACLE_DB_PATH, else $ORACLE_DATA_DIR/oracle.db, else ~/.arra-oracle-v2/oracle.db (the order arra's config uses).
// The tables are made by arra itself (plugin.json "db": migrations/0000_adopt.sql runs in the server process), so this
// file never creates one. `foreign_keys = ON` matters: the evidence rows cascade from their finding.
import { Database } from 'bun:sqlite';
import { homedir } from 'node:os';
import { join } from 'node:path';

export function dbPath(env: Record<string, string | undefined> = process.env): string {
  if (env.ORACLE_DB_PATH?.trim()) return env.ORACLE_DB_PATH.trim();
  if (env.ORACLE_DATA_DIR?.trim()) return join(env.ORACLE_DATA_DIR.trim(), 'oracle.db');
  return join(homedir(), '.arra-oracle-v2', 'oracle.db');
}

let db: Database | null = null;
let openedAt = '';

/** The shared handle; reopened when the configured path changed (tests). */
export function openDb(): Database {
  const path = dbPath();
  if (db && openedAt === path) return db;
  db?.close();
  db = new Database(path);
  db.exec('PRAGMA busy_timeout = 5000');
  db.exec('PRAGMA foreign_keys = ON');
  openedAt = path;
  return db;
}

export function closeDb(): void {
  db?.close();
  db = null;
  openedAt = '';
}
