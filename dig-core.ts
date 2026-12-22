// dig-core.ts: how this plugin reaches arra's oracle_trace: over arra's own REST routes (POST /api/traces, GET
// /api/traces), because a plugin never imports arra's source. SDK 0.2.0's `ctx.host` has no trace call (0.3.0's
// host.traces keeps session traces only: no commits, issues or parent), so the hop stays; this file is the ONE place that
// knows. Every request names the caller's space: a space arra will not open for this call fails, never another space. The route is stricter than core's in-process tool in
// one case: a parentTraceId that does not exist answers 404 here, so oracle_dig answers 400 where core stored it
// (tests/trace.test.ts pins it). Since arra guards plugin routes with the API token, the bearer token below is also
// what lets the plugin's own handler pass the guard of the route it calls.
//
// Same answers as core's handleTrace / handleTraceList (src/tools/trace.ts), which the plugin used to import: the
// payloads are shaped like the MCP tool's (snake_case, ISO created_at), so oracle_dig answers the same bytes.
export interface CreateTraceInput { query: string; project?: string; [key: string]: unknown }
export interface ListTracesInput { query?: string; project?: string; status?: string; limit?: number; offset?: number }
export type TraceJson = Record<string, unknown>;
/** The space of the call (dig-space.ts) and the token the caller showed for it, when there was a request. */
export interface TraceSpace { id: string; token?: string }

/** The arra server: ORACLE_HTTP_URL, ORACLE_API or NEO_ARRA_API (the order the MCP proxy reads them), else the local port. */
export function coreBase(env: Record<string, string | undefined> = process.env): string {
  for (const raw of [env.ORACLE_HTTP_URL, env.ORACLE_API, env.NEO_ARRA_API]) {
    const value = raw?.trim();
    if (value) return value.replace(/\/+$/, '');
  }
  return `http://127.0.0.1:${env.ORACLE_PORT?.trim() || env.PORT?.trim() || 47778}`;
}

/** Is the address this machine itself? The rule of arra's src/arra/loopback-base.ts: 127.0.0.0/8, ::1, localhost. */
function isLoopbackBase(base: string): boolean {
  let host: string;
  try { host = new URL(base).hostname.toLowerCase(); } catch { return false; }
  if (host.startsWith('[') && host.endsWith(']')) host = host.slice(1, -1);
  if (host === 'localhost' || host === '::1') return true;
  return /^127\.\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(host);
}

/** The address as an error text may show it: no user name, password or query; a text that is no http address is not repeated. */
function shownAddress(base: string): { text: string; plain: boolean } {
  try {
    const url = new URL(base);
    if (url.protocol === 'http:' || url.protocol === 'https:') {
      return { text: `${url.protocol}//${url.host}${url.pathname}`.replace(/\/+$/, ''), plain: !url.username && !url.password && !url.search };
    }
  } catch { /* not an address */ }
  return { text: 'the configured address', plain: false };
}

/** The space the process's ORACLE_TENANT_TOKEN belongs to. */
function processSpace(env: Record<string, string | undefined>): string | undefined {
  return (env.ORACLE_TENANT_ID?.trim() || env.ORACLE_TENANT?.trim())?.toLowerCase();
}

/** Added to arra's token refusal when the process holds a token that was not sent: a space named by argument does not say whose it is. */
function unsentHint(json: TraceJson, space: TraceSpace, env: Record<string, string | undefined>): string {
  if (space.token || !env.ORACLE_TENANT_TOKEN?.trim() || processSpace(env) === space.id.toLowerCase()) return '';
  if (!/tenant token/i.test(String(json.error ?? ''))) return '';
  return ' (ORACLE_TENANT_TOKEN was not sent: it goes only with the space ORACLE_TENANT_ID or ORACLE_TENANT names; naming the space by argument is not enough)';
}

function headers(json: boolean, space: TraceSpace, local: boolean, env: Record<string, string | undefined>): Record<string, string> {
  const out: Record<string, string> = { 'x-oracle-tenant': space.id };
  // A tool call has no request: then the token this process was handed for itself, and only in the space it was handed for
  // (ORACLE_TENANT_ID, else ORACLE_TENANT, as core reads them). The server's ORACLE_TENANT_TOKENS list is not read: it would open any space, whoever asked.
  const own = space.token ?? (processSpace(env) === space.id.toLowerCase() ? env.ORACLE_TENANT_TOKEN?.trim() : undefined);
  // A space's token never leaves this machine.
  if (own && local) out['x-oracle-tenant-token'] = own;
  if (json) out['content-type'] = 'application/json';
  const token = env.ARRA_API_TOKEN?.trim() || env.ARRA_API_KEY?.trim();
  if (token) out.authorization = `Bearer ${token}`;
  return out;
}

async function call(method: string, path: string, body: unknown, space: TraceSpace, env: Record<string, string | undefined>, signal?: AbortSignal): Promise<{ status: number; json: TraceJson }> {
  const base = coreBase(env);
  const local = isLoopbackBase(base);
  // The host cannot say which address is this server's own, so only a loopback address is known to be it.
  if (!local && space.id.toLowerCase() !== 'default') {
    throw new Error(`oracle_trace failed: the trace of a named space is sent to this machine only, and ${shownAddress(base).text} is not a loopback address. `
      + 'Set ORACLE_HTTP_URL to the loopback address of arra, such as http://127.0.0.1:47778.');
  }
  let response: Response;
  try {
    // redirect: the space, its token and the trace go to the configured address and nowhere it points on to.
    // proxy: without it Bun hands a loopback request to HTTP_PROXY, token and all.
    const direct = local ? { proxy: false } : {};
    response = await fetch(`${base}${path}`, { ...(direct as object), method, redirect: 'error', headers: headers(body !== undefined, space, local, env), body: body === undefined ? undefined : JSON.stringify(body), signal });
  } catch (error) {
    const shown = shownAddress(base);
    // The message of the runtime may repeat the address, so it is added only when the address holds nothing to hide.
    const detail = shown.plain ? ` (${error instanceof Error ? error.message : String(error)})` : '';
    throw new Error(`oracle_trace failed: arra is not reachable at ${shown.text}${detail}`);
  }
  const text = await response.text();
  let json: TraceJson;
  try { const parsed = JSON.parse(text); json = parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : { value: parsed }; } catch { json = { error: text }; }
  return { status: response.status, json };
}

/** oracle_trace: store the trace, answer { success, trace_id, depth, summary, message } like the MCP tool. */
export async function coreTrace(input: CreateTraceInput, space: TraceSpace, env: Record<string, string | undefined> = process.env, signal?: AbortSignal): Promise<TraceJson> {
  const query = (input as { query?: unknown } | null)?.query;
  if (input == null || typeof input !== 'object' || typeof query !== 'string' || query.trim().length === 0) {
    // Core's handleTrace refuses before it stores anything; say the same, without a request.
    const payload = input == null || typeof input !== 'object'
      ? { success: false, error: "arra_trace requires field 'query' (non-empty string).", usage: "arra_trace({ query: 'what was traced', scope?: 'project'|'cross-project'|'human', queryType?: 'general'|'project'|'pattern'|'evolution' })", tip: 'List recent traces with arra_trace_list().' }
      : { success: false, error: "arra_trace requires field 'query' (non-empty string).", received: query === undefined ? 'undefined' : typeof query, usage: "arra_trace({ query: 'what was traced', ... })" };
    throw new Error(`oracle_trace failed: ${JSON.stringify(payload)}`);
  }
  const { status, json } = await call('POST', '/api/traces', input, space, env, signal);
  if (status >= 400 || json.success === false) throw new Error(`oracle_trace failed: ${JSON.stringify(json)}${unsentHint(json, space, env)}`);
  return json;
}

/** oracle_trace_list: { traces: [{ trace_id, query, ... created_at (ISO) }], total, has_more } like the MCP tool. */
export async function coreTraceList(input: ListTracesInput, space: TraceSpace, env: Record<string, string | undefined> = process.env, signal?: AbortSignal): Promise<TraceJson> {
  const params = new URLSearchParams();
  for (const key of ['query', 'project', 'status', 'limit', 'offset'] as const) {
    const value = input[key];
    if (value !== undefined && value !== null && value !== '') params.set(key, String(value));
  }
  const { status, json } = await call('GET', `/api/traces${params.size ? `?${params}` : ''}`, undefined, space, env, signal);
  if (status >= 400) throw new Error(`oracle_trace_list failed: ${JSON.stringify(json)}`);
  const traces = Array.isArray(json.traces) ? json.traces as TraceJson[] : [];
  return {
    traces: traces.map((t) => ({
      trace_id: t.traceId, query: t.query, scope: t.scope, depth: t.depth, file_count: t.fileCount, commit_count: t.commitCount,
      issue_count: t.issueCount, status: t.status, has_awakening: t.hasAwakening,
      created_at: new Date(t.createdAt as number).toISOString(),
    })),
    total: json.total,
    has_more: json.hasMore,
  };
}
