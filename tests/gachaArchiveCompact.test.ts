import Database from "better-sqlite3";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { GachaArchiveStore } from "../src/utilities/zzz/gachaArchive.js";
import { compactGachaArchive } from "../src/utilities/zzz/gachaArchiveCompact.js";

// The rowid-table schema the archive had before the pull tables became WITHOUT ROWID.
const OLD_SCHEMA = `
  CREATE TABLE archive_accounts (owner_id TEXT NOT NULL, uid TEXT NOT NULL, region TEXT NOT NULL DEFAULT '',
    weekly_enabled INTEGER NOT NULL DEFAULT 0, last_synced_at TEXT, sync_status TEXT NOT NULL DEFAULT 'idle', last_error TEXT,
    orphaned_at TEXT, purge_after TEXT, purge_warned_at TEXT, ever_linked INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL, updated_at TEXT NOT NULL, PRIMARY KEY (owner_id, uid));
  CREATE TABLE gacha_records (owner_id TEXT NOT NULL, uid TEXT NOT NULL,
    source TEXT NOT NULL CHECK (source IN ('official', 'manual', 'rng_moe')), source_rank INTEGER NOT NULL DEFAULT 0,
    gacha_type TEXT NOT NULL, channel_category TEXT NOT NULL DEFAULT 'unknown', banner_id TEXT, record_id TEXT NOT NULL,
    item_id TEXT NOT NULL, name TEXT NOT NULL, item_type TEXT NOT NULL, rarity TEXT NOT NULL, pulled_at TEXT NOT NULL,
    is_up INTEGER, first_saved_at TEXT NOT NULL, PRIMARY KEY (owner_id, uid, record_id),
    FOREIGN KEY (owner_id, uid) REFERENCES archive_accounts(owner_id, uid) ON DELETE CASCADE);
  CREATE TABLE gacha_record_sources (owner_id TEXT NOT NULL, uid TEXT NOT NULL, record_id TEXT NOT NULL,
    source TEXT NOT NULL CHECK (source IN ('official', 'manual', 'rng_moe')), raw_banner_id TEXT, first_seen_at TEXT NOT NULL,
    PRIMARY KEY (owner_id, uid, record_id, source),
    FOREIGN KEY (owner_id, uid, record_id) REFERENCES gacha_records(owner_id, uid, record_id) ON DELETE CASCADE);
  CREATE INDEX idx_gacha_records_unified_lookup ON gacha_records(owner_id, uid, gacha_type, pulled_at DESC, record_id DESC);
  CREATE INDEX idx_gacha_record_sources_unified_lookup ON gacha_record_sources(owner_id, uid, source, record_id);
  CREATE TABLE gacha_records_legacy_v1 (owner_id TEXT, uid TEXT, source TEXT, record_id TEXT);
`;

describe("compactGachaArchive", () => {
  let dir: string;
  let file: string;
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "gacha-compact-"));
    file = join(dir, "archive.sqlite");
    const db = new Database(file);
    db.exec(OLD_SCHEMA);
    db.close();
  });
  afterEach(() => { try { rmSync(dir, { recursive: true, force: true }); } catch { /* Windows may still hold the file */ } });

  const seed = (store: GachaArchiveStore) => {
    for (const [owner, uid] of [["a", "1300000001"], ["b", "1300000002"]] as const) {
      store.addRecords(Array.from({ length: 30 }, (_, index) => ({
        ownerId: owner, uid, source: index % 3 ? "official" as const : "manual" as const,
        gachaType: index % 2 ? "GACHA_TYPE_CHARACTER_UP" : "GACHA_TYPE_BANGBOO", channelCategory: index % 2 ? "character_up" as const : "bangboo" as const,
        bannerId: index % 4 ? null : "banner-1", recordId: String(1000 + index), itemId: "1091", name: "x",
        itemType: "ItemType_Avatar", rarity: index % 10 ? "B" : "S", pulledAt: new Date(Date.UTC(2026, 0, 1, 0, index)).toISOString(),
      })));
      store.addRecords([{ ownerId: owner, uid, source: "rng_moe", gachaType: "GACHA_TYPE_CHARACTER_UP", channelCategory: "character_up", recordId: "1001",
        itemId: "1091", name: "x", itemType: "ItemType_Avatar", rarity: "B", pulledAt: new Date(Date.UTC(2026, 0, 1, 0, 1)).toISOString() }]);
    }
  };
  const snapshot = (store: GachaArchiveStore) => ["a", "b"].map((owner, index) => {
    const uid = `130000000${index + 1}`;
    return {
      timeline: store.listTimeline({ ownerId: owner, uid }),
      character: store.listTimeline({ ownerId: owner, uid, channelCategory: "character_up" }),
      manual: store.countRecords({ ownerId: owner, uid, source: "manual" }),
      unclassified: store.countRecords({ ownerId: owner, uid, channelCategory: "bangboo", bannerId: null }),
      page: store.listRecords({ ownerId: owner, uid, limit: 7, offset: 3 }),
    };
  });

  it("rebuilds the pull tables without rowids, keeping every row and query result", () => {
    const store = new GachaArchiveStore(file);
    seed(store);
    const before = snapshot(store);
    store.close();

    const result = compactGachaArchive(file, { dropLegacy: true });
    expect(result.rebuilt).toEqual(["gacha_records", "gacha_record_sources"]);
    expect(result.droppedLegacy).toEqual(["gacha_records_legacy_v1"]);
    expect(result.records).toBe(60);
    expect(result.recordSources).toBe(62);

    const db = new Database(file, { readonly: true });
    const schema = db.prepare("SELECT name, sql FROM sqlite_master WHERE tbl_name IN ('gacha_records', 'gacha_record_sources')").all() as Array<{ name: string; sql: string | null }>;
    db.close();
    expect(schema.filter((row) => /WITHOUT ROWID/.test(row.sql ?? "")).map((row) => row.name).sort()).toEqual(["gacha_record_sources", "gacha_records"]);
    expect(schema.map((row) => row.name)).not.toContain("idx_gacha_records_unified_lookup");
    expect(schema.map((row) => row.name)).not.toContain("idx_gacha_record_sources_unified_lookup");

    const reopened = new GachaArchiveStore(file);
    expect(snapshot(reopened)).toEqual(before);
    // Writes, source removal and the account cascade keep working.
    expect(reopened.addRecords([{ ownerId: "a", uid: "1300000001", source: "official", gachaType: "GACHA_TYPE_CHARACTER_UP",
      recordId: "2000", itemId: "1091", name: "x", itemType: "ItemType_Avatar", rarity: "B", pulledAt: new Date().toISOString() }])).toBe(1);
    reopened.clear("a", "1300000001", "manual");
    expect(reopened.countRecords({ ownerId: "a", uid: "1300000001", source: "manual" })).toBe(0);
    reopened.clear("b", "1300000002");
    expect(reopened.countRecords({ ownerId: "b", uid: "1300000002" })).toBe(0);
    reopened.close();
  });

  it("is a no-op on an archive that is already compact", () => {
    new GachaArchiveStore(file).close();
    compactGachaArchive(file);
    expect(compactGachaArchive(file).rebuilt).toEqual([]);
  });

  it("creates new archives without rowids or redundant indexes", () => {
    const fresh = join(dir, "fresh.sqlite");
    new GachaArchiveStore(fresh).close();
    const db = new Database(fresh, { readonly: true });
    const rows = db.prepare("SELECT type, name, sql FROM sqlite_master WHERE tbl_name IN ('gacha_records', 'gacha_record_sources')").all() as Array<{ type: string; name: string; sql: string | null }>;
    db.close();
    expect(rows.filter((row) => row.type === "table").every((row) => /WITHOUT ROWID/.test(row.sql ?? ""))).toBe(true);
    expect(rows.filter((row) => row.type === "index" && row.sql)).toEqual([]);
  });
});
