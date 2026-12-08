// Parity: the plugin answers like core's in-tree oracle-dig (src/plugins/oracle-dig in ARRA_DIR). The same request goes
// through arra's loader to both, each on its own fresh database; the answers (HTTP status + body bytes, or the MCP result)
// and the rows left in the database must match once ids and clocks are masked. The plugin's trace calls go over HTTP to a
// real server of arra's trace routes; core's call its handlers in process.
import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { ARRA_DIR, manifest } from './helpers.ts';
import { coreDb, loadCoreDig, loadPlugin, sessionRoot, startTraceServer, tempDir } from './rig.ts';
import { closeDb } from '../dig-db.ts';

const UUID = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/g;
const CLOCK = /"(createdAt|updatedAt|created_at|updated_at)":\s*("[^"]*"|\d+)/g; // an ISO string stays a string: "<clock>" vs <clock>
const mask = (text: string, keys: string[] = []) => {
  let out = text.replace(UUID, '<uuid>').replace(CLOCK, (_m, key, value) => `"${key}":${value.startsWith('"') ? '"<clock>"' : '<clock>'}`);
  for (const key of keys) out = out.replace(new RegExp(`"${key}":\\s*\\d+`, 'g'), `"${key}":<clock>`);
  return out;
};

// RECORD_GOLDEN=1 bun test tests/parity.test.ts writes what core answered to tests/golden/scenario.json; tests/golden.test.ts
// replays the same steps against the plugin alone, so the net survives the day core's src/plugins/oracle-dig is deleted.
const recorded: Array<{ step: Step; answer: string }> = [];
const ROOT = sessionRoot(); // steps say '<root>'; the answer says '<root>' again, so a golden does not depend on a temp path
let pathA = ''; let pathB = ''; let server: { url: string; stop: () => void };
let core: any; let plugin: any; let coreApp: any; let pluginApp: any;
const app = (runtime: any) => { const App = runtime.routes[0].constructor; const a = new App(); for (const r of runtime.routes) a.use(r); return a; };

beforeAll(async () => {
  pathA = join(tempDir(), 'core.db'); pathB = join(tempDir(), 'plugin.db');
  server = await startTraceServer();
  process.env.ORACLE_HTTP_URL = server.url; // the plugin's route to arra; core's handlers ignore it
  await coreDb(pathA); core = await loadCoreDig(); coreApp = app(core);
  plugin = (await loadPlugin(await coreDb(pathB))).runtime; pluginApp = app(plugin);
});
afterAll(() => {
  server.stop(); closeDb();
  if (process.env.RECORD_GOLDEN === '1') {
    mkdirSync(join(import.meta.dir, 'golden'), { recursive: true });
    writeFileSync(join(import.meta.dir, 'golden/scenario.json'), JSON.stringify(recorded.filter((r) => !JSON.stringify(r.step).includes('parentTraceId')), null, 1) + '\n');
  }
});

/** Run `fn` with arra's default connection (and the plugin's handle) on `path`. */
async function on<T>(path: string, fn: () => Promise<T>): Promise<T> { await coreDb(path); return fn(); }

type Step = { tool?: string; post?: unknown; get?: string; as?: string[] };
async function answer(runtime: any, a: any, step: Step): Promise<string> {
  const post = step.post === undefined ? undefined : JSON.parse(JSON.stringify(step.post).replaceAll('<root>', ROOT));
  let out: string;
  if (step.tool) out = JSON.stringify(await runtime.callMcpTool(step.tool, post));
  else if (step.get !== undefined) { const r = await a.handle(new Request(`http://local/api/plugins/oracle-dig${step.get}`)); out = `${r.status} ${await r.text()}`; }
  else { const r = await a.handle(new Request('http://local/api/plugins/oracle-dig', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(post) })); out = `${r.status} ${await r.text()}`; }
  return out.replaceAll(ROOT, '<root>');
}
async function both(step: Step) {
  // a pause after each write, so no two findings share a millisecond: ties in `ORDER BY updated_at` are a coin toss
  const fromCore = await on(pathA, () => answer(core, coreApp, step)); await Bun.sleep(3);
  const fromPlugin = await on(pathB, () => answer(plugin, pluginApp, step)); await Bun.sleep(3);
  recorded.push({ step, answer: mask(fromCore, step.as) });
  return [mask(fromCore, step.as), mask(fromPlugin, step.as)] as const;
}
async function rows(path: string): Promise<string> {
  const sqlite = await coreDb(path);
  return mask(JSON.stringify(['oracle_findings', 'oracle_finding_evidence', 'trace_log'].map((t) => sqlite.prepare(`SELECT * FROM ${t} ORDER BY ${t === 'oracle_findings' ? 'subject' : 'id'}`).all())), ['as_of_ts']);
}

const base = { dug_by: '[m5:digger]', as_of_ts: 1783814400000, as_of_commit: 'abc123', topic: 'parity' };
const web = { kind: 'web', web: { url: 'https://github.com/Soul-Brews-Studio/arra-oracle-v3/issues/2781', fetched_at: '2026-07-12T00:00:00.000Z' } };
const trace = {
  query: 'oracle_dig parity', project: 'Soul-Brews-Studio/arra-oracle-v3',
  foundFiles: [{ path: 'github.com/Soul-Brews-Studio/arra-oracle-v3/blob/alpha/src/plugins/oracle-dig/index.ts#L1', type: 'other', confidence: 'high' }, { path: 'src/db/schema.ts:12', type: 'other' }],
  foundCommits: [{ hash: 'abc123', shortHash: 'abc123', date: '2026-07-12', message: 'test commit' }],
  foundIssues: [{ number: 2781, title: 'Phase 4 wiring', state: 'open', url: 'https://github.com/Soul-Brews-Studio/arra-oracle-v3/issues/2781' }],
};
const sessions = () => ({ projectsDir: '<root>', limit: 1 });

describe('writes answer like core, status and bytes', () => {
  test('POST with direct evidence of every kind and a named confidence', async () => {
    const [a, b] = await both({ post: { ...base, subject: 'direct', relation: 'has', object: 'evidence', confidence: 'high', evidence: [web,
      { kind: 'github', github: { owner: 'o', repo: 'r', path: 'p.ts', ref: 'main', line: 3 }, commit: 'c1' },
      { kind: 'session', session: { sessionId: 's1', oracle: '[m5:x]' } }, { kind: 'oracle_msg', oracle_msg: { from: '[m5:y]', at: '2026-07-12T00:00:00.000Z' } }] } });
    expect(b).toBe(a);
    expect(a).toMatch(/^200 /);
    expect(a).toContain('"evidenceCount":4');
  });

  test('POST with a trace (files, commits, issues) and sessions: the trace crosses HTTP in the plugin, not in core', async () => {
    const [a, b] = await both({ post: { ...base, subject: 'composed', confidence: 0.7, evidence: [web], trace, sessions: sessions() } });
    expect(b).toBe(a);
    expect(a).toContain('"evidenceCount":6');
    expect(a).toContain('"traceList"');
  });

  test('the MCP tool oracle_dig answers the same result object', async () => {
    const [a, b] = await both({ tool: 'oracle_dig', post: { ...base, subject: 'mcp', confidence: 'low', evidence: [web], trace } });
    expect(b).toBe(a);
    expect(a).toContain('"ok":true');
  });

  test('as_of_ts left out defaults to now, in both', async () => {
    const [a, b] = await both({ post: { dug_by: 'd', subject: 'now', evidence: [web] }, as: ['asOfTs'] });
    expect(b).toBe(a);
  });

  test('errors: the same status and words', async () => {
    for (const post of [{ subject: 's' }, { dug_by: 'd' }, { subject: 's', dug_by: 'd' }, { subject: 's', dug_by: 'd', evidence: [{ kind: 'carrier-pigeon' }] },
      { subject: 's', dug_by: 'd', evidence: ['nope'] }]) {
      const [a, b] = await both({ post });
      expect(b).toBe(a);
      expect(a).toMatch(/^400 \{"ok":false,"error":"/);
    }
    const [a, b] = await both({ tool: 'oracle_dig', post: { subject: 's' } });
    expect(b).toBe(a);
    expect(a).toContain('"error":"dug_by is required"');
  });

  test('a trace with no query is refused with core\'s words (nothing is sent to arra)', async () => {
    for (const bad of [{ query: '   ' }, { project: 'x' }]) {
      const [a, b] = await both({ post: { ...base, subject: 't', trace: bad } });
      expect(b).toBe(a);
      expect(a).toMatch(/^400 .*oracle_trace failed/);
    }
  });
});

describe('reads answer like core', () => {
  test('GET lists newest first with every filter, paging and the hasMore flag', async () => {
    for (const subject of ['alpha one', 'alpha two', 'beta']) await both({ post: { ...base, subject, topic: subject.startsWith('alpha') ? 'a' : 'b', evidence: [web] } });
    for (const get of ['', '?subject=alpha', '?topic=b', '?topic=par', '?subject=ALPHA', '?subject=alpha&topic=a&confidence=0.5', '?dug_by=%5Bm5%3Adigger%5D', '?dugBy=nobody', '?confidence=0.9', '?limit=2', '?limit=2&offset=2', '?limit=0&offset=-5', '?limit=1000', '?limit=abc']) {
      const [a, b] = await both({ get, as: ['asOfTs'] });
      expect(b).toBe(a);
      expect(a).toMatch(/^200 \{"ok":true,"findings":/);
    }
  });

  test('oracle_sessions: the same scan result, as a tool', async () => {
    const [a, b] = await both({ tool: 'oracle_sessions', post: { projectsDir: '<root>', limit: 5 } });
    expect(b).toBe(a);
    const [c, d] = await both({ tool: 'oracle_sessions', post: { projectsDir: '<root>/missing' } });
    expect(d).toBe(c);
  });

  test('what is left in the tables, trace_log included, is the same row for row', async () => {
    expect(await rows(pathB)).toBe(await rows(pathA));
    expect((await rows(pathA)).match(/"subject"/g)!.length).toBeGreaterThan(5);
  });
});

describe('the handlers called directly', () => {
  test('a method the route does not serve is 405 { ok:false, error } in both', async () => {
    const coreMod = await import(join(ARRA_DIR, 'src/plugins/oracle-dig/index.ts'));
    const pluginMod = await import('../index.ts');
    const ctx = { source: 'api' as const, plugin: 'oracle-dig', request: new Request('http://local/x', { method: 'PUT' }) };
    expect(await pluginMod.oracleDigApiRoute(ctx)).toEqual(await coreMod.oracleDigApiRoute(ctx));
  });

  test('the manifest\'s tools carry core\'s input schemas, descriptions and flags', async () => {
    const coreManifest = JSON.parse(await Bun.file(join(ARRA_DIR, 'src/plugins/oracle-dig/plugin.json')).text());
    expect(manifest.mcpTools).toEqual(coreManifest.mcpTools);
    expect(manifest.apiRoutes).toEqual(coreManifest.apiRoutes);
  });
});

describe('the one known difference of phase A (REST instead of core\'s in-process call)', () => {
  test('a trace naming a parent that does not exist: core stores it, arra\'s REST route answers 404, so oracle_dig answers 400', async () => {
    const post = { ...base, subject: 'orphan', evidence: [web], trace: { query: 'q', parentTraceId: 'missing-parent' } };
    const [a, b] = await both({ post });
    expect(a).toMatch(/^200 .*"traceId"/);
    expect(b).toBe('400 {"ok":false,"error":"oracle_trace failed: {\\"success\\":false,\\"error\\":\\"Parent trace not found: missing-parent\\"}"}');
  });
});
