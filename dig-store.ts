// dig-store.ts: the data layer of oracle_findings and oracle_finding_evidence, plain bun:sqlite. Core does the same with
// Drizzle (src/plugins/oracle-dig/store.ts, list.ts, get.ts); the rows leave here in the SAME camelCase shape and key
// order Drizzle gives them, so the JSON a route or tool answers is byte for byte what core answers.
import type { Database } from 'bun:sqlite';
import { randomUUID } from 'node:crypto';
import { openDb } from './dig-db.ts';
import type { Evidence, Finding, FindingWithEvidence, InsertEvidenceInput, InsertFindingInput, ListFindingsInput, ListFindingsResult } from './dig-types.ts';

type Row = Record<string, unknown>;

// [property, column] in the order of core's schema (src/db/oracle-dig-schema.ts): that order is the key order of every row.
const FINDING_COLUMNS = [
  ['id', 'id'], ['tenantId', 'tenant_id'], ['subject', 'subject'], ['relation', 'relation'], ['object', 'object'],
  ['dugBy', 'dug_by'], ['asOfTs', 'as_of_ts'], ['asOfCommit', 'as_of_commit'], ['confidence', 'confidence'], ['topic', 'topic'],
  ['frictionScore', 'friction_score'], ['commissionedBy', 'commissioned_by'], ['iterations', 'iterations'],
  ['createdAt', 'created_at'], ['updatedAt', 'updated_at'],
] as const;
const EVIDENCE_COLUMNS = [
  ['id', 'id'], ['findingId', 'finding_id'], ['tenantId', 'tenant_id'], ['kind', 'kind'], ['githubOwner', 'github_owner'],
  ['githubRepo', 'github_repo'], ['githubPath', 'github_path'], ['githubRef', 'github_ref'], ['githubLine', 'github_line'],
  ['sessionId', 'session_id'], ['sessionOracle', 'session_oracle'], ['oracleMsgFrom', 'oracle_msg_from'],
  ['oracleMsgAt', 'oracle_msg_at'], ['webUrl', 'web_url'], ['webFetchedAt', 'web_fetched_at'], ['commit', 'commit'],
  ['createdAt', 'created_at'],
] as const;

const select = (columns: ReadonlyArray<readonly [string, string]>) => columns.map(([, column]) => `"${column}"`).join(', ');
function toObject<T>(columns: ReadonlyArray<readonly [string, string]>, row: Row): T {
  return Object.fromEntries(columns.map(([property, column]) => [property, row[column]])) as T;
}

function requiredText(value: string | undefined, label: string): string {
  const normalized = value?.trim();
  if (!normalized) throw new Error(`${label} is required`);
  return normalized;
}

function finiteNumber(value: number | undefined, label: string): number {
  if (!Number.isFinite(value)) throw new Error(`${label} is required`);
  return value!;
}

function boundedInteger(value: number | undefined, fallback: number, min: number, max: number): number {
  if (!Number.isFinite(value)) return fallback;
  return Math.min(max, Math.max(min, Math.trunc(value!)));
}

export function insertFinding(input: InsertFindingInput, database: Database = openDb()): Finding {
  const now = Date.now();
  const id = input.id ?? randomUUID();
  database.prepare(`INSERT INTO oracle_findings (${select(FINDING_COLUMNS)}) VALUES (${FINDING_COLUMNS.map(() => '?').join(', ')})`).run(
    id, input.tenantId ?? 'default', requiredText(input.subject, 'subject'), input.relation ?? null, input.object ?? null,
    requiredText(input.dugBy, 'dugBy'), finiteNumber(input.asOfTs, 'asOfTs'), input.asOfCommit ?? null,
    finiteNumber(input.confidence, 'confidence'), input.topic ?? null, input.frictionScore ?? null, input.commissionedBy ?? null,
    input.iterations ?? 1, input.createdAt ?? now, input.updatedAt ?? now,
  );
  const row = database.prepare(`SELECT ${select(FINDING_COLUMNS)} FROM oracle_findings WHERE id = ?`).get(id) as Row | null;
  if (!row) throw new Error(`Failed to insert finding: ${id}`);
  return toObject<Finding>(FINDING_COLUMNS, row);
}

export function insertEvidence(input: InsertEvidenceInput, database: Database = openDb()): Evidence {
  const columns = EVIDENCE_COLUMNS.slice(1); // `id` is AUTOINCREMENT
  const result = database.prepare(`INSERT INTO oracle_finding_evidence (${select(columns)}) VALUES (${columns.map(() => '?').join(', ')})`).run(
    requiredText(input.findingId, 'findingId'), input.tenantId ?? 'default', input.kind, input.githubOwner ?? null,
    input.githubRepo ?? null, input.githubPath ?? null, input.githubRef ?? null, input.githubLine ?? null,
    input.sessionId ?? null, input.sessionOracle ?? null, input.oracleMsgFrom ?? null, input.oracleMsgAt ?? null,
    input.webUrl ?? null, input.webFetchedAt ?? null, input.commit ?? null, input.createdAt ?? Date.now(),
  );
  const row = database.prepare(`SELECT ${select(EVIDENCE_COLUMNS)} FROM oracle_finding_evidence WHERE id = ?`).get(Number(result.lastInsertRowid)) as Row | null;
  if (!row) throw new Error('Failed to insert finding evidence');
  return toObject<Evidence>(EVIDENCE_COLUMNS, row);
}

export function getFinding(id: string, database: Database = openDb()): FindingWithEvidence | null {
  const row = database.prepare(`SELECT ${select(FINDING_COLUMNS)} FROM oracle_findings WHERE id = ?`).get(id) as Row | null;
  if (!row) return null;
  const evidence = database.prepare(`SELECT ${select(EVIDENCE_COLUMNS)} FROM oracle_finding_evidence WHERE finding_id = ? ORDER BY id ASC`).all(id) as Row[];
  return { ...toObject<Finding>(FINDING_COLUMNS, row), evidence: evidence.map((item) => toObject<Evidence>(EVIDENCE_COLUMNS, item)) };
}

export function listFindings(input: ListFindingsInput = {}, database: Database = openDb()): ListFindingsResult {
  const limit = boundedInteger(input.limit, 20, 1, 100);
  const offset = boundedInteger(input.offset, 0, 0, 10_000);
  const conditions: string[] = [];
  const params: Array<string | number> = [];
  const dugBy = input.dugBy ?? input.dug_by;
  if (input.subject) { conditions.push('subject LIKE ?'); params.push(`%${input.subject}%`); }
  if (input.topic) { conditions.push('topic LIKE ?'); params.push(`%${input.topic}%`); }
  if (dugBy) { conditions.push('dug_by = ?'); params.push(dugBy); }
  if (input.confidence !== undefined) { conditions.push('confidence = ?'); params.push(input.confidence); }
  const where = conditions.length ? ` WHERE ${conditions.join(' AND ')}` : '';
  const total = (database.prepare(`SELECT count(*) AS n FROM oracle_findings${where}`).get(...params) as { n: number } | null)?.n ?? 0;
  const rows = database.prepare(`SELECT ${select(FINDING_COLUMNS)} FROM oracle_findings${where} ORDER BY updated_at DESC LIMIT ? OFFSET ?`)
    .all(...params, limit, offset) as Row[];
  const findings = rows.map((row) => toObject<Finding>(FINDING_COLUMNS, row));
  return { findings, total, hasMore: offset + findings.length < total };
}
