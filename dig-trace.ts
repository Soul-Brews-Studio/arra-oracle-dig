// dig-trace.ts: turns an oracle_trace result into GitHub evidence rows. Copied from core's trace-bridge.ts; the one
// change is where the trace comes from: dig-core.ts (arra's REST routes) instead of an import of core's tools/trace module.
// The `handlers` argument stays injectable, so the tests need no server.
import { coreTrace, coreTraceList, type CreateTraceInput, type ListTracesInput, type TraceJson, type TraceSpace } from './dig-core.ts';
import type { InsertEvidenceInput } from './dig-types.ts';

export type { CreateTraceInput, ListTracesInput } from './dig-core.ts';
export type OracleFindingEvidenceInsert = InsertEvidenceInput;

interface RepoRef { owner?: string; repo?: string }
interface FileRef extends RepoRef { path?: string; ref?: string; line?: number }
export interface FoundFile { path: string; type?: string; matchReason?: string; confidence?: string }
export interface FoundIssue { number: number; title?: string; state?: string; url?: string }
export interface FoundCommit { hash?: string; shortHash?: string; date?: string; message?: string }
export type DigTrace = CreateTraceInput & { foundFiles?: FoundFile[]; foundCommits?: FoundCommit[]; foundIssues?: FoundIssue[] };

export interface TraceBridgeInput {
  findingId: string;
  trace: DigTrace;
  tenantId?: string;
  asOfCommit?: string;
  createdAt?: number;
  listInput?: ListTracesInput;
}

export interface TraceBridgeHandlers {
  handleTrace: (input: CreateTraceInput) => Promise<TraceJson>;
  handleTraceList: (input: ListTracesInput) => Promise<TraceJson>;
}

export interface TraceBridgeResult {
  traceId?: string;
  trace: TraceJson;
  traceList: TraceJson;
  evidenceRows: OracleFindingEvidenceInsert[];
}

/** The two calls in one space, aborted when the handler's timeout passes (ctx.signal). */
export function traceHandlersFor(space: TraceSpace, signal?: AbortSignal): TraceBridgeHandlers {
  return { handleTrace: (input) => coreTrace(input, space, process.env, signal), handleTraceList: (input) => coreTraceList(input, space, process.env, signal) };
}

export async function bridgeTraceToGithubEvidence(
  input: TraceBridgeInput,
  handlers: TraceBridgeHandlers,
): Promise<TraceBridgeResult> {
  const tracePayload = await handlers.handleTrace(input.trace);
  if (tracePayload.success === false) throw new Error(`oracle_trace failed: ${JSON.stringify(tracePayload)}`);

  const traceId = stringValue(tracePayload.trace_id);
  let traceList: TraceJson;
  try {
    traceList = await handlers.handleTraceList(input.listInput ?? { limit: 20, project: input.trace.project, query: input.trace.query });
  } catch (error) {
    throw new Error(`the trace was stored (trace_id ${traceId ?? 'not given'}), but listing traces failed, so no finding was stored: ${error instanceof Error ? error.message : String(error)}`);
  }

  return {
    traceId,
    trace: tracePayload,
    traceList,
    // oracle_trace stores, but does not echo, dig points; derive evidence from the exact found* payload sent above.
    evidenceRows: mapTraceGithubEvidence(input),
  };
}

export function mapTraceGithubEvidence(input: TraceBridgeInput): OracleFindingEvidenceInsert[] {
  const tenantId = input.tenantId ?? 'default';
  const createdAt = input.createdAt ?? Date.now();
  const baseRepo = parseRepoRef(input.trace.project);
  const common = { findingId: input.findingId, tenantId, kind: 'github' as const, createdAt };
  const rows: OracleFindingEvidenceInsert[] = [];

  for (const file of input.trace.foundFiles ?? []) {
    const fileRef = parseFileRef(file, baseRepo);
    rows.push({
      ...common,
      githubOwner: fileRef.owner,
      githubRepo: fileRef.repo,
      githubPath: fileRef.path,
      githubRef: input.asOfCommit ?? fileRef.ref,
      githubLine: fileRef.line,
      commit: input.asOfCommit,
    });
  }

  for (const commit of input.trace.foundCommits ?? []) {
    rows.push({
      ...common,
      githubOwner: baseRepo.owner,
      githubRepo: baseRepo.repo,
      githubRef: commit.hash || commit.shortHash,
      commit: commit.hash || commit.shortHash,
    });
  }

  for (const issue of input.trace.foundIssues ?? []) {
    const issueRepo = parseIssueRepo(issue) ?? baseRepo;
    rows.push({
      ...common,
      githubOwner: issueRepo.owner,
      githubRepo: issueRepo.repo,
      githubPath: `issues/${issue.number}`,
      githubRef: `#${issue.number}`,
      commit: input.asOfCommit,
    });
  }

  return rows;
}

function parseFileRef(file: FoundFile, baseRepo: RepoRef): FileRef {
  let raw = file.path.trim();
  let line: number | undefined;
  const hashLine = raw.match(/#L(\d+)$/i);
  const colonLine = raw.match(/:(\d+)$/);
  if (hashLine) {
    line = Number(hashLine[1]);
    raw = raw.slice(0, -hashLine[0].length);
  } else if (colonLine) {
    line = Number(colonLine[1]);
    raw = raw.slice(0, -colonLine[0].length);
  }

  const embedded = parseRepoPath(raw);
  return {
    owner: embedded.owner ?? baseRepo.owner,
    repo: embedded.repo ?? baseRepo.repo,
    path: embedded.path ?? raw,
    ref: embedded.ref,
    line,
  };
}

function parseIssueRepo(issue: FoundIssue): RepoRef | undefined {
  if (!issue.url) return undefined;
  const match = issue.url.match(/github\.com\/([^/]+)\/([^/]+)\/(?:issues|pull)\/\d+/i);
  if (!match) return undefined;
  return { owner: match[1], repo: trimGit(match[2]) };
}

function parseRepoPath(value: string): FileRef {
  const clean = value.replace(/^https?:\/\//, '');
  if (!clean.startsWith('github.com/')) return {};
  const parts = clean.replace(/^github\.com\//, '').split('/').filter(Boolean);
  if (parts.length < 3) return {};
  if ((parts[2] === 'blob' || parts[2] === 'tree') && parts.length >= 5) {
    return { owner: parts[0], repo: trimGit(parts[1]), ref: parts[3], path: parts.slice(4).join('/') };
  }
  return { owner: parts[0], repo: trimGit(parts[1]), path: parts.slice(2).join('/') };
}

function parseRepoRef(value?: string): RepoRef {
  if (!value) return {};
  const clean = value.replace(/^https?:\/\//, '').replace(/^github\.com\//, '').replace(/\.git$/, '');
  const parts = clean.split('/').filter(Boolean);
  if (parts.length < 2) return {};
  return { owner: parts.at(-2), repo: trimGit(parts.at(-1) ?? '') };
}

function trimGit(value: string): string {
  return value.replace(/\.git$/, '');
}

function stringValue(value: unknown): string | undefined {
  return typeof value === 'string' ? value : undefined;
}
