// Golden replay: the steps parity.test.ts ran against core (recorded in tests/golden/scenario.json with
// RECORD_GOLDEN=1 bun test tests/parity.test.ts) run against the plugin ALONE, on a fresh database, and must answer the
// recorded bytes. This is what keeps the parity net once core no longer has src/plugins/oracle-dig. It still needs arra's
// loader, arra's core migrations and arra's trace routes (the plugin reaches oracle_trace through them), not core's oracle-dig.
import { afterAll, beforeAll, expect, test } from 'bun:test';
import { join } from 'node:path';
import { coreDb, loadPlugin, sessionRoot, startTraceServer, tempDir } from './rig.ts';
import { closeDb } from '../dig-db.ts';

const UUID = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/g;
const CLOCK = /"(createdAt|updatedAt|created_at|updated_at)":\s*("[^"]*"|\d+)/g; // an ISO string stays a string: "<clock>" vs <clock>
const mask = (text: string, keys: string[] = []) => keys.reduce((out, key) => out.replace(new RegExp(`"${key}":\\s*\\d+`, 'g'), `"${key}":<clock>`), text.replace(UUID, '<uuid>').replace(CLOCK, (_m, key, value) => `"${key}":${value.startsWith('"') ? '"<clock>"' : '<clock>'}`));
const golden: Array<{ step: any; answer: string }> = await Bun.file(join(import.meta.dir, 'golden/scenario.json')).json();

let server: { url: string; stop: () => void };
beforeAll(async () => { server = await startTraceServer(); process.env.ORACLE_HTTP_URL = server.url; });
afterAll(() => { server.stop(); closeDb(); });

test('the golden scenario is not empty: writes of every kind, errors, and reads', () => {
  expect(golden.length).toBeGreaterThan(20);
  expect(golden.some((g) => g.answer.startsWith('400 '))).toBe(true);
  expect(golden.some((g) => g.step.get !== undefined)).toBe(true);
  expect(golden.some((g) => g.step.tool === 'oracle_sessions')).toBe(true);
});

test('replayed against the plugin alone, every step answers the recorded status and bytes', async () => {
  const root = sessionRoot();
  const { runtime } = await loadPlugin(await coreDb(join(tempDir(), 'oracle.db')));
  const App = runtime.routes[0].constructor; const app = new App(); for (const r of runtime.routes) app.use(r);
  const mismatches: string[] = [];
  for (const { step, answer } of golden) {
    const post = step.post === undefined ? undefined : JSON.parse(JSON.stringify(step.post).replaceAll('<root>', root));
    let got: string;
    if (step.tool) got = JSON.stringify(await runtime.callMcpTool(step.tool, post));
    else if (step.get !== undefined) { const r = await app.handle(new Request(`http://local/api/plugins/oracle-dig${step.get}`)); got = `${r.status} ${await r.text()}`; }
    else { const r = await app.handle(new Request('http://local/api/plugins/oracle-dig', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(post) })); got = `${r.status} ${await r.text()}`; }
    got = mask(got.replaceAll(root, '<root>'), step.as);
    if (got !== answer) mismatches.push(`${JSON.stringify(step).slice(0, 120)}\n  want ${answer.slice(0, 200)}\n  got  ${got.slice(0, 200)}`);
    await Bun.sleep(3);
  }
  expect(mismatches).toEqual([]);
});
