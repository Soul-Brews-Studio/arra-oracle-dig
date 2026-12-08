// dig-handlers.ts: the two MCP tools (oracle_dig, oracle_sessions) and the one API route (GET, POST /api/plugins/oracle-dig).
// Copied from core's src/plugins/oracle-dig/index.ts; what changed: the data layer is ctx.host.db, the tenant default is
// ctx.host.tenant, the trace bridge is dig-core.ts (REST). The answers are the bytes core answers.
import { randomUUID } from 'node:crypto';
import { getFinding, insertEvidence, insertFinding, listFindings, type DigDb } from './dig-store.ts';
import { directEvidence, findingInput, hostTenant, inputRecord, listInput, sessionEvidence, sessionOptions, traceInput, wantsSessions, type PluginContext } from './dig-input.ts';
import { oracleSessions } from './dig-sessions.ts';
import { bridgeTraceToGithubEvidence, traceHandlersFor } from './dig-trace.ts';
import type { InsertEvidenceInput } from './dig-types.ts';

type PluginResult = { ok: boolean; body?: unknown; error?: string; status?: number };

function failure(error: unknown, status = 400): PluginResult {
  return { ok: false, status, error: error instanceof Error ? error.message : String(error) };
}

/** The database of this plugin's two tables: ctx.host.db, declared by plugin.json `host.needs` and `host.write`. */
function dbOf(ctx: PluginContext): DigDb {
  const db = ctx.host?.db;
  if (!db) throw new Error('oracle-dig needs ctx.host.db: run it on arra with plugin SDK 0.2.0 or later');
  return db;
}

export async function oracleDig(ctx: PluginContext): Promise<PluginResult> {
  try {
    const db = dbOf(ctx);
    const raw = inputRecord(ctx);
    const id = randomUUID();
    const finding = findingInput(raw, id, hostTenant(ctx));
    const rows = directEvidence(raw, id, finding.tenantId ?? 'default');
    const trace = traceInput(raw);
    const traceResult = trace ? await bridgeTraceToGithubEvidence({
      findingId: id,
      tenantId: finding.tenantId ?? undefined,
      asOfCommit: finding.asOfCommit ?? undefined,
      trace,
    }, traceHandlersFor(ctx.signal)) : undefined;
    if (traceResult) rows.push(...traceResult.evidenceRows as InsertEvidenceInput[]);
    const sessions = wantsSessions(raw) ? await oracleSessions(sessionOptions(raw)) : undefined;
    if (sessions) rows.push(...sessionEvidence(sessions, id, finding.tenantId ?? 'default', finding.dugBy));
    if (rows.length === 0) throw new Error('oracle_dig requires evidence[], trace dig points, or session results');

    const stored = insertFinding(db, finding);
    const evidence = rows.map((row) => insertEvidence(db, row));
    return { ok: true, body: { ok: true, finding: getFinding(db, stored.id), evidenceCount: evidence.length, trace: traceResult, sessions } };
  } catch (error) {
    return failure(error);
  }
}

export async function oracleSessionsTool(ctx: PluginContext): Promise<PluginResult> {
  try {
    return { ok: true, body: { ok: true, ...(await oracleSessions(sessionOptions(inputRecord(ctx)))) } };
  } catch (error) {
    return failure(error);
  }
}

export async function oracleDigApiRoute(ctx: PluginContext): Promise<PluginResult> {
  const method = ctx.request?.method.toUpperCase() ?? 'GET';
  if (method === 'GET') return { ok: true, body: { ok: true, ...listFindings(dbOf(ctx), listInput(inputRecord(ctx))) } };
  if (method === 'POST') return oracleDig(ctx);
  return failure('method not allowed', 405);
}
