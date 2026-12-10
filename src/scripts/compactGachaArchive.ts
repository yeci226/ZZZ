// One-off, offline compaction of the gacha archive. Stop the bot and back the
// file up first; the conversion runs in one transaction and verifies row counts.
//
//   node dist/scripts/compactGachaArchive.js [data/zzz-gacha-archive.sqlite] [--drop-legacy]
//
// --drop-legacy also drops the *_legacy_v1 rollback copies of the pre-unified archive.
import { join } from "node:path";
import { compactGachaArchive } from "../utilities/zzz/gachaArchiveCompact.js";

const args = process.argv.slice(2);
const path = args.find((arg) => !arg.startsWith("--")) ?? join(process.cwd(), "data", "zzz-gacha-archive.sqlite");
const started = Date.now();
const result = compactGachaArchive(path, { dropLegacy: args.includes("--drop-legacy") });
const mb = (bytes: number) => `${(bytes / 1048576).toFixed(1)} MB`;
console.log(`[gacha-archive] ${path}: ${mb(result.bytesBefore)} -> ${mb(result.bytesAfter)} in ${Date.now() - started} ms`);
console.log(`[gacha-archive] rebuilt: ${result.rebuilt.join(", ") || "none (already compact)"}; legacy dropped: ${result.droppedLegacy.join(", ") || "none"}`);
console.log(`[gacha-archive] rows kept: ${result.records} records, ${result.recordSources} record sources`);
