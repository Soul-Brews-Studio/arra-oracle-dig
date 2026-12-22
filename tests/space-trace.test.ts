// The trace of a finding goes to the caller's space, or the call is refused. It never goes without the space.
import { afterEach, describe, expect, test } from 'bun:test';
import { oracleDig } from '../index.ts';
import { apiRequest, ctxFor, fakeCore, freshDb, withEnv } from './fake-host.ts';

const body = { subject: 'made-up', dug_by: 'd', trace: { query: 'a made-up question', project: 'example/repo', foundFiles: [{ path: 'a.md' }] } };
const count = (db: ReturnType<typeof freshDb>) => db.get<{ n: number }>('SELECT count(*) AS n FROM oracle_findings')!.n;

const undo: Array<() => void> = [];
afterEach(() => { while (undo.length) undo.pop()!(); });
function core(refuse = false, env: Record<string, string | undefined> = {}) {
  const fake = fakeCore(refuse);
  undo.push(fake.stop, withEnv({ ORACLE_HTTP_URL: fake.url, ORACLE_TENANT_TOKEN: undefined, ORACLE_TENANT_ID: undefined, ORACLE_TENANT: undefined, ...env }));
  return fake;
}

describe('the trace follows the caller\'s space', () => {
  test('a REST call: both trace requests name the space and carry the token the caller showed', async () => {
    const fake = core();
    const db = freshDb();
    const result = await oracleDig(ctxFor(db, 'blue', body, apiRequest('POST', { 'x-oracle-tenant': 'blue', 'x-oracle-tenant-token': 'made-up-blue' })));
    expect(result.ok).toBe(true);
    expect(fake.seen.map((s) => [s.method, s.space, s.token])).toEqual([['POST', 'blue', 'made-up-blue'], ['GET', 'blue', 'made-up-blue']]);
  });

  test('a tool call has no request: the process\'s own ORACLE_TENANT_TOKEN goes along, the server\'s token list is not read', async () => {
    const fake = core(false, { ORACLE_TENANT_ID: 'Blue', ORACLE_TENANT_TOKEN: 'made-up-own', ORACLE_TENANT_TOKENS: 'blue=from-the-list' });
    await oracleDig(ctxFor(freshDb(), 'blue', body));
    expect(fake.seen.map((s) => [s.space, s.token])).toEqual([['blue', 'made-up-own'], ['blue', 'made-up-own']]);
    const without = core(false, { ORACLE_TENANT_TOKENS: 'blue=from-the-list' });
    await oracleDig(ctxFor(freshDb(), 'blue', body));
    expect(without.seen.map((s) => [s.space, s.token])).toEqual([['blue', null], ['blue', null]]);
  });

  test('the default space is named too', async () => {
    const fake = core();
    await oracleDig(ctxFor(freshDb(), 'default', body));
    expect(fake.seen.map((s) => s.space)).toEqual(['default', 'default']);
  });

  test('arra refuses the space: oracle_dig fails, stores nothing and does not try again without it', async () => {
    const fake = core(true);
    const db = freshDb();
    const result = await oracleDig(ctxFor(db, 'blue', body));
    expect(result).toMatchObject({ ok: false, error: expect.stringContaining('tenant token required') });
    expect(fake.seen.map((s) => s.space)).toEqual(['blue']);
    expect(count(db)).toBe(0);
  });

  test('a host that cannot say the space: refused before any request', async () => {
    const fake = core();
    const db = freshDb();
    const ctx = ctxFor(db, 'blue', body);
    delete ctx.host.tenant;
    expect(await oracleDig(ctx)).toMatchObject({ ok: false, error: expect.stringContaining('ctx.host.tenant') });
    expect(fake.seen).toEqual([]);
    expect(count(db)).toBe(0);
  });
});
