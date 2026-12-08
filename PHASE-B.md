# Phase B: remove oracle-dig from arra core (issue #3150)

Written at the end of phase A. Paths and `file:line` are arra-oracle-v3 at `9f19e0d1` (branch `feat/split-oracle-dig-3150`, one
extra commit that only fixes a comment). Follow `docs/plugin-split/RECIPE.md` section 3. Tag this repo first, then one core PR.

## 0. What phase A proved, what it found

Proved (`just test`: 80 tests in 9 files; gate `scripts/plugin-split-gate.ts`: ok, 0 warnings with an index entry, 1 without):
- Loader and catalog reader accept `plugin.json`; the 3 handlers are named exports, no `default`; no `@/` and no drizzle import; no file over 250 lines.
- Adoption, on a database built by core's whole journal (and, as a one-off, on a `.backup` copy of the live database, now deleted:
  `oracle_findings` 0 rows, `oracle_finding_evidence` 0 rows, `plugin_tables` already present): status `ok`, `.schema` of both tables and
  all 8 indexes identical before and after, rows 0 and 0 before and after, `foreign_key_check` clean, `__plugin_oracle_dig_migrations`
  has 1 row after two boots, `plugin_tables` names `oracle-dig` for both tables, core's `__drizzle_migrations` untouched.
  `0000_adopt.sql` is byte for byte core's `0040_oracle_findings.sql` (a test compares the two files) and on an empty sqlite file builds the same schema.
- The FK `oracle_finding_evidence.finding_id -> oracle_findings.id ON DELETE CASCADE` survives adoption: through the plugin's own handle
  (`foreign_keys = ON`) deleting a finding removes its evidence and an orphan evidence row is refused (`tests/adopt.test.ts`).
- Parity (`tests/parity.test.ts`): core's in-tree plugin and this plugin, both through arra's real loader, each on its own fresh database,
  answer the same status and bytes in 12 parity tests (all four evidence kinds, a trace with files, commits and issues, sessions, the MCP
  tools, the error bodies, 14 GET filter and paging forms, `oracle_sessions`) and leave the same rows, `trace_log` included. The manifest's
  tool schemas, descriptions and `readOnly` flags equal core's. Ids and clocks are masked; nothing else is.
- `tests/golden/scenario.json` (recorded from core by `RECORD_GOLDEN=1 bun test tests/parity.test.ts`) is replayed against the plugin alone
  by `tests/golden.test.ts`: this is the parity net that survives the day core's copy is deleted (section 2).
- Over 20 mutations of the plugin (FK pragma off, sort order, column order, ISO date, auth header, limit bounds, cascade, tier, readOnly ...)
  each turn at least one test red.
- Two plugins named `oracle-dig` do not clash: `src/server.ts:158` puts `src/plugins` LAST in the dirs, the loader keeps the first copy by
  name, and the catalog scan agrees. With this repo in `~/.arra/plugins` the loader loads 1 copy, from there, tier `standard`.
  So the issue's "first PR: a switch to skip the in-tree plugin" is not needed; verify once on a scratch server (not done: no server was started).

Found, decide before the core PR:

1. **Trace over HTTP, two small differences from core.** `dig-core.ts` calls `POST /api/traces` and `GET /api/traces` (arra's routes)
   instead of importing `handleTrace`/`handleTraceList`. The answers are reshaped to the MCP tool's snake_case, so `oracle_dig`'s `trace` and
   `traceList` bytes match. Two differences, both from the route being stricter or wider than the tool: (a) a trace naming a
   `parentTraceId` that does not exist: core stores it (200), the route answers 404, so `oracle_dig` answers 400
   `oracle_trace failed: {"success":false,"error":"Parent trace not found: ..."}` (pinned by the last test of `parity.test.ts`);
   (b) the route writes `trace_log.tenant_id` from the request's tenant (none sent: `default`) where the in-process call never set it;
   no header is sent, so the stored value is the same `default`. The `ctx.host` swap below removes (a) if the host calls `createTrace` directly.
2. **No tenant over MCP, same as core.** `tenantId` is read from the arguments (`tenantId`, `tenant_id`, else `default`), exactly as in
   core's `index.ts`. Core's in-tree tool has the same shape, so nothing regressed, but the forum builder's blocker 1 (the MCP server strips
   the tenant argument and runs the handler in `runWithTenant`) applies here too: with `ctx.host.tenant` the plugin should prefer it.
3. **Menu and tier: the catalog's values.** Manifest was `tools` / order 42 / tier `extra`; catalog says `memory` / Dig / order 80 / `standard`
   (`src/catalog/builtin.ts:80-82`, what users see under Memory). The plugin carries the catalog's: `menu: [{ section: "memory", label:
   "Dig", path: "/oracle-dig", also: ["/dig"], order: 80 }]`, `tier: "standard"`. The old `group: "tools"`, `icon` and label `Oracle Dig`
   are gone (the loader's legacy menu never reached the Studio header, `docs/design/everything-is-a-plugin.md:23`). Saved `plugin_state`
   keys on the name `oracle-dig`, which did not change.
4. **Tool group.** Both tools keep `group: "dig"` as today. `src/config/tool-groups-core.ts:45-48` calls the five `oracle_trace_*`
   tools the `dig` group, so `oracle_tools`/the group switch does not reach `oracle_dig` today and still will not. Left alone on purpose
   (behaviour unchanged); the fix is to rename core's group or the plugin's, an owner decision.
5. **The db handle** (`dig-db.ts`, one function). With #3133 declare `"host": { "needs": ["db"], "write": ["db"] }`, build the store from
   `ctx.host.db`, delete `dig-db.ts` and the default `openDb()` arguments of `dig-store.ts`; `tests/adopt.test.ts` imports `openDb`/`closeDb`:
   switch it to a host fixture.
6. **Timeout.** Default 5,000 ms. `oracle_dig` does up to 2 HTTP calls and a scan of `~/.claude/projects` (`dig-sessions.ts` reads every
   `.jsonl` whole). On a machine with thousands of sessions the scan alone can pass 5 s: not measured here (the fixtures have 2 files).
   If `timeoutMs` (#3133) lands, set it on `oracle_dig` and `oracle_sessions` (suggest 30,000).

## 1. Plugin repo, before the core PR

- [ ] `gh repo create Soul-Brews-Studio/arra-oracle-dig --public`, push `main` (this folder is the repo; nothing was pushed).
- [ ] With #3133: replace `dig-core.ts` bodies by `ctx.host` trace calls (item 1) and `dig-db.ts` by `ctx.host.db` (item 5); both functions
      take the context as a new first argument; `dig-trace.ts`'s injectable `handlers` stays. Rerun `just check test`.
- [ ] Port the page (section 4); add `pages` and `ui` to `plugin.json`; `tests/hygiene.test.ts` first test says "phase A ships no page
      module" on purpose: change it with the port, and `tests/manifest.test.ts` (`pages` is `undefined`).
- [ ] `tests/parity.test.ts` calls core's `src/plugins/oracle-dig` live: it breaks when core's copy is deleted. Before the core PR merges,
      re-record `tests/golden/scenario.json` from core (`RECORD_GOLDEN=1`), then delete `parity.test.ts` and keep `golden.test.ts`.
      `tests/adopt.test.ts` compares `0000_adopt.sql` with core's `0040` (`ARRA_DIR/src/db/migrations`, which stays as history): fine.
- [ ] Tag `v1.0.0`; `arra-plugins/index.json` entry (sorted; `bun check.ts` prints ok):
      `{ "name": "oracle-dig", "repo": "Soul-Brews-Studio/arra-oracle-dig", "provides": ["api","mcp","menu"], "description": "Findings with provenance: oracle_dig, oracle_sessions and /api/plugins/oracle-dig, over the oracle_findings tables.", "minArra": "<first core tag with #3132>" }`
      (`provides` gains `page` with the port; the gate compares it with the manifest).
- [ ] `bun scripts/plugin-split-gate.ts <this folder> --url "GET /api/plugins/oracle-dig" --url "POST /api/plugins/oracle-dig" --tool oracle_dig --tool oracle_sessions --index <arra-plugins>/index.json`: zero warnings.
- [ ] On a scratch server (temp HOME and data dir, a port that is not 47790): `just install`, then `GET /api/v1/mcp/tools` lists `oracle_dig` and
      `oracle_sessions`, a POST stores a finding with evidence, a GET lists it, and `oracle_dig` is absent when the folder is removed.

## 2. Core removals (one PR)

Delete 777 + 49 + 568 = 1,394 lines of source and 484 lines of tests (the 6 test files below, `digModel.test.ts` included); the migration (53 lines) stays.

- [ ] delete `src/plugins/oracle-dig/` (8 files, 777 lines: `index.ts` 222, `sessions.ts` 161, `trace-bridge.ts` 177, `store.ts` 67, `plugin.json` 70, `types.ts` 35, `list.ts` 32, `get.ts` 13)
- [ ] delete `src/db/oracle-dig-schema.ts` (49) and the re-export `src/db/schema.ts:232`. Migration `src/db/migrations/0040_oracle_findings.sql` and its
      journal entry (`meta/_journal.json:289`) stay: core's journal is never edited and the adopt migration depends on it. Nothing else in `src/`
      imports `oracleFindings` (checked with `rg`); `src/db/forum-schema.ts:5` only names `oracle-dig-schema` in a comment: reword.
- [ ] `src/plugins/plugin-db.ts:24,27`: `oracle_findings`/`oracle_finding_evidence` stay in `ADOPTABLE_TABLES` (the plugin adopts them); the comment's "oracle-dig" stays true.
- [ ] `src/catalog/builtin.ts:80-82`: delete the def (the manifest's menu supplies the tab, RECIPE section 4), or keep a stub with no pages or menu while
      the page is still React. The plugin keeps the name, so the saved on/off and settings carry over. Comments to update: `src/catalog/resolve.ts:8`
      ("That is oracle-dig today") and `src/catalog/types.ts:75` (`builtin+installed`, "oracle-dig"): name another plugin or say "none today".
- [ ] `frontend/src/plugins/pages.tsx:13,39-40` (import and the two routes), delete `frontend/src/pages/dig/` (6 files + `__tests__/digModel.test.ts`, 568 lines
      with `api/dig.ts`) and `frontend/src/api/dig.ts` (123): only after the page is ported (section 4); until then the React page stays and
      works against the plugin, because the URLs did not change.
- [ ] `frontend/shared-ui/src/sections.ts:46` (the baked Memory > Dig tab) and its test `frontend/shared-ui/src/__tests__/sections.test.ts:22`
      (`/oracle-dig`, `/dig` -> `memory`): drop with the page, or keep as the fallback until the plugin supplies the tab; regenerate
      `baked-menu.ts` if the recipe's nav check asks (`tests/build/studio-nav-default.test.ts`, `tests/build/nav-map.test.ts`).
- [ ] `src/config/tool-groups-core.ts:162-166`: the comment uses `oracle_dig` as the example of a plugin tool outside `ALL_TOOL_NAMES`: still
      true after the move, keep. `:45-48` (group `dig` = the five `oracle_trace_*`): see item 4.
- [ ] Docs: `docs/design/everything-is-a-plugin.md:23` (the `oracle-dig` menu sentence) and `:40` (the `standard` list: oracle-dig is still standard, as an
      installed plugin), `docs/design/studio-menu-levels.md:37` (Dig under Memory: unchanged), `docs/decisions/oracle-dig-provenance-schema.md`
      (add a "Moved" note at the end: repo, tag, tables adopted), `docs/openapi.json` via `bun scripts/export-openapi.ts` if it lists the route.

## 3. Tests to change

Delete (they move to this repo as `store`, `adopt`, `sessions`, `trace`, `contract` and `golden`):
- [ ] `tests/plugins/oracle-dig-store.test.ts` (79), `tests/unit/db/oracle-dig-schema.test.ts` (61)
- [ ] `tests/unit/plugins/oracle-dig/{sessions,trace-bridge,wiring}.test.ts` (61, 70, 136)

Change:
- [ ] `tests/plugins/manifest-corpus-readonly-honesty.test.ts` (header comment `:8-35`, tests `:58-72`): it scans `src/plugins`, `cli/src/plugins`, `tools`, `docs/examples`
      (`tests/plugins/_manifest-corpus.ts:56`) and relies on `oracle_dig` as the one tool with `readOnly: false` that has a mutating description.
      After the removal the second test's `offenders` is empty for the right reason AND for the wrong one: it goes vacuous. Add a fixture
      manifest under `tests/plugins/fixtures/` (a tool "Store a finding ..." with `readOnly: false`) and have the corpus read it, plus a test
      with teeth: a copy of that fixture with `readOnly` omitted must be reported (reuse the `MUTATING_VERB` check on the fixture). Say in the
      header that `oracle_dig` moved to `arra-oracle-dig`, whose own manifest test asserts `readOnly: false`
      (`tests/manifest.test.ts`, "two MCP tools with ... honesty flags").
- [ ] `tests/plugins/_manifest-corpus.ts:56` (`src/plugins` as a root) and `:112-113` (comment "src/plugins/oracle-dig ships two tools"): the corpus loses
      one manifest; check for an asserted count (`rg -n "toBe\([0-9]+\)|length" tests/plugins/`) and reword the comment to another two-tool plugin.
- [ ] `tests/unit/catalog/resolve.test.ts:70-83`: two tests use `oracle-dig` as the `builtin+installed` sample (`BUILTIN_PLUGINS.find(...)!` throws once the
      def is gone). Re-point to another built-in that has a menu and pages (`forum` is moving too: pick `learn` or `canvas`), or build the built-in def
      inline in the test (`def('oracle-dig', {...})`).
- [ ] `tests/plugins/runtime-route-precedence.test.ts:1-3`: only the comment names `oracle-dig`; the test uses a `probe` plugin. Keep.
- [ ] `tests/config/tool-env-allowlist-safety.test.ts:6,68-92`: uses the NAME `oracle_dig` as an unrecognised tool; no plugin is loaded, so it still passes. Keep.
- [ ] `tests/build/file-size.test.ts` and `tests/build/route-clusters-mounted.test.ts` name nothing of oracle-dig (`rg`); `/api/plugins/oracle-dig` is a plugin route, not a route cluster.

## 4. The page (React, stays in core for phase A)

`OracleDigPage` (84), `DigFindings` (92), `digModel` (91), `DigFilters` (67), `OracleDigToggle` (59), `digFixture` (52) and `api/dig.ts` (123) are React.
Port with #3134 (`pages: [{ "path": "/oracle-dig", "bundle": "dig.mjs", "css": "dig.css" }, { "path": "/dig", ... }]`, a prebuilt ESM React page: default
export `{ name, Page }`, React and `@ui-oracle/shared-ui` from the host, `src/catalog/types.ts:24-37`):
- [ ] keep Live and Fixture modes and the toggle (`POST /api/plugins/oracle-dig/toggle` and `GET /api/plugins` stay core's routes)
- [ ] `api/dig.ts:6-7` imports `API_BASE` from `./oracle` and `readApiJson`, `unwrapEnvelope` from `./forum`: copy those few lines into the bundle (forum moves too)
- [ ] port `frontend/src/pages/dig/__tests__/digModel.test.ts` (77) with the model; the plugin's own tests must not need React at runtime
- [ ] the bundle is committed (the installer clones the repo): `just build` recipe, `dist` not ignored; hygiene test for `innerHTML` then applies to the source
- [ ] remove `pages` entries `react: 'OracleDigPage'` from `builtin.ts:81` in the same core PR

## 5. `docs/RETIRED.md` row (same change as the removal)

```
| <date> | `src/plugins/oracle-dig/` (8 files), `src/db/oracle-dig-schema.ts`, `frontend/src/pages/dig/`, `frontend/src/api/dig.ts`, built-in def `oracle-dig` | removed from core at <commit> | `git checkout <last-commit-with-it> -- src/plugins/oracle-dig src/db/oracle-dig-schema.ts frontend/src/pages/dig frontend/src/api/dig.ts`; tables stay in the database (0 rows when measured 2026-12-08) | `Soul-Brews-Studio/arra-oracle-dig` tag `v1.0.0` | findings with provenance is an optional capability; the two tables are adopted, nothing is dropped |
```

## 6. Phase B gate (on the integrated base, CLAUDE.md P9)

`bunx tsc --noEmit`; `bun run build`; `bun test --isolate tests/plugins/ tests/unit/catalog/ tests/config/ tests/build/ tests/mcp/ tests/http/plugins/`;
in the plugin `just check test`. After the removal, with the plugin installed: `oracle_dig` and `oracle_sessions` listed by `GET /api/v1/mcp/tools`; without it: absent.
Report the core lines removed (about 1,394 source, 484 test) and the test files moved.
