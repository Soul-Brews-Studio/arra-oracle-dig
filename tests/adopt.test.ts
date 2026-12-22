// Adoption (#3132): the plugin takes over oracle_findings and oracle_finding_evidence in place. Rows stay, the schema does
// not change by a byte, the ledger and owner rows are written, and the cascade FK (evidence -> finding ON DELETE CASCADE)
// still works through the plugin's own database handle.
import { describe, expect, test } from 'bun:test';
import { Database } from 'bun:sqlite';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { ARRA_DIR, arra, hostDbOf, migrationStatements, root } from './helpers.ts';
import { coreDb, loadPlugin, tempDir } from './rig.ts';
import { fakeTenant } from './fake-host.ts';
import { getFinding, insertEvidence, insertFinding } from '../dig-store.ts';

const DIG = ['oracle_findings', 'oracle_finding_evidence'];
const schemaOf = (sqlite: Database) => sqlite.prepare(`SELECT type, name, tbl_name, sql FROM sqlite_master WHERE tbl_name IN (${DIG.map(() => '?').join(',')}) ORDER BY type, name`).all(...DIG);
const count = (sqlite: Database, table: string) => (sqlite.prepare(`SELECT count(*) AS n FROM "${table}"`).get() as { n: number }).n;

describe('the migration is core\'s 0040, unchanged', () => {
  test('0000_adopt.sql is byte for byte core\'s src/db/migrations/0040_oracle_findings.sql', () => {
    expect(readFileSync(join(root, 'migrations/0000_adopt.sql'), 'utf8')).toBe(readFileSync(join(ARRA_DIR, 'src/db/migrations/0040_oracle_findings.sql'), 'utf8'));
  });

  test('run on an EMPTY sqlite file it builds the same two tables and eight indexes as core\'s own migrations do', async () => {
    const core = await coreDb(join(tempDir(), 'core.db'));
    const empty = new Database(join(tempDir(), 'empty.db'));
    for (const statement of migrationStatements()) empty.run(statement);
    const named = (rows: any[]) => rows.filter((r) => !r.name.startsWith('sqlite_autoindex'));
    expect(named(schemaOf(empty) as any[])).toEqual(named(schemaOf(core) as any[]));
    expect((schemaOf(empty) as any[]).filter((r) => r.type === 'index' && !r.name.startsWith('sqlite_')).length).toBe(8);
  });
});

describe('adoption on a core-shaped database', () => {
  test('rows survive, schema is untouched, the ledger and both owner rows are written, core\'s journal is untouched', async () => {
    const sqlite = await coreDb(join(tempDir(), 'oracle.db'));
    const before = hostDbOf(sqlite);
    insertFinding(before, { subject: 'before adoption', dugBy: 'a', asOfTs: 1, confidence: 0.5, id: 'f-1' });
    insertEvidence(before, { findingId: 'f-1', kind: 'web', webUrl: 'https://example.test' });
    const schemaBefore = schemaOf(sqlite);
    const journalBefore = sqlite.prepare('SELECT * FROM __drizzle_migrations ORDER BY id').all();
    const rowsBefore = [sqlite.prepare('SELECT * FROM oracle_findings').all(), sqlite.prepare('SELECT * FROM oracle_finding_evidence').all()];

    const { runtime } = await loadPlugin(sqlite);

    expect(runtime.pluginStatuses()).toEqual([{ name: 'oracle-dig', status: 'ok' }]);
    expect(schemaOf(sqlite)).toEqual(schemaBefore);
    expect([sqlite.prepare('SELECT * FROM oracle_findings').all(), sqlite.prepare('SELECT * FROM oracle_finding_evidence').all()]).toEqual(rowsBefore);
    expect(count(sqlite, '__plugin_oracle_dig_migrations')).toBe(1);
    expect(sqlite.prepare("SELECT table_name, plugin FROM plugin_tables WHERE plugin = 'oracle-dig' ORDER BY table_name").all())
      .toEqual([{ table_name: 'oracle_finding_evidence', plugin: 'oracle-dig' }, { table_name: 'oracle_findings', plugin: 'oracle-dig' }]);
    expect(sqlite.prepare('SELECT * FROM __drizzle_migrations ORDER BY id').all()).toEqual(journalBefore);
    expect(sqlite.prepare('PRAGMA foreign_key_check').all()).toEqual([]);
  });

  test('a second boot is a no-op: no new ledger row, the owner rows keep their time', async () => {
    const sqlite = await coreDb(join(tempDir(), 'oracle.db'));
    await loadPlugin(sqlite);
    const owners = sqlite.prepare('SELECT * FROM plugin_tables ORDER BY table_name').all();
    await loadPlugin(sqlite);
    expect(count(sqlite, '__plugin_oracle_dig_migrations')).toBe(1);
    expect(sqlite.prepare('SELECT * FROM plugin_tables ORDER BY table_name').all()).toEqual(owners);
  });

  test('another plugin that names oracle_findings is refused: one owner per table', async () => {
    const sqlite = await coreDb(join(tempDir(), 'oracle.db'));
    await loadPlugin(sqlite);
    const thief = await loadPlugin(sqlite, (dir) => {
      const file = join(dir, 'plugin.json');
      const m = JSON.parse(readFileSync(file, 'utf8'));
      m.name = 'oracle-dig-two';
      require('node:fs').writeFileSync(file, JSON.stringify(m));
    });
    expect(thief.runtime.pluginStatuses()[0]).toMatchObject({ status: 'degraded', error: expect.stringContaining('owned by plugin "oracle-dig"') });
  });
});

describe('the foreign key survives adoption (arra\'s own host.db, write: ["db"])', () => {
  test('deleting a finding removes its evidence (ON DELETE CASCADE); an orphan evidence row is refused; the write guard lets the plugin through', async () => {
    const sqlite = await coreDb(join(tempDir(), 'oracle.db'));
    await loadPlugin(sqlite);
    const { createHostDb } = await arra('plugins/sdk/db.ts');
    const db = createHostDb('oracle-dig', true); // what ctx.host.db is for this plugin: core's connection, writes limited to the tables it owns
    const finding = insertFinding(db, { subject: 'cascade', dugBy: 'a', asOfTs: 1, confidence: 0.5 });
    insertEvidence(db, { findingId: finding.id, kind: 'web', webUrl: 'https://one.test' });
    insertEvidence(db, { findingId: finding.id, kind: 'session', sessionId: 's1' });
    expect(getFinding(db, finding.id, fakeTenant('default').where)?.evidence).toHaveLength(2);
    expect(() => insertEvidence(db, { findingId: 'missing', kind: 'web', webUrl: 'https://example.test' })).toThrow(/FOREIGN KEY|constraint/i);

    db.run('DELETE FROM oracle_findings WHERE id = ?', [finding.id]);

    expect(count(sqlite, 'oracle_finding_evidence')).toBe(0);
    expect((sqlite.prepare("SELECT sql FROM sqlite_master WHERE name = 'oracle_finding_evidence'").get() as any).sql).toContain('REFERENCES oracle_findings(id) ON DELETE CASCADE');
  });

  test('host.db refuses what is not the plugin\'s: a core table, and any write without host.write', async () => {
    const sqlite = await coreDb(join(tempDir(), 'oracle.db'));
    await loadPlugin(sqlite);
    const { createHostDb } = await arra('plugins/sdk/db.ts');
    expect(() => createHostDb('oracle-dig', true).run('DELETE FROM oracle_documents')).toThrow();
    expect(() => createHostDb('oracle-dig', false).run('DELETE FROM oracle_findings')).toThrow(/cannot write/);
  });
});
