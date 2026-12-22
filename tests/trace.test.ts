// The trace bridge (ported from core's trace-bridge.test.ts: the handlers are injected, no server) and dig-core.ts, the one
// seam through which the plugin reaches arra's oracle_trace (here against a stand-in server on an ephemeral port).
import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { coreBase, coreTrace, coreTraceList } from '../dig-core.ts';
import { bridgeTraceToGithubEvidence, mapTraceGithubEvidence } from '../dig-trace.ts';

describe('oracle dig trace bridge', () => {
  test('calls the trace handlers and maps dig points to github evidence', async () => {
    const calls: string[] = [];
    const result = await bridgeTraceToGithubEvidence({
      findingId: 'finding-1', tenantId: 'tenant-a', asOfCommit: 'abc123', createdAt: 1234,
      trace: {
        query: 'phase 3 bridge', project: 'github.com/Soul-Brews-Studio/arra-oracle-v3',
        foundFiles: [{ path: 'src/plugins/oracle-dig/trace-bridge.ts:42', type: 'other' }],
        foundCommits: [{ hash: 'deadbeef', shortHash: 'deadbee', date: '2026-07-12', message: 'bridge' }],
        foundIssues: [{ number: 2771, title: 'schema', state: 'closed', url: 'https://github.com/Soul-Brews-Studio/arra-oracle-v3/issues/2771' }],
      },
    }, {
      handleTrace: async (input) => { calls.push(`trace:${input.query}`); return { success: true, trace_id: 'trace-1' }; },
      handleTraceList: async (input) => { calls.push(`list:${input.query}:${input.limit}`); return { traces: [{ trace_id: 'trace-1' }], total: 1, has_more: false }; },
    });

    expect(calls).toEqual(['trace:phase 3 bridge', 'list:phase 3 bridge:20']);
    expect(result.traceId).toBe('trace-1');
    expect(result.evidenceRows).toEqual([
      expect.objectContaining({ findingId: 'finding-1', tenantId: 'tenant-a', kind: 'github', githubOwner: 'Soul-Brews-Studio', githubRepo: 'arra-oracle-v3',
        githubPath: 'src/plugins/oracle-dig/trace-bridge.ts', githubLine: 42, githubRef: 'abc123', commit: 'abc123', createdAt: 1234 }),
      expect.objectContaining({ githubOwner: 'Soul-Brews-Studio', githubRepo: 'arra-oracle-v3', githubRef: 'deadbeef', commit: 'deadbeef', kind: 'github' }),
      expect.objectContaining({ githubOwner: 'Soul-Brews-Studio', githubRepo: 'arra-oracle-v3', githubPath: 'issues/2771', githubRef: '#2771', kind: 'github' }),
    ]);
  });

  test('a failed trace stops the bridge with core\'s message', async () => {
    await expect(bridgeTraceToGithubEvidence({ findingId: 'f', trace: { query: 'q' } }, {
      handleTrace: async () => ({ success: false, error: 'nope' }), handleTraceList: async () => ({}),
    })).rejects.toThrow('oracle_trace failed: {"success":false,"error":"nope"}');
  });

  test('does not treat local multi-segment paths as owner/repo paths', () => {
    const [row] = mapTraceGithubEvidence({ findingId: 'finding-local', trace: { query: 'local', foundFiles: [{ path: 'src/routes/health/index.ts#L7', type: 'other' }] }, createdAt: 77 });
    expect(row).toEqual(expect.objectContaining({ githubPath: 'src/routes/health/index.ts', githubLine: 7, githubOwner: undefined, githubRepo: undefined, kind: 'github', createdAt: 77 }));
  });
});

describe('dig-core: arra\'s trace routes over HTTP', () => {
  const space = { id: 'default' };
  const seen: Array<{ method: string; url: string; auth: string | null; body: string }> = [];
  let reply: (url: URL) => Response = () => new Response('{}');
  let server: ReturnType<typeof Bun.serve>;
  let env: Record<string, string>;
  beforeAll(() => {
    server = Bun.serve({ port: 0, hostname: '127.0.0.1', async fetch(request) {
      const url = new URL(request.url);
      seen.push({ method: request.method, url: url.pathname + url.search, auth: request.headers.get('authorization'), body: await request.text() });
      return reply(url);
    } });
    env = { ORACLE_HTTP_URL: `http://127.0.0.1:${server.port}/` };
  });
  afterAll(() => server.stop(true));

  test('base url: ORACLE_HTTP_URL, then ORACLE_API, then NEO_ARRA_API, else the local port; no trailing slash', () => {
    expect(coreBase({ ORACLE_HTTP_URL: 'http://a:1/', ORACLE_API: 'http://b' })).toBe('http://a:1');
    expect(coreBase({ ORACLE_HTTP_URL: ' ', ORACLE_API: 'http://b', NEO_ARRA_API: 'http://c' })).toBe('http://b');
    expect(coreBase({ NEO_ARRA_API: 'http://c' })).toBe('http://c');
    expect(coreBase({})).toBe('http://127.0.0.1:47778');
    expect(coreBase({ ORACLE_PORT: '5000' })).toBe('http://127.0.0.1:5000');
  });

  test('coreTrace POSTs the trace as JSON to /api/traces with the bearer token, and answers the body', async () => {
    seen.length = 0;
    reply = () => Response.json({ success: true, trace_id: 't-1', depth: 0 }, { status: 201 });
    const out = await coreTrace({ query: 'q', project: 'p' }, space, { ...env, ARRA_API_KEY: 'secret-key' });
    expect(out).toEqual({ success: true, trace_id: 't-1', depth: 0 });
    expect(seen).toEqual([{ method: 'POST', url: '/api/traces', auth: 'Bearer secret-key', body: '{"query":"q","project":"p"}' }]);
    seen.length = 0;
    await coreTrace({ query: 'q' }, space, { ...env, ARRA_API_TOKEN: 'tok', ARRA_API_KEY: 'other' });
    expect(seen[0].auth).toBe('Bearer tok');
    seen.length = 0;
    await coreTrace({ query: 'q' }, space, env);
    expect(seen[0].auth).toBeNull();
  });

  test('coreTrace: an error status or success:false throws core\'s wording; an empty query never leaves the process', async () => {
    seen.length = 0;
    reply = () => Response.json({ success: false, error: 'Parent trace not found: x' }, { status: 404 });
    await expect(coreTrace({ query: 'q' }, space, env)).rejects.toThrow('oracle_trace failed: {"success":false,"error":"Parent trace not found: x"}');
    reply = () => new Response('<html>bad gateway</html>', { status: 502 });
    await expect(coreTrace({ query: 'q' }, space, env)).rejects.toThrow('oracle_trace failed: {"error":"<html>bad gateway</html>"}');
    seen.length = 0;
    await expect(coreTrace({ query: '  ' }, space, env)).rejects.toThrow("arra_trace requires field 'query'");
    await expect(coreTrace(null as any, space, env)).rejects.toThrow('List recent traces');
    expect(seen).toEqual([]);
  });

  test('coreTraceList GETs /api/traces with the filters and reshapes rows into the MCP tool\'s snake_case', async () => {
    seen.length = 0;
    reply = () => Response.json({ traces: [{ traceId: 't-1', query: 'q', scope: 'project', depth: 0, fileCount: 1, commitCount: 2, issueCount: 3, status: 'raw', hasAwakening: false, createdAt: 1783814400000 }], total: 1, hasMore: false });
    const out = await coreTraceList({ limit: 20, project: 'p', query: 'q', status: undefined }, space, env);
    expect(seen[0].url).toBe('/api/traces?query=q&project=p&limit=20');
    expect(JSON.stringify(out)).toBe('{"traces":[{"trace_id":"t-1","query":"q","scope":"project","depth":0,"file_count":1,"commit_count":2,"issue_count":3,"status":"raw","has_awakening":false,"created_at":"2026-07-12T00:00:00.000Z"}],"total":1,"has_more":false}');
    await coreTraceList({}, space, env);
    expect(seen[1].url).toBe('/api/traces');
    reply = () => Response.json({ error: 'Invalid status' }, { status: 400 });
    await expect(coreTraceList({ status: 'bogus' }, space, env)).rejects.toThrow('oracle_trace_list failed: {"error":"Invalid status"}');
  });

  test('arra not reachable: the error names the address', async () => {
    await expect(coreTrace({ query: 'q' }, space, { ORACLE_HTTP_URL: 'http://127.0.0.1:1' })).rejects.toThrow('arra is not reachable at http://127.0.0.1:1');
  });
});
