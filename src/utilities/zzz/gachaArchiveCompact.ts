import Database from "better-sqlite3";
import { statSync } from "node:fs";
import { gachaRecordSourcesTableSql, gachaRecordsTableSql } from "./gachaArchive.js";

const LEGACY_TABLES = [
  "gacha_records_legacy_v1",
  "gacha_banners_legacy_v1",
  "archive_accounts_legacy_v1",
  "signal_log_sessions_legacy_v1",
];

export interface CompactResult {
  bytesBefore: number;
  bytesAfter: number;
  records: number;
  recordSources: number;
  rebuilt: string[];
  droppedLegacy: string[];
}

function fileBytes(path: string): number {
  let total = 0;
  for (const suffix of ["", "-wal"]) {
    try { total += statSync(path + suffix).size; } catch { /* missing WAL */ }
  }
  return total;
}

/**
 * One-off, offline compaction of the gacha archive (run with the bot stopped,
 * after a backup). Rebuilds the two pull tables as WITHOUT ROWID tables keyed
 * on their existing primary keys, which drops the duplicate rowid key and the
 * redundant secondary indexes, then VACUUMs. Row counts and foreign keys are
 * verified before the transaction commits. With `dropLegacy`, the v1 rollback
 * copies left by the unified-archive migration are dropped too.
 */
export function compactGachaArchive(path: string, options: { dropLegacy?: boolean } = {}): CompactResult {
  const bytesBefore = fileBytes(path);
  const db = new Database(path, { fileMustExist: true });
  const rebuilt: string[] = [];
  const droppedLegacy: string[] = [];
  try {
    db.pragma("journal_mode = WAL");
    db.pragma("foreign_keys = OFF");
    const tableSql = (name: string) => String((db.prepare("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = ?")
      .get(name) as { sql?: string } | undefined)?.sql ?? "");
    const count = (name: string) => Number((db.prepare(`SELECT COUNT(*) AS n FROM ${name}`).get() as { n: number }).n);
    const records = count("gacha_records");
    const recordSources = count("gacha_record_sources");

    db.transaction(() => {
      const rebuild = (name: string, create: (table: string) => string, columns: string) => {
        if (/WITHOUT\s+ROWID/i.test(tableSql(name))) return;
        db.exec(`DROP TABLE IF EXISTS ${name}_compact`);
        db.exec(create(`${name}_compact`));
        db.exec(`INSERT INTO ${name}_compact (${columns}) SELECT ${columns} FROM ${name}`);
        db.exec(`DROP TABLE ${name}`);
        db.exec(`ALTER TABLE ${name}_compact RENAME TO ${name}`);
        rebuilt.push(name);
      };
      rebuild("gacha_records", gachaRecordsTableSql,
        "owner_id, uid, source, source_rank, gacha_type, channel_category, banner_id, record_id, item_id, name, item_type, rarity, pulled_at, is_up, first_saved_at");
      rebuild("gacha_record_sources", gachaRecordSourcesTableSql,
        "owner_id, uid, record_id, source, raw_banner_id, first_seen_at");
      if (options.dropLegacy) {
        for (const name of LEGACY_TABLES) {
          if (!tableSql(name)) continue;
          db.exec(`DROP TABLE ${name}`);
          droppedLegacy.push(name);
        }
      }
      if (count("gacha_records") !== records || count("gacha_record_sources") !== recordSources) {
        throw new Error("gacha archive compaction changed row counts; rolled back");
      }
      const violations = db.pragma("foreign_key_check") as unknown[];
      if (violations.length) throw new Error(`gacha archive compaction found ${violations.length} foreign key violations; rolled back`);
    })();

    db.pragma("foreign_keys = ON");
    db.exec("VACUUM");
    db.pragma("wal_checkpoint(TRUNCATE)");
    const integrity = db.pragma("integrity_check", { simple: true });
    if (integrity !== "ok") throw new Error(`integrity_check after compaction: ${String(integrity)}`);
    return { bytesBefore, bytesAfter: fileBytes(path), records, recordSources, rebuilt, droppedLegacy };
  } finally {
    db.close();
  }
}
