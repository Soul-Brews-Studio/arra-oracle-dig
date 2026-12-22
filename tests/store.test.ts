// The data layer, on an empty sqlite file built from the plugin's own migration (no arra needed). Ported from core's
// tests/plugins/oracle-dig-store.test.ts and tests/unit/db/oracle-dig-schema.test.ts.
import { afterEach, describe, expect, test } from 'bun:test';
import { Database } from 'bun:sqlite';
import { join } from 'node:path';
import { hostDbOf, migrationStatements } from './helpers.ts';
import { tempDir } from './rig.ts';
import { fakeTenant } from './fake-host.ts';
import { getFinding, insertEvidence, insertFinding, listFindings } from '../dig-store.ts';

const own = fakeTenant('default').where;
const open: Database[] = [];
afterEach(() => { while (open.length) open.pop()!.close(); });
function freshDb() {
  const raw = new Database(join(tempDir(), 'oracle.db'));
  raw.run('PRAGMA foreign_keys = ON');
  for (const statement of migrationStatements()) raw.run(statement);
  open.push(raw);
  return hostDbOf(raw);
}

describe('insertFinding and insertEvidence', () => {
  test('persist typed provenance rows, with core\'s defaults and key order', () => {
    const db = freshDb();
    const finding = insertFinding(db, {
      subject: 'oracle_dig', relation: 'stores', object: 'provenance', dugBy: '[m5:digger]', asOfTs: Date.parse('2026-07-12T00:00:00.000Z'),
      asOfCommit: 'abc123', confidence: 0.92, topic: 'schema', frictionScore: 0.15, commissionedBy: '[m5:arra-oracle-v3]',
    });
    const github = insertEvidence(db, {
      findingId: finding.id, kind: 'github', githubOwner: 'Soul-Brews-Studio', githubRepo: 'digger-oracle',
      githubPath: 'ψ/ralph/126-oracle-dig-mcp-tool-schema.md', githubRef: 'alpha', githubLine: 12, commit: 'abc123',
    });
    insertEvidence(db, { findingId: finding.id, kind: 'session', sessionId: 's-126', sessionOracle: '[m5:digger]' });

    expect(finding).toMatchObject({ tenantId: 'default', iterations: 1, subject: 'oracle_dig', relation: 'stores', frictionScore: 0.15 });
    expect(Object.keys(finding)).toEqual(['id', 'tenantId', 'subject', 'relation', 'object', 'dugBy', 'asOfTs', 'asOfCommit', 'confidence', 'topic',
      'frictionScore', 'commissionedBy', 'iterations', 'createdAt', 'updatedAt']);
    expect(github).toMatchObject({ id: 1, tenantId: 'default', kind: 'github', githubRepo: 'digger-oracle', githubLine: 12, commit: 'abc123', webUrl: null });
    const loaded = getFinding(db, finding.id, own);
    expect(loaded?.evidence.map((row) => row.kind)).toEqual(['github', 'session']);
    expect(loaded?.evidence.map((row) => row.id)).toEqual([1, 2]);
  });

  test('refuse what core refuses: blank subject, blank dugBy, a non-finite time or confidence, evidence of no finding', () => {
    const db = freshDb();
    const ok = { subject: 's', dugBy: 'd', asOfTs: 1, confidence: 0.5 };
    expect(() => insertFinding(db, { ...ok, subject: '  ' })).toThrow('subject is required');
    expect(() => insertFinding(db, { ...ok, dugBy: '' })).toThrow('dugBy is required');
    expect(() => insertFinding(db, { ...ok, asOfTs: NaN })).toThrow('asOfTs is required');
    expect(() => insertFinding(db, { ...ok, confidence: Infinity })).toThrow('confidence is required');
    expect(() => insertEvidence(db, { findingId: ' ', kind: 'web' })).toThrow('findingId is required');
    expect(() => insertEvidence(db, { findingId: 'missing', kind: 'web', webUrl: 'https://example.test' })).toThrow(/FOREIGN KEY|constraint/i);
    expect(getFinding(db, 'missing', own)).toBeNull();
  });

  test('the cascade: deleting a finding removes its evidence, and the eight indexes exist', () => {
    const db = freshDb();
    const finding = insertFinding(db, { subject: 's', dugBy: 'd', asOfTs: 1, confidence: 1 });
    insertEvidence(db, { findingId: finding.id, kind: 'web', webUrl: 'https://example.test' });
    db.run('DELETE FROM oracle_findings WHERE id = ?', [finding.id]);
    expect(db.raw.prepare('SELECT count(*) AS n FROM oracle_finding_evidence').get()).toEqual({ n: 0 });
    const indexes = (db.raw.prepare("SELECT name FROM sqlite_master WHERE type = 'index' AND name LIKE 'idx_%'").all() as Array<{ name: string }>).map((r) => r.name).sort();
    expect(indexes).toEqual(['idx_evidence_finding', 'idx_evidence_github', 'idx_evidence_kind', 'idx_evidence_session', 'idx_findings_dug_by', 'idx_findings_subject', 'idx_findings_tenant', 'idx_findings_topic']);
  });
});

describe('listFindings', () => {
  test('filters by subject, topic, dug_by and confidence, pages, and says hasMore', () => {
    const db = freshDb();
    const base = { asOfTs: 1783814400000, dugBy: '[m5:digger]' };
    insertFinding(db, { ...base, subject: 'oracle_dig schema', relation: 'has', object: 'evidence', confidence: 0.9, topic: 'schema' });
    insertFinding(db, { ...base, subject: 'oracle_trace primitive', relation: 'feeds', object: 'oracle_dig', confidence: 0.7, topic: 'trace' });
    insertFinding(db, { ...base, dugBy: '[m5:other]', subject: 'unrelated', relation: 'has', object: 'notes', confidence: 0.9, topic: 'schema' });

    expect(listFindings(db, own, { subject: 'oracle_', dug_by: '[m5:digger]' }).total).toBe(2);
    expect(listFindings(db, own, { topic: 'schema', confidence: 0.9 }).total).toBe(2);
    expect(listFindings(db, own, { dugBy: '[m5:digger]', confidence: 0.7 }).findings[0].subject).toBe('oracle_trace primitive');
    expect(listFindings(db, own, { limit: 1, offset: 0 }).hasMore).toBe(true);
    expect(listFindings(db, own, { limit: 2, offset: 2 })).toMatchObject({ total: 3, hasMore: false });
    expect(listFindings(db, own, {}).findings).toHaveLength(3);
  });

  test('limit is clamped to 1..100 and offset to 0..10000, a non-number falls back to 20 and 0', () => {
    const db = freshDb();
    for (let i = 0; i < 25; i++) insertFinding(db, { subject: `s${i}`, dugBy: 'd', asOfTs: 1, confidence: 0.5, updatedAt: i });
    expect(listFindings(db, own, { limit: 0 }).findings).toHaveLength(1);
    expect(listFindings(db, own, { limit: 1000 }).findings).toHaveLength(25);
    expect(listFindings(db, own, { limit: Number.NaN }).findings).toHaveLength(20);
    expect(listFindings(db, own, { offset: -3 }).findings[0].subject).toBe('s24'); // newest first
    expect(listFindings(db, own, { limit: 1, offset: 99_999 }).findings).toHaveLength(0);
  });

  test('the upper bound of limit is 100, and topic and subject match as substrings', () => {
    const db = freshDb();
    for (let i = 0; i < 103; i++) insertFinding(db, { subject: `Subject ${i}`, topic: `topic-${i % 2}`, dugBy: 'd', asOfTs: 1, confidence: 0.5 });
    expect(listFindings(db, own, { limit: 1000 })).toMatchObject({ total: 103, hasMore: true });
    expect(listFindings(db, own, { limit: 1000 }).findings).toHaveLength(100);
    expect(listFindings(db, own, { topic: 'opic-1' }).total).toBe(51);
    expect(listFindings(db, own, { subject: 'subject 10' }).total).toBe(4); // LIKE is case-insensitive: 10, 100, 101, 102
  });
});
