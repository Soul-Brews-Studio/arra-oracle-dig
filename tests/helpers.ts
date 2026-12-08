// Shared by the tests: where arra's source is, and a staged copy of this plugin the real loader can scan.
import type { Database } from 'bun:sqlite';
import { cpSync, existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

export const root = join(import.meta.dir, '..');
export const manifest = JSON.parse(await Bun.file(join(root, 'plugin.json')).text());

/** ARRA_DIR: a checkout of arra-oracle-v3 with node_modules. Default: the sibling folder (the ghq layout). */
export const ARRA_DIR = process.env.ARRA_DIR ?? join(root, '..', 'arra-oracle-v3');

/** Import a module of arra by its path under src/. Fails loudly, because a skipped contract test proves nothing. */
export async function arra<T = any>(file: string): Promise<T> {
  const path = join(ARRA_DIR, 'src', file);
  if (!existsSync(path)) throw new Error(`arra source not found at ${path}: set ARRA_DIR to a checkout of Soul-Brews-Studio/arra-oracle-v3 (with node_modules)`);
  return import(path);
}

const staged: string[] = [];
process.on('exit', () => { for (const dir of staged) rmSync(dir, { recursive: true, force: true }); });

/** Copy this plugin to <tmp>/<name>, the layout the loader scans (a symlink out of the scanned dir is refused), and let `edit` change the copy. */
export function stage(edit?: (dir: string) => void): { base: string; dir: string } {
  const base = mkdtempSync(join(tmpdir(), 'arra-plugin-contract-'));
  staged.push(base);
  const dir = join(base, manifest.name);
  cpSync(root, dir, { recursive: true, filter: (src) => !/(^|\/)(\.git|node_modules|tests)(\/|$)/.test(src.slice(root.length)) });
  edit?.(dir);
  return { base, dir };
}

/** Plugin migration SQL, as the loader runs it (statements split on drizzle's breakpoint marker). */
export function migrationStatements(): string[] {
  const sql = require('node:fs').readFileSync(join(root, 'migrations', '0000_adopt.sql'), 'utf8') as string;
  return sql.split('--> statement-breakpoint').map((s) => s.trim()).filter(Boolean);
}

/** ctx.host.db's shape over a bun:sqlite handle: for the data-layer tests that need no arra. (The loader tests use arra's own host.) */
export function hostDbOf(raw: Database) {
  const params = (p?: unknown[]) => (p ?? []) as any[];
  return {
    all: <T = Record<string, unknown>>(sql: string, p?: unknown[]) => raw.query(sql).all(...params(p)) as T[],
    get: <T = Record<string, unknown>>(sql: string, p?: unknown[]) => (raw.query(sql).get(...params(p)) ?? null) as T | null,
    run: (sql: string, p?: unknown[]) => raw.query(sql).run(...params(p)),
    raw,
  };
}
