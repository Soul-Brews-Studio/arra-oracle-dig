// Transcript previews are the whole machine's: only a caller that shows the server's master token gets them.
import { afterEach, describe, expect, test } from 'bun:test';
import { oracleDig, oracleSessionsTool } from '../index.ts';
import { manifest } from './helpers.ts';
import { sessionRoot } from './rig.ts';
import { apiRequest, ctxFor, fakeCore, freshDb, withEnv } from './fake-host.ts';

const undo: Array<() => void> = [];
afterEach(() => { while (undo.length) undo.pop()!(); });
const env = (vars: Record<string, string | undefined>) => undo.push(withEnv({ ARRA_API_TOKEN: undefined, ARRA_API_KEY: undefined, ORACLE_MCP_HTTP_TOKEN: undefined, ...vars }));
const bearer = (token: string) => apiRequest('POST', { authorization: `Bearer ${token}` });
const scan = (request?: Request, source?: 'api' | 'mcp' | 'plugin') => oracleSessionsTool(ctxFor(freshDb(), 'default', { projectsDir: sessionRoot() }, request, source)) as Promise<any>;
function refused(result: any) {
  expect(result).toMatchObject({ ok: false, status: 403, error: expect.stringContaining('only the owner') });
  expect(JSON.stringify(result)).not.toContain('wire oracle_dig');
}

describe('oracle_sessions is the owner\'s', () => {
  test('a tool call is refused: the plugin cannot tell the owner from a member or a paired oracle', async () => {
    env({ ARRA_API_TOKEN: 'made-up-master' });
    refused(await scan());
    refused(await scan(undefined, 'plugin'));
  });

  test('REST with another credential, none, or on a server with no token at all is refused', async () => {
    env({ ARRA_API_TOKEN: 'made-up-master' });
    refused(await scan(bearer('a-member-token')));
    refused(await scan(apiRequest('POST', { cookie: 'oracle_session=x' })));
    env({});
    refused(await scan(apiRequest('POST')));
    refused(await scan(bearer('anything')));
  });

  test('the master token opens it: ORACLE_MCP_HTTP_TOKEN, else ARRA_API_TOKEN, or ARRA_API_KEY', async () => {
    env({ ARRA_API_TOKEN: 'made-up-master' });
    expect((await scan(bearer('made-up-master'))).body.total).toBe(2);
    env({ ORACLE_MCP_HTTP_TOKEN: 'made-up-mcp', ARRA_API_TOKEN: 'made-up-api' });
    expect((await scan(bearer('made-up-mcp'))).ok).toBe(true);
    refused(await scan(bearer('made-up-api')));
    env({ ARRA_API_KEY: 'made-up-key' });
    expect((await scan(bearer('made-up-key'))).ok).toBe(true);
  });

  test('oracle_dig with sessions is refused the same way, before anything is traced or stored', async () => {
    env({ ARRA_API_TOKEN: 'made-up-master' });
    const fake = fakeCore();
    undo.push(fake.stop, withEnv({ ORACLE_HTTP_URL: fake.url }));
    const db = freshDb();
    const root = sessionRoot();
    for (const extra of [{ sessions: { projectsDir: root } }, { includeSessions: true, projectsDir: root }, { include_sessions: true, projectsDir: root }]) {
      refused(await oracleDig(ctxFor(db, 'default', { subject: 's', dug_by: 'd', trace: { query: 'q' }, ...extra })));
    }
    expect(fake.seen).toEqual([]);
    expect(db.get<{ n: number }>('SELECT count(*) AS n FROM oracle_findings')!.n).toBe(0);
  });

  test('the owner\'s oracle_dig with sessions stores them', async () => {
    env({ ARRA_API_TOKEN: 'made-up-master' });
    const result = await oracleDig(ctxFor(freshDb(), 'blue', { subject: 's', dug_by: 'd', sessions: { projectsDir: sessionRoot(), limit: 1 } }, bearer('made-up-master'))) as any;
    expect(result.body).toMatchObject({ evidenceCount: 1, finding: { tenantId: 'blue', evidence: [{ kind: 'session', tenantId: 'blue' }] } });
  });

  test('oracle_sessions is not marked readOnly, so a read-only member does not see it', () => {
    expect(manifest.mcpTools.find((t: any) => t.name === 'oracle_sessions').readOnly).toBe(false);
  });
});
