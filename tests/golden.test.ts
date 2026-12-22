// Golden replay: the steps recorded from core's in-tree oracle-dig (tests/golden/scenario.json: 12 parity tests, 2026-12-08,
// at the commit that still had src/plugins/oracle-dig) run against the plugin ALONE, on a fresh database, and must answer the
// recorded bytes and leave the recorded rows (tests/golden/rows.txt, trace_log included). Core's copy is gone, so this is the
// parity net. It needs arra's loader and host, arra's core migrations and arra's trace routes (the plugin reaches oracle_trace
// through them), not core's oracle-dig. tests/golden/core-manifest.json is core's tool and route declarations at that commit.
import { afterAll, beforeAll, expect, test } from 'bun:test';
import { join } from 'node:path';
import { coreDb, loadPlugin, sessionRoot, startTraceServer, tempDir } from './rig.ts';
import { manifest } from './helpers.ts';
import { withEnv } from './fake-host.ts';
import { oracleDigApiRoute, oracleSessionsTool } from '../index.ts';

const UUID = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/g;
const CLOCK = /"(createdAt|updatedAt|created_at|updated_at)":\s*("[^"]*"|\d+)/g; // an ISO string stays a string: "<clock>" vs <clock>
const mask = (text: string, keys: string[] = []) => keys.reduce((out, key) => out.replace(new RegExp(`"${key}":\\s*\\d+`, 'g'), `"${key}":<clock>`), text.replace(UUID, '<uuid>').replace(CLOCK, (_m, key, value) => `"${key}":${value.startsWith('"') ? '"<clock>"' : '<clock>'}`));
const golden: Array<{ step: any; answer: string }> = await Bun.file(join(import.meta.dir, 'golden/scenario.json')).json();

let server: { url: string; stop: () => void };
// Sessions are the owner's now (dig-space.ts): the replay is the owner, with a made-up master key.
const owner = { authorization: 'Bearer made-up-key' };
let undo: () => void;
beforeAll(async () => { server = await startTraceServer(); undo = withEnv({ ORACLE_HTTP_URL: server.url, ARRA_API_KEY: 'made-up-key' }); });
afterAll(() => { server.stop(); undo(); });

test('the golden scenario is not empty: writes of every kind, errors, and reads', () => {
  expect(golden.length).toBeGreaterThan(20);
  expect(golden.some((g) => g.answer.startsWith('400 '))).toBe(true);
  expect(golden.some((g) => g.step.get !== undefined)).toBe(true);
  expect(golden.some((g) => g.step.tool === 'oracle_sessions')).toBe(true);
});

test('replayed against the plugin alone, every step answers the recorded status and bytes', async () => {
  const root = sessionRoot();
  const sqlite = await coreDb(join(tempDir(), 'oracle.db'));
  const { runtime } = await loadPlugin(sqlite);
  const App = runtime.routes[0].constructor; const app = new App(); for (const r of runtime.routes) app.use(r);
  const mismatches: string[] = [];
  for (const { step, answer } of golden) {
    const post = step.post === undefined ? undefined : JSON.parse(JSON.stringify(step.post).replaceAll('<root>', root));
    let got: string;
    // a tool call cannot show the owner, so the recorded oracle_sessions answers are asked with the owner's request
    if (step.tool === 'oracle_sessions') got = JSON.stringify(await oracleSessionsTool({ source: 'api', plugin: 'oracle-dig', body: post, request: new Request('http://local/x', { headers: owner }) }));
    else if (step.tool) got = JSON.stringify(await runtime.callMcpTool(step.tool, post));
    else if (step.get !== undefined) { const r = await app.handle(new Request(`http://local/api/plugins/oracle-dig${step.get}`)); got = `${r.status} ${await r.text()}`; }
    else { const r = await app.handle(new Request('http://local/api/plugins/oracle-dig', { method: 'POST', headers: { 'content-type': 'application/json', ...owner }, body: JSON.stringify(post) })); got = `${r.status} ${await r.text()}`; }
    got = mask(got.replaceAll(root, '<root>'), step.as);
    if (got !== answer) mismatches.push(`${JSON.stringify(step).slice(0, 120)}\n  want ${answer.slice(0, 200)}\n  got  ${got.slice(0, 200)}`);
    await Bun.sleep(3);
  }
  expect(mismatches).toEqual([]);
  const rows = mask(JSON.stringify(['oracle_findings', 'oracle_finding_evidence', 'trace_log'].map((t) => sqlite.prepare(`SELECT * FROM ${t} ORDER BY ${t === 'oracle_findings' ? 'subject' : 'id'}`).all())), ['as_of_ts']);
  // newer arra has trace_log.created_by (NULL for a route's trace); the recorded rows are older than the column
  expect(rows.replaceAll(',"created_by":null', '')).toBe((await Bun.file(join(import.meta.dir, 'golden/rows.txt')).text()).trim());
  expect(rows.match(/"subject"/g)!.length).toBeGreaterThan(5);
});

test('the tools and the route are core\'s declarations: names, schemas, descriptions, handlers, flags (the plugin only adds timeoutMs)', async () => {
  const core = await Bun.file(join(import.meta.dir, 'golden/core-manifest.json')).json();
  const noTimeout = (list: any[]) => list.map(({ timeoutMs, ...rest }) => rest);
  // changes on purpose: oracle_sessions is no longer readOnly, so a read-only member does not see it, and the three texts
  // about sessions say who gets them (tests/manifest.test.ts)
  const [dig, sessions] = manifest.mcpTools;
  const expected = structuredClone(core.mcpTools);
  Object.assign(expected[0], { description: dig.description });
  expected[0].inputSchema.properties.sessions.description = dig.inputSchema.properties.sessions.description;
  Object.assign(expected[1], { description: sessions.description, readOnly: false });
  expect(noTimeout(manifest.mcpTools)).toEqual(expected);
  expect(noTimeout(manifest.apiRoutes)).toEqual(core.apiRoutes);
  for (const entry of [...manifest.mcpTools, ...manifest.apiRoutes]) expect(entry.timeoutMs).toBe(30000);
});

test('a method the route does not serve is 405 { ok:false, error } (as in core)', async () => {
  const ctx = { source: 'api' as const, plugin: 'oracle-dig', request: new Request('http://local/x', { method: 'PUT' }) };
  expect(await oracleDigApiRoute(ctx)).toEqual({ ok: false, status: 405, error: 'method not allowed' });
});

// The one known difference from core, kept on purpose and said in dig-core.ts: the trace goes over arra's REST route, which
// is stricter than core's in-process call. A parent that does not exist: core stored the trace (200), the route answers 404.
test('a trace naming a parent that does not exist: oracle_dig answers 400 (core answered 200); nothing is stored', async () => {
  const sqlite = await coreDb(join(tempDir(), 'oracle.db'));
  const { runtime } = await loadPlugin(sqlite);
  const App = runtime.routes[0].constructor; const app = new App(); for (const r of runtime.routes) app.use(r);
  const post = { dug_by: 'd', subject: 'orphan', evidence: [{ kind: 'web', web: { url: 'https://example.test' } }], trace: { query: 'q', parentTraceId: 'missing-parent' } };
  const r = await app.handle(new Request('http://local/api/plugins/oracle-dig', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(post) }));
  expect(`${r.status} ${await r.text()}`).toBe('400 {"ok":false,"error":"oracle_trace failed: {\\"success\\":false,\\"error\\":\\"Parent trace not found: missing-parent\\"}"}');
  expect((sqlite.prepare('SELECT count(*) AS n FROM oracle_findings').get() as { n: number }).n).toBe(0);
});
