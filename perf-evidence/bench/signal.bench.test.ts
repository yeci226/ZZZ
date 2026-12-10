/**
 * /signal log benchmark: runs the real command path (createSignalLogSession +
 * buildSignalLogMessage) against a file-backed archive shaped like production
 * and stubbed HoYoLAB endpoints with production-calibrated latency.
 *
 * Run: npx jest --roots perf-evidence --testMatch "**\/signal.bench.test.ts" --runInBand
 * Env: BENCH_LABEL (before|after), BENCH_RUNS (default 5), SIGNAL_BENCH_DIR (scratch dir).
 *
 * What is real: all bot code from the command handler down (SQLite in WAL
 * mode on disk, model building, canvas drawing, PNG encoding, the bot's own
 * 250 ms request spacing). What is simulated: HoYoLAB latency (record API
 * ~83 ms median / ~130 ms p90 measured from production insert timestamps;
 * statistics API ~90 ms measured the same way), CDN image latency (150 ms),
 * hoyoapi's per-client 60 s response cache. Discord deferReply/editReply
 * (upload) is not included.
 */
import { copyFileSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createHash } from "node:crypto";
import os from "node:os";
import path from "node:path";
import Database from "better-sqlite3";

const BENCH_DIR = process.env.SIGNAL_BENCH_DIR || path.join(os.tmpdir(), "zzz-signal-bench");
mkdirSync(BENCH_DIR, { recursive: true });
process.env.ZZZ_GACHA_CATALOG = path.join(BENCH_DIR, "catalog.json");
const LABEL = process.env.BENCH_LABEL || "before";
const RUNS = Number(process.env.BENCH_RUNS || 5);
// Warm templates hold stats written by the code under test (the "after" code stores reuse fingerprints).
const TEMPLATE_TAG = process.env.BENCH_TEMPLATE_TAG || "";
const EVIDENCE = path.join(__dirname, "..");

let mockStore: any;
const mockKv = new Map<string, unknown>();
jest.mock("../../src/utilities/zzz/gachaArchive.js", () => ({
  ...jest.requireActual("../../src/utilities/zzz/gachaArchive.js"),
  getGachaArchiveStore: () => mockStore,
}));
jest.mock("../../src/index.js", () => ({
  client: { db: { get: async (key: string) => mockKv.get(key), set: async (key: string, value: unknown) => { mockKv.set(key, value); return value; } } },
}));
jest.mock("../../src/utilities/utilities.js", () => ({ getUserLang: async () => "tw", getUserZZZData: async () => null }));

import { GachaArchiveStore } from "../../src/utilities/zzz/gachaArchive.js";
import * as gachaSync from "../../src/utilities/zzz/gachaSync.js";
import * as sessionModule from "../../src/utilities/zzz/signalLogSession.js";
import * as renderer from "../../src/utilities/zzz/signalLogRenderer.js";
import * as catalog from "../../src/utilities/zzz/gachaSimulationCatalog.js";
import * as statSync from "../../src/utilities/zzz/gachaStatSync.js";
import { createCanvas } from "@napi-rs/canvas";
import { buildSignalLogMessage, createSignalLogSession, applySignalLogAction } from "../../src/utilities/zzz/signalLogView.js";
import { generatePulls, PERIODS, recordApi, statApi, type Pull } from "./fixture.js";

jest.setTimeout(30 * 60_000);

const OWNER = "100000000000000001";
const UID = "1300000001";
const REGION = "prod_gf_jp";
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

// ---- latency model -------------------------------------------------------
const RECORD_LATENCY = [70, 75, 80, 83, 85, 90, 100, 120, 135, 78, 82, 84];
let latencyAt = 0;
const recordLatency = () => RECORD_LATENCY[latencyAt++ % RECORD_LATENCY.length]!;
const STAT_LATENCY = 90;
const CDN_LATENCY = 150;

// ---- request log ---------------------------------------------------------
interface Call { host: string; endpoint: string; start: number; end: number; cached?: boolean }
let calls: Call[] = [];
let t0 = 0;
const now = () => performance.now() - t0;

/** hoyoapi HTTPRequest look-alike: shared params, md5 cache with 60 s TTL per client instance. */
class FakeRequest {
  private params: Record<string, unknown> = {};
  private cache = new Map<string, { until: number; value: unknown }>();
  constructor(private api: ReturnType<typeof recordApi>) {}
  setQueryParams(params: Record<string, unknown>) { this.params = { ...this.params, ...params }; return this; }
  setDs() { return this; }
  async send(url: string) {
    const params = this.params;
    const key = createHash("md5").update(JSON.stringify({ url, method: "GET", body: {}, params })).digest("hex");
    const endpoint = url.split("/").pop()!;
    const hit = this.cache.get(key);
    if (hit && hit.until > Date.now()) {
      calls.push({ host: "record", endpoint, start: now(), end: now(), cached: true });
      return hit.value;
    }
    const start = now();
    await sleep(recordLatency());
    const value = { response: { retcode: 0, message: "OK", data: this.api.handle(endpoint, params as any) } };
    calls.push({ host: "record", endpoint, start, end: now() });
    this.params = {};
    this.cache.set(key, { until: Date.now() + 60_000, value });
    return value;
  }
}

// ---- fetch stub: statistics API + CDN images (disk cached, fetched once for real) ----
let stats: ReturnType<typeof statApi> | null = null;
const realFetch = globalThis.fetch;
const CDN_DIR = path.join(BENCH_DIR, "cdn");
mkdirSync(CDN_DIR, { recursive: true });
globalThis.fetch = (async (input: any, init?: any) => {
  const url = String(input?.url ?? input);
  const start = now();
  if (url.includes("nap_gacha_record/api/zzz/")) {
    const parsed = new URL(url);
    const pathName = parsed.pathname.split("/").pop()!;
    await sleep(STAT_LATENCY);
    const data = stats!.handle(pathName, parsed.searchParams);
    calls.push({ host: "stats", endpoint: pathName, start, end: now() });
    return new Response(JSON.stringify({ retcode: 0, message: "OK", data }), { status: 200 });
  }
  if (/^https:\/\/(act-webstatic|upload-os-bbs|act-upload|fastcdn)\./.test(url)) {
    const file = path.join(CDN_DIR, createHash("sha1").update(url).digest("hex"));
    let body: Buffer | null = existsSync(file) ? readFileSync(file) : null;
    if (!body && !existsSync(file + ".404")) {
      const response = await realFetch(url, init);
      if (response.ok) { body = Buffer.from(await response.arrayBuffer()); writeFileSync(file, body); }
      else writeFileSync(file + ".404", "");
    } else {
      await sleep(CDN_LATENCY);
    }
    calls.push({ host: "cdn", endpoint: path.basename(new URL(url).pathname), start, end: now() });
    return body ? new Response(new Uint8Array(body), { status: 200 }) : new Response("", { status: 404 });
  }
  throw new Error(`unexpected network call ${url}`);
}) as typeof fetch;

// ---- phase spies ----------------------------------------------------------
type Span = { label: string; start: number; end: number };
let spans: Span[] = [];
let fixedArchivedAt: string | null = null;
function wrap(target: any, name: string, label = name, mutate?: (args: any[]) => void) {
  const original = target[name];
  if (typeof original !== "function") return;
  jest.spyOn(target, name).mockImplementation(function (this: any, ...args: any[]) {
    mutate?.(args);
    const start = now();
    const result = original.apply(this, args);
    if (result && typeof result.then === "function") {
      return result.finally(() => spans.push({ label, start, end: now() }));
    }
    spans.push({ label, start, end: now() });
    return result;
  });
}
wrap(gachaSync, "syncOfficialGachaArchive", "sync");
wrap(gachaSync, "archiveCalendarMetadata", "archiveCalendarMetadata");
wrap(sessionModule, "refreshOfficialStats", "stats");
wrap(statSync, "syncOfficialGachaStats", "statsInner");
wrap(sessionModule, "buildSignalLogModel", "model");
wrap(renderer, "renderSignalLogImage", "render", (args) => { if (fixedArchivedAt) args[0].archivedAt = fixedArchivedAt; });
wrap(catalog, "cacheSimulationCalendar", "cacheSimulationCalendar");
for (const method of ["classifyUnresolvedUpRecords", "classifyUnresolvedBannerRecords", "mergeRecords", "listTimeline", "upsertBanner", "upsertUpPeriod"]) {
  wrap(GachaArchiveStore.prototype, method, `db.${method}`);
}
const canvasProto = Object.getPrototypeOf(createCanvas(1, 1));
wrap(canvasProto, "toBuffer", "pngEncode");
wrap(canvasProto, "encode", "pngEncode");

// ---- archive templates ----------------------------------------------------
const BACKGROUND_USERS = Number(process.env.BENCH_BACKGROUND_USERS || 250);
function backgroundTemplate(): string {
  const file = path.join(BENCH_DIR, `background-${BACKGROUND_USERS}.sqlite`);
  if (existsSync(file)) return file;
  const store = new GachaArchiveStore(file);
  store.close();
  const db = new Database(file);
  db.pragma("journal_mode = WAL");
  const at = new Date().toISOString();
  const account = db.prepare("INSERT INTO archive_accounts (owner_id, uid, region, ever_linked, created_at, updated_at, weekly_enabled, sync_status, last_synced_at) VALUES (?, ?, ?, 1, ?, ?, 1, 'ok', ?)");
  const accountSource = db.prepare("INSERT INTO archive_account_sources VALUES (?, ?, 'official', ?, ?)");
  const record = db.prepare(`INSERT INTO gacha_records (owner_id, uid, source, source_rank, gacha_type, channel_category, banner_id, record_id, item_id, name, item_type, rarity, pulled_at, is_up, first_saved_at)
    VALUES (?, ?, 'official', 3, ?, ?, NULL, ?, ?, ?, ?, ?, ?, ?, ?)`);
  const source = db.prepare("INSERT INTO gacha_record_sources VALUES (?, ?, ?, 'official', NULL, ?)");
  db.transaction(() => {
    for (let user = 0; user < BACKGROUND_USERS; user++) {
      const owner = String(200000000000000000n + BigInt(user) * 7919n);
      const uid = String(1300100000 + user);
      account.run(owner, uid, REGION, at, at, at);
      accountSource.run(owner, uid, at, at);
      for (const pull of generatePulls("median", 1000 + user)) {
        const pulledAt = new Date(pull.ms).toISOString();
        record.run(owner, uid, pull.type, pull.category, pull.id, pull.itemId, pull.name, pull.itemType, pull.rarity, pulledAt,
          pull.rarity === "S" && pull.category !== "standard" ? (pull.isUp ? 1 : 0) : null, at);
        source.run(owner, uid, pull.id, at);
      }
    }
    const period = db.prepare(`INSERT OR IGNORE INTO gacha_up_periods VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`);
    for (const row of PERIODS) {
      period.run(row.region, row.period_id, row.channel_category, row.start_at, row.end_at, row.record_matchable, row.s_up_item_ids_json, row.s_up_complete, row.updated_at);
    }
  })();
  db.pragma("wal_checkpoint(TRUNCATE)");
  db.close();
  return file;
}

function zzzClient(pulls: Pull[]) {
  return {
    uid: Number(UID), region: REGION, lang: "zh-tw", cookie: "ltoken_v2=bench; ltuid_v2=1; ltmid_v2=bench",
    nickname: "Bench", record: { request: new FakeRequest(recordApi(pulls)) },
  };
}

function freshStore(template: string, name: string, prepare?: (db: Database.Database) => void): GachaArchiveStore {
  mockStore?.close?.();
  const file = path.join(BENCH_DIR, `${name}.sqlite`);
  for (const suffix of ["", "-wal", "-shm"]) rmSync(file + suffix, { force: true });
  copyFileSync(template, file);
  if (prepare) { const db = new Database(file); prepare(db); db.close(); }
  mockStore = new GachaArchiveStore(file);
  return mockStore;
}

/** Archive state after an earlier complete /signal run (records, boundaries, stats). */
async function warmTemplate(shape: "median" | "max"): Promise<string> {
  const file = path.join(BENCH_DIR, `warm-${shape}-${BACKGROUND_USERS}${TEMPLATE_TAG}.sqlite`);
  if (existsSync(file)) return file;
  const store = freshStore(backgroundTemplate(), `seed-${shape}`);
  const pulls = generatePulls(shape, 42);
  stats = statApi(pulls);
  const zzz = zzzClient(pulls);
  const saved = RECORD_LATENCY.slice();
  RECORD_LATENCY.splice(0, RECORD_LATENCY.length, 0);
  await gachaSync.syncOfficialGachaArchive({ zzz, ownerId: OWNER, pageDelayMs: 0 });
  await statSync.syncOfficialGachaStats({ client: require("../../src/utilities/zzz/gachaStatApi.js").createGachaStatClient(zzz), ownerId: OWNER, uid: UID, archive: store, delayMs: 0 });
  RECORD_LATENCY.splice(0, RECORD_LATENCY.length, ...saved);
  store.close();
  mockStore = null;
  const db = new Database(path.join(BENCH_DIR, `seed-${shape}.sqlite`));
  db.pragma("wal_checkpoint(TRUNCATE)");
  db.close();
  copyFileSync(path.join(BENCH_DIR, `seed-${shape}.sqlite`), file);
  return file;
}

interface RunResult {
  scenario: string; run: number; totalMs: number; createMs: number; buildMs: number;
  phases: Record<string, { ms: number; n: number; first: number; last: number }>;
  network: Record<string, number>; cachedCalls: number; pngBytes: number;
  views?: Record<string, number>;
}

function summarizePhases(): RunResult["phases"] {
  const out: RunResult["phases"] = {};
  for (const span of spans) {
    const entry = out[span.label] ??= { ms: 0, n: 0, first: span.start, last: span.end };
    entry.ms += span.end - span.start; entry.n++;
    entry.first = Math.min(entry.first, span.start); entry.last = Math.max(entry.last, span.end);
  }
  for (const value of Object.values(out)) { value.ms = Math.round(value.ms); value.first = Math.round(value.first); value.last = Math.round(value.last); }
  return out;
}

async function runCommand(scenario: string, template: string, pulls: Pull[], run: number, withViews: boolean, statAgeMs = 0): Promise<RunResult> {
  // statAgeMs > 0: the last statistics refresh happened that long ago (production: 6-24 h gaps are common).
  freshStore(template, `run-${scenario}`, statAgeMs ? (db) => {
    db.prepare("UPDATE official_stat_pools SET fetched_at = ?").run(new Date(Date.now() - statAgeMs).toISOString());
  } : undefined);
  stats = statApi(pulls);
  mockKv.clear();
  calls = []; spans = []; latencyAt = 0;
  const zzz = zzzClient(pulls);
  t0 = performance.now();
  const session = await createSignalLogSession({
    interaction: { user: { id: OWNER } } as any, ownerId: OWNER, accountIndex: 0, source: "official",
    zzz, uid: UID, playerName: "Bench", linked: true, region: REGION,
  });
  const created = now();
  const payload = await buildSignalLogMessage(session);
  const total = now();
  const image = (payload.files[0] as any).attachment as Buffer;
  const network: Record<string, number> = {};
  for (const call of calls) if (!call.cached) network[`${call.host}:${call.endpoint}`] = (network[`${call.host}:${call.endpoint}`] ?? 0) + 1;
  const result: RunResult = {
    scenario, run, totalMs: Math.round(total), createMs: Math.round(created), buildMs: Math.round(total - created),
    phases: summarizePhases(), network, cachedCalls: calls.filter((call) => call.cached).length, pngBytes: image.length,
  };
  if (withViews) {
    // View path: what a button click re-renders (no network; session already hydrated).
    result.views = {};
    const steps: Array<[string, string, string?]> = [
      ["wall", "glog-category:x", "character_up"], ["versions", "glog-view-versions:x"], ["cycles", "glog-view-cycles:x"], ["wall-next", "glog-page-next:x"],
      ["home", "glog-category:x", "__home__"],
    ];
    for (const [name, id, value] of steps) {
      applySignalLogAction(session, id, value);
      const start = performance.now();
      const view = await buildSignalLogMessage(session);
      result.views[name] = Math.round(performance.now() - start);
      if (run === 0) writeFileSync(path.join(EVIDENCE, `${LABEL}-${scenario}-${name}.png`), (view.files[0] as any).attachment);
    }
  }
  if (run === 0) writeFileSync(path.join(EVIDENCE, `${LABEL}-${scenario}-command.png`), image);
  return result;
}

const median = (values: number[]) => { const sorted = [...values].sort((l, r) => l - r); return sorted[Math.floor(sorted.length / 2)]!; };

describe("signal benchmark", () => {
  it("runs", async () => {
    fixedArchivedAt = "2026-12-11T00:00:00.000Z";
    const results: RunResult[] = [];
    const scenarios = (process.env.BENCH_SCENARIOS || "warm-median,warm-max,cold-median,cold-max").split(",");
    for (const scenario of scenarios) {
      // warm: 20 new character pulls since the last /signal (production warm runs saw 0-110 new);
      // idle: no new pulls; stale: 20 new pulls and the last statistics refresh was 7 h ago;
      // cold: first import into an archive that already holds 250 other users.
      const [kind, shape] = scenario.split("-") as ["warm" | "idle" | "stale" | "cold", "median" | "max"];
      const template = kind === "cold" ? backgroundTemplate() : await warmTemplate(shape);
      const pulls = generatePulls(shape, 42, kind === "warm" || kind === "stale" ? 20 : 0);
      const statAgeMs = kind === "stale" ? 7 * 3_600_000 : 0;
      const runs = kind === "cold" && shape === "max" ? Math.min(RUNS, 2) : RUNS;
      for (let run = 0; run < runs; run++) {
        const result = await runCommand(scenario, template, pulls, run, kind === "warm", statAgeMs);
        results.push(result);
        console.log(`${LABEL} ${scenario} #${run}: total ${result.totalMs} ms (create ${result.createMs}, build ${result.buildMs}) png ${result.pngBytes} B`);
      }
    }
    mockStore?.close?.();
    const summary: Record<string, any> = {};
    for (const scenario of scenarios) {
      const list = results.filter((result) => result.scenario === scenario);
      const phaseNames = [...new Set(list.flatMap((result) => Object.keys(result.phases)))];
      summary[scenario] = {
        runs: list.length,
        totalMs: { median: median(list.map((r) => r.totalMs)), min: Math.min(...list.map((r) => r.totalMs)), max: Math.max(...list.map((r) => r.totalMs)), first: list[0]!.totalMs },
        createMs: median(list.map((r) => r.createMs)), buildMs: median(list.map((r) => r.buildMs)),
        phasesMedianMs: Object.fromEntries(phaseNames.map((name) => [name, median(list.map((r) => r.phases[name]?.ms ?? 0))])),
        phaseWindows: list.at(-1)!.phases,
        network: list[0]!.network, cachedCalls: list[0]!.cachedCalls, pngBytes: list[0]!.pngBytes,
        views: list[0]!.views ? Object.fromEntries(Object.keys(list[0]!.views!).map((key) => [key, {
          first: list[0]!.views![key], medianWarm: median(list.slice(1).map((r) => r.views![key]!)),
        }])) : undefined,
      };
    }
    writeFileSync(path.join(EVIDENCE, `results-${LABEL}.json`), JSON.stringify({ label: LABEL, summary, results }, null, 2));
    console.log(JSON.stringify(summary, null, 2));
  });
});
