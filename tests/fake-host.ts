// A fake ctx.host for the space tests (no arra needed): the plugin's own migration on a temp database, a tenant that
// answers for one made-up space, and a stand-in for arra's trace routes on an ephemeral port that records what it was sent.
import { Database } from 'bun:sqlite';
import { join } from 'node:path';
import { hostDbOf, migrationStatements } from './helpers.ts';
import { tempDir } from './rig.ts';

export function freshDb() {
  const raw = new Database(join(tempDir(), 'oracle.db'));
  raw.run('PRAGMA foreign_keys = ON');
  for (const statement of migrationStatements()) raw.run(statement);
  return hostDbOf(raw);
}

export function fakeTenant(space: string) {
  return { id: () => space, where: (alias = 'd') => ({ clause: `AND ${alias}.tenant_id = ?`, params: [space] }), dataPath: (path: string) => path };
}

export function ctxFor(db: ReturnType<typeof freshDb>, space: string, body: unknown, request?: Request, source: 'api' | 'mcp' | 'plugin' = request ? 'api' : 'mcp') {
  return { source, plugin: 'oracle-dig', body, args: [body] as unknown[], request, host: { db, tenant: fakeTenant(space) } as any };
}

export const apiRequest = (method: string, headers: Record<string, string> = {}) => new Request('http://local/api/plugins/oracle-dig', { method, headers });

export type Seen = { method: string; path: string; space: string | null; token: string | null };

/** `refuse`: answer as arra does when a space's token is missing. */
export function fakeCore(refuse = false) {
  const seen: Seen[] = [];
  const server = Bun.serve({ port: 0, hostname: '127.0.0.1', fetch(request) {
    seen.push({ method: request.method, path: new URL(request.url).pathname, space: request.headers.get('x-oracle-tenant'), token: request.headers.get('x-oracle-tenant-token') });
    if (refuse) return Response.json({ success: false, error: 'tenant token required' }, { status: 400 });
    return request.method === 'POST' ? Response.json({ success: true, trace_id: 't-1' }, { status: 201 }) : Response.json({ traces: [], total: 0, hasMore: false });
  } });
  return { seen, url: `http://127.0.0.1:${server.port}`, stop: () => server.stop(true) };
}

/** Set env vars for one test; returns the undo. `undefined` removes the variable. */
export function withEnv(vars: Record<string, string | undefined>): () => void {
  const before = Object.fromEntries(Object.keys(vars).map((key) => [key, process.env[key]]));
  const apply = (values: Record<string, string | undefined>) => {
    for (const [key, value] of Object.entries(values)) if (value === undefined) delete process.env[key]; else process.env[key] = value;
  };
  apply(vars);
  return () => apply(before);
}
