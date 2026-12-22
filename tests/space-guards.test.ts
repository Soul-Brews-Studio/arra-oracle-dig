// The edges of "whose call is this": the master token exactly, the Bearer word, a host with no clause, no space id.
import { afterEach, describe, expect, test } from 'bun:test';
import { oracleDig, oracleDigApiRoute, oracleSessionsTool } from '../index.ts';
import { insertFinding } from '../dig-store.ts';
import { sessionRoot } from './rig.ts';
import { apiRequest, ctxFor, freshDb, withEnv } from './fake-host.ts';

const undo: Array<() => void> = [];
afterEach(() => { while (undo.length) undo.pop()!(); });
const master = () => undo.push(withEnv({ ARRA_API_TOKEN: 'made-up-master', ARRA_API_KEY: undefined, ORACLE_MCP_HTTP_TOKEN: undefined }));
const scan = (authorization: string) =>
  oracleSessionsTool(ctxFor(freshDb(), 'default', { projectsDir: sessionRoot() }, apiRequest('POST', { authorization }))) as Promise<any>;
const evidence = [{ kind: 'web', web: { url: 'https://example.test' } }];
const count = (db: ReturnType<typeof freshDb>) => db.get<{ n: number }>('SELECT count(*) AS n FROM oracle_findings')!.n;

describe('the master token exactly', () => {
  test.each(['made-up', 'made-up-maste', 'made-up-master-and-more', 'xmade-up-master'])('%s is not it', async (token) => {
    master();
    expect(await scan(`Bearer ${token}`)).toMatchObject({ ok: false, status: 403 });
  });

  test('it counts only after the word Bearer', async () => {
    master();
    expect((await scan('Bearer made-up-master')).ok).toBe(true);
    for (const header of ['made-up-master', 'Basic made-up-master', 'Token made-up-master']) expect(await scan(header)).toMatchObject({ ok: false, status: 403 });
  });
});

describe('a host that answers no clause', () => {
  test('lists the caller\'s own space only, never every row', async () => {
    const db = freshDb();
    for (const space of ['default', 'blue']) insertFinding(db, { id: `f-${space}`, tenantId: space, subject: 'made-up', dugBy: 'd', asOfTs: 1, confidence: 0.5 });
    const ctx = ctxFor(db, 'blue', {}, apiRequest('GET'));
    ctx.host.tenant.where = () => ({ clause: '', params: [] });
    expect(((await oracleDigApiRoute(ctx)) as any).body).toMatchObject({ total: 1, findings: [{ id: 'f-blue' }] });
  });
});

describe('a space id the host does not give', () => {
  test.each([['undefined', undefined], ['null', null], ['empty', ''], ['blank', '  '], ['a number', 7], ['every space', '*']])(
    '%s: the call fails and nothing is stored or listed, never `default`', async (_name, id) => {
      const db = freshDb();
      insertFinding(db, { id: 'f-default', tenantId: 'default', subject: 'made-up', dugBy: 'd', asOfTs: 1, confidence: 0.5 });
      const ctx = ctxFor(db, 'blue', { subject: 's', dug_by: 'd', evidence }, apiRequest('POST'));
      ctx.host.tenant.id = () => id as any;
      expect(await oracleDig(ctx)).toMatchObject({ ok: false, status: 403, error: expect.stringContaining('space id') });
      expect(await oracleDigApiRoute({ ...ctx, request: apiRequest('GET') })).toMatchObject({ ok: false, status: 403 });
      expect(count(db)).toBe(1);
    });
});

describe('a body that names a space', () => {
  test.each(['tenantId', 'tenant_id', 'tenant', 'orgId', 'org_id'])('%s of another space is refused by name, one\'s own is fine', async (key) => {
    const db = freshDb();
    const dig = (space: string) => oracleDig(ctxFor(db, 'default', { subject: 's', dug_by: 'd', evidence, [key]: space }, apiRequest('POST')));
    expect(await dig('blue')).toMatchObject({ ok: false, status: 403, error: expect.stringContaining(`${key} may not name another one`) });
    expect(count(db)).toBe(0);
    expect((await dig('Default')).ok).toBe(true);
  });
});
