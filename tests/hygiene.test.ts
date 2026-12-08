// The rules every plugin repo keeps: files within 250 lines, no HTML injection, no import of arra's own source,
// and a manifest that names only files that exist and handlers that index.ts exports.
import { describe, expect, test } from 'bun:test';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { manifest, root } from './helpers.ts';

const files = (dir: string): string[] => readdirSync(dir, { withFileTypes: true }).flatMap((e) =>
  e.name === 'node_modules' || e.name.startsWith('.') && e.name !== '.github' ? [] : e.isDirectory() ? files(join(dir, e.name)) : [join(dir, e.name)]);
const all = files(root).filter((f) => !f.includes('/tests/golden/') && !/\/(dist|web\/dist)\//.test(f));
const text = (f: string) => readFileSync(f, 'utf8');
const source = all.filter((f) => /\.(ts|mjs)$/.test(f));

describe('files stay within 250 lines', () => {
  test.each(all.filter((f) => /\.(mjs|ts|md|json|ya?ml)$|justfile$/.test(f)).map((f) => [f.slice(root.length + 1), f]))('%s', (_n, f) => {
    expect(text(f as string).split('\n').length).toBeLessThanOrEqual(250);
  });
});

describe('no HTML injection, no core imports', () => {
  test('phase A ships no page module: the React page OracleDigPage stays in core until the port (PHASE-B.md)', () => {
    expect(all.filter((f) => f.endsWith('.mjs'))).toEqual([]);
    expect(manifest.pages ?? []).toEqual([]);
  });

  test('no file imports arra\'s source (@/..., @tools/..., ../arra-oracle-v3), nor drizzle: a plugin folder has no node_modules', () => {
    for (const f of source.filter((x) => !x.includes('/tests/'))) {
      const code = text(f).replace(/\/\/.*$/gm, '');
      expect(code).not.toMatch(/from\s+['"](@\/|@tools\/|@tests\/|[./]*\/?arra-oracle-v3)/);
      expect(code).not.toMatch(/from\s+['"]drizzle-orm/);
    }
  });

  test('every file that talks to arra over HTTP or opens a database is one of the two seams (dig-core.ts, dig-db.ts)', () => {
    for (const f of source.filter((x) => !x.includes('/tests/'))) {
      const code = text(f).replace(/\/\/.*$/gm, '');
      const name = f.slice(root.length + 1);
      if (/\bfetch\(/.test(code)) expect(name).toBe('dig-core.ts');
      if (/new Database\(/.test(code)) expect(name).toBe('dig-db.ts');
    }
  });
});

describe('plugin.json matches the files', () => {
  test('entry, the migrations folder and its journal exist', () => {
    for (const f of [manifest.entry, `${manifest.db.migrations}/meta/_journal.json`]) expect(existsSync(join(root, f))).toBe(true);
  });

  test('every handler the manifest names is a named function export of the entry, and the entry has no default export', async () => {
    const mod = await import(join(root, manifest.entry));
    const handlers = [...manifest.apiRoutes.map((r: any) => r.handler), ...manifest.mcpTools.map((t: any) => t.handler)];
    expect(handlers.length).toBeGreaterThan(0);
    for (const h of handlers) expect(typeof mod[h]).toBe('function');
    expect('default' in mod).toBe(false);
  });

  test('`provides` is left to be derived', () => {
    expect('provides' in manifest).toBe(false);
  });
});
