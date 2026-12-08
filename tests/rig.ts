// rig.ts: the test rig that needs arra: a core-shaped database (core's own migrations, plugin_tables included), the plugin
// loaded through arra's REAL loader with the db context the server passes, and an ephemeral server for arra's trace routes.
import type { Database } from 'bun:sqlite';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ARRA_DIR, arra, stage } from './helpers.ts';

const temps: string[] = [];
process.on('exit', () => { for (const dir of temps) rmSync(dir, { recursive: true, force: true }); });

export function tempDir(prefix = 'oracle-dig-test-'): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  temps.push(dir);
  return dir;
}

/** Points ORACLE_DB_PATH at `path` and re-points arra's default connection there; returns core's own handle (migrated). */
export async function coreDb(path: string): Promise<Database> {
  process.env.ORACLE_DB_PATH = path;
  const mod = await arra('db/index.ts');
  mod.resetDefaultDatabaseForTests(path);
  const sqlite = mod.sqlite as Database;
  sqlite.run('PRAGMA foreign_keys = ON');
  return sqlite;
}

/** The plugin, staged and loaded by arra's loader; `migrate: true` is what src/server.ts passes. */
export async function loadPlugin(sqlite: Database, edit?: (dir: string) => void) {
  const { loadUnifiedPlugins } = await arra('plugins/unified-loader.ts');
  const warnings: string[] = [];
  const { base, dir } = stage(edit);
  const runtime = await loadUnifiedPlugins({ dirs: [base], warn: (m: string) => warnings.push(m), timeoutMs: 4000, db: { sqlite, migrate: true } });
  await runtime.init();
  return { runtime, warnings, dir, base };
}

/** Core's in-tree oracle-dig through the same loader, for parity. */
export async function loadCoreDig() {
  const { loadUnifiedPlugins } = await arra('plugins/unified-loader.ts');
  const runtime = await loadUnifiedPlugins({ dirs: [join(ARRA_DIR, 'src/plugins')], timeoutMs: 4000 });
  return runtime;
}

/** Arra's trace routes on an ephemeral port, reading arra's default connection: what POST/GET /api/traces answer in production. */
export async function startTraceServer(): Promise<{ url: string; stop: () => void }> {
  const { createRoutes } = await arra('routes/traces/routes.gen.ts');
  const app = createRoutes().listen({ port: 0, hostname: '127.0.0.1' });
  return { url: `http://127.0.0.1:${app.server!.port}`, stop: () => app.stop() };
}

/** Build a fake ~/.claude/projects with two sessions (one newer, one older), for oracle_sessions evidence. */
export function sessionRoot(): string {
  const { mkdirSync, writeFileSync } = require('node:fs') as typeof import('node:fs');
  const root = join(tempDir('oracle-dig-sessions-'), 'claude-projects');
  const project = join(root, 'arra-oracle-v3');
  mkdirSync(project, { recursive: true });
  writeFileSync(join(project, 'session-2781.jsonl'), [
    JSON.stringify({ sessionId: 'session-2781', timestamp: '2026-07-12T00:00:00.000Z', message: { role: 'user', content: 'wire oracle_dig' } }),
    JSON.stringify({ sessionId: 'session-2781', timestamp: '2026-07-12T00:01:00.000Z', message: { role: 'assistant', model: '[m5:digger]', content: 'found plugin wiring evidence' } }),
  ].join('\n'));
  // an older session in another project: the scan sorts newest first and `limit` cuts the older one
  const other = join(root, 'older-project');
  mkdirSync(other, { recursive: true });
  writeFileSync(join(other, 'session-1000.jsonl'), JSON.stringify({ sessionId: 'session-1000', timestamp: '2026-06-01T00:00:00.000Z', message: { role: 'user', content: 'an older dig' } }));
  return root;
}
