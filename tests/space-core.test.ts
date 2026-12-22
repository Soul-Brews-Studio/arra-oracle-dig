// The same through arra itself: its trace routes behind its own tenant fetch layer, a private space with its own token,
// the plugin loaded by its loader. Where the trace row lands is read from the database.
import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { join } from 'node:path';
import { arra } from './helpers.ts';
import { coreDb, loadPlugin, tempDir } from './rig.ts';
import { withEnv } from './fake-host.ts';

const SPACE = 'vaultx';
let server: ReturnType<typeof Bun.serve>;
let undo: () => void;
beforeAll(async () => {
  const { createRoutes } = await arra('routes/traces/routes.gen.ts');
  const { createTenantFetch } = await arra('middleware/tenant.ts');
  const app = createRoutes();
  server = Bun.serve({ port: 0, hostname: '127.0.0.1', fetch: createTenantFetch((request: Request) => app.handle(request)) });
  undo = withEnv({ ORACLE_HTTP_URL: `http://127.0.0.1:${server.port}`, ORACLE_PRIVATE_SPACES: SPACE, ORACLE_TENANT_TOKENS: `${SPACE}=made-up-token`, ORACLE_TENANT_TOKEN: undefined });
});
afterAll(() => { server.stop(true); undo(); });

const body = { subject: 'core', dug_by: 'd', trace: { query: 'a made-up question', foundFiles: [{ path: 'a.md', type: 'other' }] } };

describe('through arra', () => {
  test('a REST dig in a private space: the trace and the finding are in that space; a tool call with no token is refused', async () => {
    const sqlite = await coreDb(join(tempDir(), 'oracle.db'));
    const { runtime } = await loadPlugin(sqlite);
    const { createTenantFetch, runWithTenant } = await arra('middleware/tenant.ts');
    const front = createTenantFetch((request: Request) => runtime.routes[0].handle(request));
    const res = await front(new Request('http://local/api/plugins/oracle-dig', {
      method: 'POST', body: JSON.stringify(body),
      headers: { 'content-type': 'application/json', 'x-oracle-tenant': SPACE, 'x-oracle-tenant-token': 'made-up-token' },
    }));
    expect(res.status).toBe(200);
    const spaces = () => ['trace_log', 'oracle_findings', 'oracle_finding_evidence'].map((t) => sqlite.prepare(`SELECT tenant_id FROM ${t}`).all());
    const only = [{ tenant_id: SPACE }];
    expect(spaces()).toEqual([only, only, only]);

    const tool = await runWithTenant(SPACE, () => runtime.callMcpTool('oracle_dig', body)) as any;
    expect(tool).toMatchObject({ ok: false, error: expect.stringContaining('tenant token required') });
    expect(spaces()).toEqual([only, only, only]);
  });
});
