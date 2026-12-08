// The loader contract: the plugin goes through arra's REAL loader (src/plugins/unified-loader.ts) and the catalog reader
// (src/catalog/installed.ts), with the db context the server passes. Run with ARRA_DIR=<arra checkout>.
import { describe, expect, test } from 'bun:test';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { arra, manifest, stage } from './helpers.ts';
import { coreDb, loadPlugin, sessionRoot, tempDir } from './rig.ts';

const edit = (fn: (m: any) => void) => (dir: string) => {
  const file = join(dir, 'plugin.json');
  const m = JSON.parse(readFileSync(file, 'utf8'));
  fn(m);
  writeFileSync(file, JSON.stringify(m));
};
const get = async (runtime: any, path: string) => runtime.routes[0].handle(new Request(`http://local${path}`));

describe('the loader accepts the plugin', () => {
  test('one plugin, no warnings, status ok, and every surface of plugin.json is registered', async () => {
    const { runtime, warnings } = await loadPlugin(await coreDb(join(tempDir(), 'oracle.db')));
    expect(warnings).toEqual([]);
    expect(runtime.pluginCount).toBe(1);
    expect(runtime.pluginStatuses()).toEqual([{ name: 'oracle-dig', status: 'ok' }]);
    expect(runtime.mcpTools.map((t: any) => t.name)).toEqual(['oracle_dig', 'oracle_sessions']);
    expect(runtime.routes.length).toBe(1);
    expect(runtime.menu.map((m: any) => [m.section, m.label, m.path, m.order])).toEqual([['memory', 'Dig', '/oracle-dig', 80]]);
  });

  test('the catalog reader keeps the menu (memory > Dig, also /dig), the tier and what it provides', async () => {
    const { readInstalled } = await arra('catalog/installed.ts');
    const found = readInstalled(stage().dir);
    expect(found).not.toBeNull();
    expect(found.def.name).toBe('oracle-dig');
    expect(found.def.tier).toBe('standard');
    expect(found.def.menu).toEqual(manifest.menu);
    expect(found.def.api).toEqual(['/api/plugins/oracle-dig']);
    expect([...found.def.provides].sort()).toEqual(['api', 'mcp', 'menu']);
  });
});

describe('the handlers answer through the loader', () => {
  test('POST stores a finding with evidence; GET lists it; both go through the plugin\'s own database handle', async () => {
    const sqlite = await coreDb(join(tempDir(), 'oracle.db'));
    const { runtime } = await loadPlugin(sqlite);
    const post = await runtime.routes[0].handle(new Request('http://local/api/plugins/oracle-dig', {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ subject: 'contract', dug_by: '[m5:test]', as_of_ts: 1783814400000, confidence: 'high', evidence: [{ kind: 'web', web: { url: 'https://example.test' } }] }),
    }));
    expect(post.status).toBe(200);
    const body = await post.json() as any;
    expect(body).toMatchObject({ ok: true, evidenceCount: 1, finding: { subject: 'contract', confidence: 0.9, tenantId: 'default' } });
    expect(sqlite.prepare('SELECT count(*) AS n FROM oracle_findings').get()).toEqual({ n: 1 });
    const list = await (await get(runtime, '/api/plugins/oracle-dig?subject=contr')).json() as any;
    expect(list).toMatchObject({ ok: true, total: 1, hasMore: false });
    expect(list.findings[0].id).toBe(body.finding.id);
  });

  test('the MCP tools read their arguments from the body; oracle_sessions scans a projects folder', async () => {
    const { runtime } = await loadPlugin(await coreDb(join(tempDir(), 'oracle.db')));
    const sessions = await runtime.callMcpTool('oracle_sessions', { projectsDir: sessionRoot(), limit: 1 }) as any;
    expect(sessions).toMatchObject({ ok: true, body: { ok: true, capability: 'oracle_sessions', total: 2 } });
    expect(sessions.body.sessions[0]).toMatchObject({ sessionId: 'session-2781', messageCount: 2, oracle: '[m5:digger]' });
    const dug = await runtime.callMcpTool('oracle_dig', { subject: 'tool', dug_by: 'x', sessions: { projectsDir: sessionRoot(), limit: 1 } }) as any;
    expect(dug).toMatchObject({ ok: true, body: { ok: true, evidenceCount: 1, finding: { evidence: [{ kind: 'session', sessionId: 'session-2781' }] } } });
  });

  test('errors keep core\'s words and status: 400 with { ok:false, error }', async () => {
    const { runtime } = await loadPlugin(await coreDb(join(tempDir(), 'oracle.db')));
    const res = await runtime.routes[0].handle(new Request('http://local/api/plugins/oracle-dig', {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ subject: 's' }),
    }));
    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({ ok: false, error: 'dug_by is required' });
    expect(await runtime.callMcpTool('oracle_dig', { subject: 's', dug_by: 'd' })).toMatchObject({ ok: false, error: 'oracle_dig requires evidence[], trace dig points, or session results' });
  });
});

describe('what the loader refuses (so a break would show here)', () => {
  test('a handler name that index.ts does not export is { ok:false, handler not found }, not a silent default', async () => {
    const { runtime } = await loadPlugin(await coreDb(join(tempDir(), 'oracle.db')), edit((m) => { m.mcpTools[0].handler = 'oracleDigTypo'; }));
    expect(await runtime.callMcpTool('oracle_dig', {})).toMatchObject({ ok: false, error: expect.stringContaining('handler not found') });
  });

  test('a db block naming a table core may not hand over is refused, the plugin degrades and answers 503', async () => {
    const { runtime } = await loadPlugin(await coreDb(join(tempDir(), 'oracle.db')), edit((m) => { m.db.adopts.push('oracle_documents'); m.db.tables.push('oracle_documents'); }));
    expect(runtime.pluginStatuses()[0]).toMatchObject({ name: 'oracle-dig', status: 'degraded' });
    expect(await runtime.callMcpTool('oracle_sessions', {})).toMatchObject({ ok: false, status: 503, error: 'plugin db not migrated' });
  });
});
