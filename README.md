# arra-oracle-dig

Provenance-first findings for arra: `oracle_dig` stores a relationship finding ("who dug what, from which evidence") with typed evidence rows, and `oracle_sessions` scans this machine's Claude session transcripts for more evidence. It is the plugin that used to live in arra's source tree as `src/plugins/oracle-dig`; it answers the same tools and the same route.

## Install

```
maw plugin install Soul-Brews-Studio/arra-oracle-dig
maw dig --help
```

Update: `maw plugin update dig`

Install straight from GitHub. The installer clones the whole repo (`git clone --depth 1`), so every file the plugin needs is committed. arra picks it up without a restart and runs its migration (`migrations/0000_adopt.sql`) once: the two tables already exist in arra's database, so nothing changes except who owns them.

## Quick start

```
curl -s -X POST "$ORACLE_HTTP_URL/api/plugins/oracle-dig" -H 'content-type: application/json' \
  -d '{"subject":"oracle_dig","relation":"stores","object":"provenance","dug_by":"[m5:me]","confidence":"high","evidence":[{"kind":"web","web":{"url":"https://example.test"}}]}'
curl -s "$ORACLE_HTTP_URL/api/plugins/oracle-dig?subject=oracle_&limit=5"
```

| surface | what it does |
|---|---|
| MCP `oracle_dig` | store a finding. Needs `subject`, `dug_by` and some evidence: `evidence[]`, a `trace` (arra's `oracle_trace` input, its files, commits and issues become GitHub evidence), or `sessions` |
| MCP `oracle_sessions` | scan local `~/.claude/projects/*/*.jsonl`; this machine only, not fleet-wide |
| `POST /api/plugins/oracle-dig` | the same as the `oracle_dig` tool |
| `GET /api/plugins/oracle-dig` | list findings: `subject`, `topic`, `dug_by`, `confidence`, `limit` (1-100, default 20), `offset`; newest first |

Evidence kinds: `github` (owner, repo, path, ref, line, commit), `session` (id, oracle), `oracle-msg` (from, at), `web` (url, fetched_at). Confidence is a number or `high` (0.9), `medium` (0.6), `low` (0.3).

## Configuration

| variable | default | meaning |
|---|---|---|
| `ORACLE_DB_PATH` | `$ORACLE_DATA_DIR/oracle.db`, else `~/.arra-oracle-v2/oracle.db` | the database the plugin reads and writes (the one arra serves) |
| `ORACLE_HTTP_URL` | `http://127.0.0.1:47778` | where arra's REST routes are; `ORACLE_API`, `NEO_ARRA_API` and `ORACLE_PORT` are read too, in the order the MCP proxy does |
| `ARRA_API_TOKEN` / `ARRA_API_KEY` | none | sent as `Authorization: Bearer ...` to arra when set |
| `ARRA_DIR` (tests) | `../arra-oracle-v3` | a checkout of arra-oracle-v3 with `node_modules` |
| `ARRA_PLUGINS` | `~/.arra/plugins` | where `just install` copies the plugin |
| `ARRA_REF` (CI) | `alpha` | the arra tag or branch CI tests against |

## Notes

- Tables: `oracle_findings` and `oracle_finding_evidence`, adopted from arra's own migration `0040` (`plugin.json` `db.adopts`). Rows stay, the schema is byte for byte the same, evidence rows cascade when their finding is deleted. Uninstalling the plugin leaves the tables and rows in place.
- `trace` evidence calls arra's `oracle_trace` over HTTP (`POST /api/traces`, `GET /api/traces`), in `dig-core.ts` only. One difference from the in-tree plugin: a trace naming a `parentTraceId` that does not exist is refused (404 from arra's route) where the in-process call used to store it.
- A handler receives `{ source, plugin, args, request, params, query, body, config }`; the default time limit is 5,000 ms.
- The Studio page `/oracle-dig` (alias `/dig`) is still arra's React page for now; the menu entry (Memory > Dig) is declared here. See `PHASE-B.md`.
- Moving a feature out of arra core follows `docs/plugin-split/RECIPE.md` in arra-oracle-v3.

## Development

```
git clone https://github.com/Soul-Brews-Studio/arra-oracle-v3 ../arra-oracle-v3 && (cd ../arra-oracle-v3 && bun install)
just check test
```

`just test` runs `bun test --isolate tests/`. The tests that need arra (contract, adoption, parity) fail, they do not skip, when `ARRA_DIR` does not point at an arra checkout. Parity loads core's in-tree `src/plugins/oracle-dig` through the same loader and compares answers byte for byte.
