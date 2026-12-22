# arra-oracle-dig

Provenance-first findings for arra: `oracle_dig` stores a relationship finding ("who dug what, from which evidence") with typed evidence rows, and `oracle_sessions` scans this machine's Claude session transcripts for more evidence. It is the plugin that used to live in arra's source tree as `src/plugins/oracle-dig`; it answers the same tools and the same route.

## Install

```
maw plugin install Soul-Brews-Studio/arra-oracle-dig
maw dig --help
```

Update: `maw plugin update dig`

Install straight from GitHub. The installer clones the whole repo (`git clone --depth 1`), so every file the plugin needs is committed. arra picks it up without a restart and runs its migration (`migrations/0000_adopt.sql`) once: the two tables already exist in arra's database, so nothing changes except who owns them.

## Changes in 1.1.1

- **Spaces.** A finding, its evidence and the trace behind it are stored and listed in the caller's space only. A `tenantId`, `tenant_id`, `tenant`, `orgId` or `org_id` argument that names another space is refused (`tenantId` used to win). Rows already stored stay where they are.
- **A trace in a space with a token.** A REST call passes on the `X-Oracle-Tenant-Token` it came with. A tool call has no request, so it needs `ORACLE_TENANT_TOKEN` in the process, sent only for the space `ORACLE_TENANT_ID` (else `ORACLE_TENANT`) names; a space named only by argument does not get it. Without the token arra refuses the trace and `oracle_dig` stores nothing.
- **Where to set the pair.** Set `ORACLE_TENANT_ID` together with `ORACLE_TENANT_TOKEN` only in a stdio process that serves one space. On a shared server, send such a dig over REST with the `X-Oracle-Tenant` and `X-Oracle-Tenant-Token` headers: arra reads `ORACLE_TENANT_ID` as the default space of every MCP call.
- **A trace stays on this machine.** When the address of arra is not a loopback address (`127.0.0.0/8`, `::1`, `localhost`), no space token is sent and the trace of a named space is refused, also when the address is this server's own public name. Redirects are not followed, and a loopback request does not go through `HTTP_PROXY`.
- **Sessions are the owner's.** Transcript previews cover the whole machine, so they are answered only to a REST request with the server's master token as Bearer (`ORACLE_MCP_HTTP_TOKEN`, else `ARRA_API_TOKEN`, or `ARRA_API_KEY`). `oracle_sessions` as a tool, and `oracle_dig` with `sessions` as a tool, are now refused for everyone, the owner too: arra does not yet tell a plugin who is calling. The owner uses `POST /api/plugins/oracle-dig` with `"sessions"`. On a server with no token, nobody gets sessions.
- **One admin token.** The request must pass arra's own route check and be the master token. When `ORACLE_MCP_HTTP_TOKEN` and `ARRA_API_TOKEN` are both set and differ, no Bearer does both: the first gets 401 from arra, the second 403 from this plugin, so nobody gets sessions. Give both the same value to use them. An `ARRA_API_KEY` that differs from `ARRA_API_TOKEN` closes the route to every Bearer in the same way.

## Quick start

```
curl -s -X POST "$ORACLE_HTTP_URL/api/plugins/oracle-dig" -H 'content-type: application/json' \
  -d '{"subject":"oracle_dig","relation":"stores","object":"provenance","dug_by":"[m5:me]","confidence":"high","evidence":[{"kind":"web","web":{"url":"https://example.test"}}]}'
curl -s "$ORACLE_HTTP_URL/api/plugins/oracle-dig?subject=oracle_&limit=5"
```

| surface | what it does |
|---|---|
| MCP `oracle_dig` | store a finding in the caller's space. Needs `subject`, `dug_by` and some evidence: `evidence[]`, a `trace` (arra's `oracle_trace` input, its files, commits and issues become GitHub evidence), or `sessions` (owner, REST only) |
| MCP `oracle_sessions` | scan local `~/.claude/projects/*/*.jsonl`; owner only, so a tool call is refused today (see above) |
| `POST /api/plugins/oracle-dig` | the same as the `oracle_dig` tool |
| `GET /api/plugins/oracle-dig` | list the findings of the caller's space: `subject`, `topic`, `dug_by`, `confidence`, `limit` (1-100, default 20), `offset`; newest first |

Evidence kinds: `github` (owner, repo, path, ref, line, commit), `session` (id, oracle), `oracle-msg` (from, at), `web` (url, fetched_at). Confidence is a number or `high` (0.9), `medium` (0.6), `low` (0.3).

## Configuration

| variable | default | meaning |
|---|---|---|
| `ORACLE_HTTP_URL` | `http://127.0.0.1:47778` | where arra's REST routes are; `ORACLE_API`, `NEO_ARRA_API` and `ORACLE_PORT` are read too, in the order the MCP proxy does |
| `ARRA_API_TOKEN` / `ARRA_API_KEY` | none | sent as `Authorization: Bearer ...` to arra when set; also what the owner shows for sessions |
| `ORACLE_TENANT_TOKEN` | none | the space token for a trace from a call with no request (a tool call), sent only in the space of `ORACLE_TENANT_ID`; stdio process of one space only |
| `ORACLE_TENANT_ID` / `ORACLE_TENANT` | none | the space `ORACLE_TENANT_TOKEN` belongs to (`default` for the default space), the first one set; arra also takes it as the default space of every MCP call |
| `ARRA_DIR` (tests) | `../arra-oracle-v3` | a checkout of arra-oracle-v3 with `node_modules` |
| `ARRA_PLUGINS` | `~/.arra/plugins` | where `just install` copies the plugin |
| `ARRA_REF` (CI) | `alpha` | the arra tag or branch CI tests against |

## Notes

- Tables: `oracle_findings` and `oracle_finding_evidence`, adopted from arra's own migration `0040` (`plugin.json` `db.adopts`). Rows stay, the schema is byte for byte the same, evidence rows cascade when their finding is deleted. Uninstalling the plugin leaves the tables and rows in place.
- Needs arra with plugin SDK 0.2.0 (`"sdk": "^0.2.0"`). `plugin.json` asks the host for `db` (writes allowed, on the two tables it owns) and `tenant`: the database is `ctx.host.db`, so the plugin opens no file of its own, and a finding is stored in the caller's tenant.
- `trace` evidence calls arra's `oracle_trace` over HTTP (`POST /api/traces`, `GET /api/traces`), in `dig-core.ts` only: the SDK has no trace call yet. One difference from the old in-tree plugin: a trace naming a `parentTraceId` that does not exist is refused (404 from arra's route) where the in-process call used to store it.
- The tools and the route have a 30,000 ms limit (`timeoutMs`); `oracle_dig` can make two HTTP calls and `oracle_sessions` reads every transcript under `~/.claude/projects`.
- The Studio page `/oracle-dig` (alias `/dig`) is still arra's React page and reads `GET /api/plugins/oracle-dig`; the menu entry (Memory > Dig) is declared here. Porting it to a bundle page (`pages[].bundle`) is not done: its Tailwind classes would need a stylesheet of their own.
- Moving a feature out of arra core follows `docs/plugin-split/RECIPE.md` in arra-oracle-v3.

## Development

```
git clone https://github.com/Soul-Brews-Studio/arra-oracle-v3 ../arra-oracle-v3 && (cd ../arra-oracle-v3 && bun install)
just check test
```

`just test` runs `bun test --isolate tests/`. The tests that need arra (contract, adoption, golden) fail, they do not skip, when `ARRA_DIR` does not point at an arra checkout. `tests/golden/` holds what arra's in-tree plugin answered (status and bytes of 31 steps, the rows it left, its manifest) just before it was removed from core; `golden.test.ts` replays it against this plugin through arra's loader and host.
