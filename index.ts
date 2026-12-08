// oracle-dig: provenance-first findings. Two MCP tools (oracle_dig, oracle_sessions) and one route
// (GET, POST /api/plugins/oracle-dig). Every handler is a named export; there is no default.
// The two tables (oracle_findings, oracle_finding_evidence) are core's, adopted through plugin.json "db": the rows stay.
export { oracleDig, oracleDigApiRoute, oracleSessionsTool } from './dig-handlers.ts';
