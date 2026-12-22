// The shape rules the loader and the catalog do not enforce but every plugin of this family keeps, and the contract of
// this move: tool names, schemas and the route are the ones core shipped (tests/golden/core-manifest.json, compared in golden.test.ts).
import { describe, expect, test } from 'bun:test';
import { manifest } from './helpers.ts';

describe('plugin.json shape', () => {
  test('identity: the catalog name (so plugin_state and the toggle route still apply), a semver version, tier standard', () => {
    expect(manifest.name).toBe('oracle-dig');
    expect(manifest.version).toMatch(/^\d+\.\d+\.\d+/);
    expect(manifest.description.length).toBeGreaterThan(20);
    expect(manifest.description.length).toBeLessThanOrEqual(500);
    expect(manifest.tier).toBe('standard'); // the catalog's value (src/catalog/builtin.ts:80); core's manifest said extra
  });

  test('the host block asks for exactly what the plugin uses: db (writes: its own two tables) and tenant; SDK 0.2.0', () => {
    expect(manifest.sdk).toBe('^0.2.0');
    expect(manifest.host).toEqual({ needs: ['db', 'tenant'], write: ['db'] });
  });

  test('one route, kept at the path core has: GET and POST /api/plugins/oracle-dig', () => {
    expect(manifest.apiRoutes).toEqual([{ path: '/api/plugins/oracle-dig', methods: ['GET', 'POST'], handler: 'oracleDigApiRoute', timeoutMs: 30000 }]);
  });

  test('two MCP tools with the names, handlers and groups core has; neither is readOnly', () => {
    expect(manifest.mcpTools.map((t: any) => [t.name, t.handler, t.group, t.readOnly])).toEqual([
      ['oracle_dig', 'oracleDig', 'dig', false],
      ['oracle_sessions', 'oracleSessionsTool', 'dig', false],
    ]);
    for (const t of manifest.mcpTools) {
      expect(t.inputSchema.type).toBe('object');
      expect(t.description.length).toBeGreaterThan(20);
    }
    expect(manifest.mcpTools[0].inputSchema.required).toEqual(['subject', 'dug_by']);
  });

  test('the texts about sessions say what happens: the owner over REST, a tool call refused', () => {
    const [dig, sessions] = manifest.mcpTools;
    for (const said of [dig.description, dig.inputSchema.properties.sessions.description, sessions.description]) {
      expect(said).toMatch(/owner/i);
      expect(said).toContain('POST /api/plugins/oracle-dig');
      expect(said).toMatch(/tool call.*refused|refused as a tool call/);
    }
  });

  test('the menu is the catalog\'s: memory > Dig, order 80, also /dig; the page itself is still core\'s React page, so there is no `pages`', () => {
    expect(manifest.menu).toEqual([{ section: 'memory', label: 'Dig', path: '/oracle-dig', also: ['/dig'], order: 80 }]);
    expect(manifest.pages).toBeUndefined();
  });

  test('the db block adopts exactly the two core tables, and nothing else', () => {
    expect(manifest.db).toEqual({
      migrations: './migrations',
      tables: ['oracle_findings', 'oracle_finding_evidence'],
      adopts: ['oracle_findings', 'oracle_finding_evidence'],
    });
  });
});
