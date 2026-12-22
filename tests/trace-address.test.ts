// Where the trace of a finding may go, what goes with it, and what an error may say about that address.
import { afterEach, describe, expect, spyOn, test } from 'bun:test';
import { join } from 'node:path';
import { root } from './helpers.ts';
import { oracleDig } from '../index.ts';
import { coreTrace } from '../dig-core.ts';
import { apiRequest, ctxFor, fakeCore, freshDb, withEnv } from './fake-host.ts';

const body = { subject: 'made-up', dug_by: 'd', trace: { query: 'a made-up question', foundFiles: [{ path: 'a.md' }] } };
const count = (db: ReturnType<typeof freshDb>) => db.get<{ n: number }>('SELECT count(*) AS n FROM oracle_findings')!.n;
const clean = { ORACLE_HTTP_URL: undefined, ORACLE_API: undefined, NEO_ARRA_API: undefined, ORACLE_TENANT_ID: undefined, ORACLE_TENANT: undefined, ORACLE_TENANT_TOKEN: undefined };

const undo: Array<() => void> = [];
afterEach(() => { while (undo.length) undo.pop()!(); });

/** fetch replaced: no request of these tests leaves the machine; what would have been sent is recorded. */
function captured() {
  const sent: Array<{ url: string; headers: Record<string, string> }> = [];
  const spy = spyOn(globalThis, 'fetch').mockImplementation((async (url: any, init: any) => {
    sent.push({ url: String(url), headers: init.headers });
    return Response.json({ success: true, trace_id: 't-1' });
  }) as any);
  undo.push(() => spy.mockRestore());
  return sent;
}

describe('a redirect', () => {
  test('is not followed: the other server gets nothing', async () => {
    const other = fakeCore();
    const first = Bun.serve({ port: 0, hostname: '127.0.0.1', fetch: () => new Response(null, { status: 307, headers: { location: `${other.url}/api/traces` } }) });
    undo.push(other.stop, () => first.stop(true), withEnv({ ...clean, ORACLE_HTTP_URL: `http://127.0.0.1:${first.port}` }));
    await expect(coreTrace({ query: 'q' }, { id: 'blue', token: 'made-up-blue' })).rejects.toThrow('not reachable');
    expect(other.seen).toEqual([]);
  });
});

describe('a proxy in the environment', () => {
  test('a request to this machine does not go through it', async () => {
    let proxied = 0;
    const proxy = Bun.serve({ port: 0, hostname: '127.0.0.1', fetch: () => { proxied++; return Response.json({ success: true }); } });
    const fake = fakeCore();
    undo.push(fake.stop, () => proxy.stop(true));
    // Bun reads the proxy variables of its own process, so the call is made in a child that starts with them.
    const code = `const { coreTrace } = await import(${JSON.stringify(join(root, 'dig-core.ts'))}); await coreTrace({ query: 'q' }, { id: 'blue', token: 'made-up-blue' });`;
    const url = `http://127.0.0.1:${proxy.port}`;
    const child = Bun.spawn([process.execPath, '-e', code], { env: { ...process.env, ORACLE_HTTP_URL: fake.url, HTTP_PROXY: url, http_proxy: url, NO_PROXY: '', no_proxy: '' }, stderr: 'inherit' });
    expect(await child.exited).toBe(0);
    expect([proxied, fake.seen.map((s) => s.token)]).toEqual([0, ['made-up-blue']]);
  });
});

describe('an address that is not loopback', () => {
  const away = ['http://arra.example.test', 'https://192.0.2.7:47778', 'http://127.0.0.1.example.test', 'http://127.0.0.1@arra.example.test', 'http://localhost.example.test', 'http://0.0.0.0:47778', 'http://made-up.localhost', 'not an address'];

  test.each(away)('%s: the trace of a named space is refused before any request, nothing is stored', async (address) => {
    const sent = captured();
    undo.push(withEnv({ ...clean, ORACLE_HTTP_URL: address }));
    const db = freshDb();
    const result = await oracleDig(ctxFor(db, 'blue', body, apiRequest('POST', { 'x-oracle-tenant-token': 'made-up-blue' }))) as any;
    expect(result).toMatchObject({ ok: false, error: expect.stringContaining('not a loopback address') });
    expect(sent).toEqual([]);
    expect(count(db)).toBe(0);
  });

  test('the default space is traced there, without any space token', async () => {
    const sent = captured();
    undo.push(withEnv({ ...clean, ORACLE_HTTP_URL: 'http://arra.example.test', ORACLE_TENANT_ID: 'default', ORACLE_TENANT_TOKEN: 'made-up-own' }));
    await coreTrace({ query: 'q' }, { id: 'default', token: 'made-up-shown' });
    await coreTrace({ query: 'q' }, { id: 'default' });
    expect(sent.map((s) => [s.headers['x-oracle-tenant'], s.headers['x-oracle-tenant-token']])).toEqual([['default', undefined], ['default', undefined]]);
  });

  test.each(['http://127.0.0.1:1', 'http://127.9.8.7:1', 'http://[::1]:1', 'http://LocalHost:1'])('%s is this machine: the token goes along', async (address) => {
    const sent = captured();
    undo.push(withEnv({ ...clean, ORACLE_HTTP_URL: address }));
    await coreTrace({ query: 'q' }, { id: 'blue', token: 'made-up-blue' });
    expect(sent.map((s) => s.headers['x-oracle-tenant-token'])).toEqual(['made-up-blue']);
  });
});

describe('the process\'s own token', () => {
  const tokenIn = async (space: { id: string; token?: string }, tenantId: string | undefined) => {
    const sent = captured();
    undo.push(withEnv({ ...clean, ORACLE_TENANT_ID: tenantId, ORACLE_TENANT_TOKEN: 'made-up-own' }));
    await coreTrace({ query: 'q' }, space);
    return sent.at(-1)!.headers['x-oracle-tenant-token'];
  };

  test('goes only with the space ORACLE_TENANT_ID names', async () => {
    expect(await tokenIn({ id: 'blue' }, 'Blue')).toBe('made-up-own');
    expect(await tokenIn({ id: 'green' }, 'blue')).toBeUndefined();
    expect(await tokenIn({ id: 'blue' }, undefined)).toBeUndefined();
    expect(await tokenIn({ id: 'default' }, undefined)).toBeUndefined();
  });

  test('ORACLE_TENANT names it too, after ORACLE_TENANT_ID, as core reads them', async () => {
    const sent = captured();
    for (const [tenantId, tenant] of [[undefined, 'Blue'], ['  ', 'blue'], ['green', 'blue']]) {
      undo.push(withEnv({ ...clean, ORACLE_TENANT_ID: tenantId, ORACLE_TENANT: tenant, ORACLE_TENANT_TOKEN: 'made-up-own' }));
      await coreTrace({ query: 'q' }, { id: 'blue' });
    }
    expect(sent.map((s) => s.headers['x-oracle-tenant-token'])).toEqual(['made-up-own', 'made-up-own', undefined]);
  });

  test('a space only named by argument: still no token, and the refusal says why', async () => {
    const fake = fakeCore(true);
    undo.push(fake.stop, withEnv({ ...clean, ORACLE_HTTP_URL: fake.url, ORACLE_TENANT_TOKEN: 'made-up-own' }));
    const result = await oracleDig(ctxFor(freshDb(), 'blue', { ...body, tenant: 'blue' })) as any;
    expect(result.ok).toBe(false);
    expect(result.error).toContain('ORACLE_TENANT_TOKEN was not sent');
    expect(result.error).not.toContain('made-up-own');
    expect(fake.seen.map((s) => s.token)).toEqual([null]);
  });

  test('never replaces the token the caller showed', async () => {
    expect(await tokenIn({ id: 'blue', token: 'made-up-shown' }, 'blue')).toBe('made-up-shown');
  });
});

describe('error texts', () => {
  test.each([
    ['http://someone:made-up-secret@127.0.0.1:1', 'default'],
    ['http://someone:made-up-secret@arra.example.test', 'blue'],
    ['someone:made-up-secret@127.0.0.1:1', 'default'],
    ['http://someone:made-up-secret@[', 'default'],
  ])('%s: no user name or password', async (address, space) => {
    const spy = spyOn(globalThis, 'fetch').mockImplementation((async (url: any) => { throw new Error(`cannot open ${url}`); }) as any);
    undo.push(() => spy.mockRestore(), withEnv({ ...clean, ORACLE_HTTP_URL: address }));
    const message = await coreTrace({ query: 'q' }, { id: space }).then(() => '', (error: Error) => error.message);
    expect(message).toStartWith('oracle_trace failed:');
    expect(message).not.toContain('made-up-secret');
    expect(message).not.toContain('someone');
  });

  test('the list call fails after the trace was stored: the answer says so and gives its id', async () => {
    const server = Bun.serve({ port: 0, hostname: '127.0.0.1', fetch: (request) => request.method === 'POST'
      ? Response.json({ success: true, trace_id: 'trace-made-up' }, { status: 201 })
      : Response.json({ success: false, error: 'the list broke' }, { status: 500 }) });
    undo.push(() => server.stop(true), withEnv({ ...clean, ORACLE_HTTP_URL: `http://127.0.0.1:${server.port}` }));
    const db = freshDb();
    const result = await oracleDig(ctxFor(db, 'default', body)) as any;
    expect(result.ok).toBe(false);
    expect(result.error).toContain('the trace was stored (trace_id trace-made-up)');
    expect(result.error).toContain('the list broke');
    expect(count(db)).toBe(0);
  });
});
