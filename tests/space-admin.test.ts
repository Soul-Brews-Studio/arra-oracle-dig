// Two different master tokens: arra's route check wants one, "who is the owner" wants the other, so sessions stay closed.
// Through arra's real plugin route mount, which runs that check before the plugin.
import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { join } from 'node:path';
import { arra } from './helpers.ts';
import { coreDb, loadPlugin, sessionRoot, tempDir } from './rig.ts';
import { withEnv } from './fake-host.ts';

let send: (token: string) => Promise<number>;
beforeAll(async () => {
  const { runtime } = await loadPlugin(await coreDb(join(tempDir(), 'oracle.db')));
  const { pluginAuthFailure } = await arra('plugins/route-guard.ts');
  const root = sessionRoot();
  send = async (token) => {
    const request = new Request('http://local/api/plugins/oracle-dig', {
      method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` },
      body: JSON.stringify({ subject: 's', dug_by: 'd', sessions: { projectsDir: root } }),
    });
    return (pluginAuthFailure(request) ?? await runtime.routes[0].handle(request)).status;
  };
});

let undo = () => {};
afterAll(() => undo());
const env = (mcp: string | undefined, api: string) => { undo(); undo = withEnv({ ORACLE_MCP_HTTP_TOKEN: mcp, ARRA_API_TOKEN: api, ARRA_API_KEY: undefined }); };

describe('the admin token through arra and the plugin', () => {
  test('ORACLE_MCP_HTTP_TOKEN and ARRA_API_TOKEN differ: neither gets sessions', async () => {
    env('made-up-mcp', 'made-up-api');
    expect(await send('made-up-mcp')).toBe(401);
    expect(await send('made-up-api')).toBe(403);
  });

  test('the same value, or ARRA_API_TOKEN alone: it gets them', async () => {
    env('made-up-one', 'made-up-one');
    expect(await send('made-up-one')).toBe(200);
    env(undefined, 'made-up-api');
    expect(await send('made-up-api')).toBe(200);
  });
});
