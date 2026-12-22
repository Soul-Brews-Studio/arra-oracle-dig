// Findings and their evidence are read and written in the caller's space only.
import { describe, expect, test } from 'bun:test';
import { oracleDig, oracleDigApiRoute } from '../index.ts';
import { getFinding, insertEvidence, insertFinding } from '../dig-store.ts';
import { apiRequest, ctxFor, fakeTenant, freshDb } from './fake-host.ts';

function seeded() {
  const db = freshDb();
  for (const space of ['default', 'blue', 'green']) {
    insertFinding(db, { id: `f-${space}`, tenantId: space, subject: `made-up ${space}`, dugBy: 'd', asOfTs: 1, confidence: 0.5 });
    insertEvidence(db, { findingId: `f-${space}`, tenantId: space, kind: 'web', webUrl: `https://example.test/${space}` });
  }
  return db;
}
const list = async (db: ReturnType<typeof freshDb>, space: string, query = {}) =>
  (await oracleDigApiRoute(ctxFor(db, space, query, apiRequest('GET')))) as any;
const scope = (space: string) => fakeTenant(space).where;
const evidence = [{ kind: 'web', web: { url: 'https://example.test' } }];
const count = (db: ReturnType<typeof freshDb>) => db.get<{ n: number }>('SELECT count(*) AS n FROM oracle_findings')!.n;

describe('reads stay in the caller\'s space', () => {
  test('GET lists and counts the findings of that space only, whatever the filter', async () => {
    const db = seeded();
    for (const space of ['default', 'blue', 'green']) {
      const answer = await list(db, space);
      expect([answer.body.total, answer.body.findings.map((f: any) => f.id)]).toEqual([1, [`f-${space}`]]);
    }
    expect((await list(db, 'default', { subject: 'blue' })).body).toMatchObject({ total: 0, findings: [] });
  });

  test('by id: a finding of another space is not there, and evidence of another space is not shown', () => {
    const db = seeded();
    insertEvidence(db, { findingId: 'f-blue', tenantId: 'green', kind: 'web', webUrl: 'https://example.test/stray' });
    expect(getFinding(db, 'f-green', scope('blue'))).toBeNull();
    expect(getFinding(db, 'f-blue', scope('blue'))?.evidence.map((e) => e.webUrl)).toEqual(['https://example.test/blue']);
  });

  test('what core allows for Everything is what is listed: the clause is the host\'s', async () => {
    const db = seeded();
    const ctx = ctxFor(db, 'default', {}, apiRequest('GET'));
    ctx.host.tenant.where = (alias: string) => ({ clause: `AND lower(${alias}.tenant_id) NOT IN (?)`, params: ['green'] });
    expect(((await oracleDigApiRoute(ctx)) as any).body.findings.map((f: any) => f.id).sort()).toEqual(['f-blue', 'f-default']);
  });

  test('a host that cannot say the space lists nothing', async () => {
    const ctx = ctxFor(seeded(), 'blue', {}, apiRequest('GET'));
    delete ctx.host.tenant;
    expect(await oracleDigApiRoute(ctx)).toMatchObject({ ok: false, error: expect.stringContaining('ctx.host.tenant') });
  });
});

describe('a write cannot name another space', () => {
  test.each(['tenantId', 'tenant_id'])('%s of another space is refused and nothing is stored', async (key) => {
    const db = freshDb();
    const result = await oracleDig(ctxFor(db, 'default', { subject: 's', dug_by: 'd', evidence, [key]: 'blue' }, apiRequest('POST')));
    expect(result).toMatchObject({ ok: false, status: 403 });
    expect(count(db)).toBe(0);
  });

  test('naming one\'s own space, in any case, is fine and stored as the host spells it', async () => {
    const result = await oracleDig(ctxFor(freshDb(), 'blue', { subject: 's', dug_by: 'd', evidence, tenantId: 'Blue' }, apiRequest('POST'))) as any;
    expect(result.body.finding).toMatchObject({ tenantId: 'blue', evidence: [{ tenantId: 'blue' }] });
  });
});
