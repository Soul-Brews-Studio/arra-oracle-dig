// dig-types.ts: the row and input types of the two tables, written out by hand. Core derives them from its Drizzle
// schema (src/db/oracle-dig-schema.ts); a plugin folder has no node_modules, so there is no drizzle here.
export type EvidenceKind = 'github' | 'session' | 'oracle-msg' | 'web';

export interface Finding {
  id: string;
  tenantId: string;
  subject: string;
  relation: string | null;
  object: string | null;
  dugBy: string;
  asOfTs: number;
  asOfCommit: string | null;
  confidence: number;
  topic: string | null;
  frictionScore: number | null;
  commissionedBy: string | null;
  iterations: number;
  createdAt: number;
  updatedAt: number;
}

export interface Evidence {
  id: number;
  findingId: string;
  tenantId: string;
  kind: EvidenceKind;
  githubOwner: string | null;
  githubRepo: string | null;
  githubPath: string | null;
  githubRef: string | null;
  githubLine: number | null;
  sessionId: string | null;
  sessionOracle: string | null;
  oracleMsgFrom: string | null;
  oracleMsgAt: number | null;
  webUrl: string | null;
  webFetchedAt: number | null;
  commit: string | null;
  createdAt: number;
}

type Loose<T> = { [K in keyof T]?: T[K] | null | undefined };

/** What a caller gives insertFinding: the nullable columns may be left out, `id` and the times are filled in. */
export type InsertFindingInput = Loose<Finding> & Pick<Finding, 'subject' | 'dugBy' | 'asOfTs' | 'confidence'>;
/** What a caller gives insertEvidence: a finding id and a kind, then the columns that kind uses. */
export type InsertEvidenceInput = Loose<Omit<Evidence, 'id'>> & Pick<Evidence, 'findingId' | 'kind'>;

export interface ListFindingsInput {
  subject?: string;
  topic?: string;
  dugBy?: string;
  dug_by?: string;
  confidence?: number;
  limit?: number;
  offset?: number;
}

export interface ListFindingsResult { findings: Finding[]; total: number; hasMore: boolean }
export type FindingWithEvidence = Finding & { evidence: Evidence[] };
