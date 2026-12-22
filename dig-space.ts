// dig-space.ts: whose call this is. The space comes from the host (ctx.host.tenant), never from the arguments; a host that
// cannot say it gets a refusal, not the default space. Session transcripts belong to no space, so only the owner sees them.
import { createHash, timingSafeEqual } from 'node:crypto';
import type { PluginContext } from './dig-input.ts';

export class DigRefusal extends Error {
  readonly status = 403;
}

/** A condition on a table's tenant_id, `AND ...` and its parameters. */
export type SpaceScope = (table: string) => { clause: string; params: string[] };
/** `token`: the space token this caller showed, when the call was an HTTP request. */
export interface CallerSpace { id: string; token?: string; scope: SpaceScope }

export function callerSpace(ctx: PluginContext): CallerSpace {
  const tenant = ctx.host?.tenant;
  if (!tenant) throw new DigRefusal('oracle-dig needs ctx.host.tenant to know the caller\'s space: run it on arra with plugin SDK 0.2.0 or later');
  const id: unknown = tenant.id();
  // No id, or '*' (every space), is not a space to write in: never `default` in its place.
  if (typeof id !== 'string' || !id.trim() || id.trim() === '*') throw new DigRefusal('oracle-dig: the host did not give the space id of this call');
  return {
    id,
    token: ctx.request?.headers.get('x-oracle-tenant-token')?.trim() || undefined,
    // The host's clause knows what this caller may read (Everything without private spaces, older spellings of one id).
    // A host that answers no clause means "no space is active": read the caller's own space only, never every row.
    scope: (table) => {
      const where = tenant.where(table);
      return where.clause ? where : { clause: `AND ${table}.tenant_id = ?`, params: [id] };
    },
  };
}

const digest = (value: string) => createHash('sha256').update(value).digest();
const same = (a: string, b: string) => timingSafeEqual(digest(a), digest(b));

/**
 * True only for an HTTP request that shows the server's master token as Bearer (ORACLE_MCP_HTTP_TOKEN, else
 * ARRA_API_TOKEN; or ARRA_API_KEY), as arra decides it. ctx says nothing about who calls a tool, so a tool call, a
 * call from another plugin and a server with no token are all "not known to be the owner".
 */
function isOwner(ctx: PluginContext, env: Record<string, string | undefined>): boolean {
  const given = ctx.request?.headers.get('authorization')?.match(/^Bearer\s+(.+)$/i)?.[1]?.trim();
  if (!given) return false;
  const masters = [env.ORACLE_MCP_HTTP_TOKEN?.trim() || env.ARRA_API_TOKEN?.trim(), env.ARRA_API_KEY?.trim()];
  return masters.some((master) => !!master && same(given, master));
}

export function requireOwner(ctx: PluginContext, env: Record<string, string | undefined> = process.env): void {
  if (isOwner(ctx, env)) return;
  throw new DigRefusal('oracle_sessions reads every Claude transcript on the server\'s machine, so only the owner may use it, and this call does not show it is the owner. '
    + 'The owner sends POST /api/plugins/oracle-dig with "sessions" and the server\'s master token as Bearer; a tool call cannot be checked.');
}
