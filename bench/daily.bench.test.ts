/**
 * /daily latency benchmark: base (perf/2026-12-int, 9fee35b) vs this branch, same stubs.
 * Run: BENCH_WALLPAPER=<a 3840x2160 wallpaper .img> npx jest --roots "<rootDir>/bench" \
 *        --testMatch "**\/daily.bench.test.ts" --runInBand
 * Env: BENCH_RUNS (default 8), BENCH_OUT (JSON results file), BENCH_DIR (scratch dir),
 *      BENCH_VARIANTS (default before,after,jpeg; "jpeg" is a what-if: this branch with the
 *      card encoded as JPEG quality 92, not shipped), BENCH_BASE_DIR (base files, no git).
 *
 * Real: the command handler, account store (in-memory quick.db fake), today's-wallpaper lookup
 * (SQLite lease + file validation), the hoyoapi SDK with its per-client 60 s cache and retry
 * logic, card drawing and image encoding.
 * Simulated below the SDK (https.request is replaced), with fixed latencies:
 *   HoYoLAB info 110 / home (reward table) 110 / sign POST 200 ms
 *     curl from the Mac to the same endpoints without a cookie: 75-120 ms each (new TLS each
 *     time, as the SDK does); the authenticated record API measured ~83 ms median in wave 1.
 *   Reward icon CDN 170 ms per new download (curl from the Mac: 170 ms first, 34 ms reused).
 *   Discord deferReply / initial reply 420 ms, editReply 360 ms + 1340 ms per MB attached.
 *     Calibrated so the base code reproduces production telemetry: already-signed calls cluster
 *     at ~1.0 s (420 + 110 + 110 + 360), claim calls at ~3.4 s; the per-MB term is the residual
 *     by subtraction (raw Mac upload is ~4 MB/s; Discord processing of the attachment and the
 *     authenticated POST cannot be separated with the data available).
 */
import { EventEmitter } from "node:events";
import { execSync } from "node:child_process";
import { copyFileSync, mkdirSync, readFileSync, unlinkSync, writeFileSync } from "node:fs";
import { PassThrough } from "node:stream";
import { createHash } from "node:crypto";
import os from "node:os";
import path from "node:path";
import { createFakeDb, type FakeDb } from "../tests/helpers/fakeDb";

const LAT = { info: 110, home: 110, sign: 200, icon: 170, ack: 420, edit: 360, perMB: 1340 };
const BASE = "9fee35b";
const RUNS = Number(process.env.BENCH_RUNS || 8);
const ROOT = path.join(__dirname, "..");
const DIR = process.env.BENCH_DIR || path.join(os.tmpdir(), "zzz-daily-bench");
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

let mockDb: FakeDb;
jest.mock("../src/index.js", () => ({ client: { get db() { return mockDb; }, cluster: { id: 1 } } }));
jest.mock("../src/utilities/core/config.js", () => ({ loadConfig: () => ({}), getConfig: () => ({}), getVerifyBaseUrl: () => "https://example.invalid" }));
jest.mock("../src/utilities/core/logger.js", () => ({ __esModule: true, default: class { info() {} error() {} warn() {} success() {} command() {} } }));

// ---- event log ---------------------------------------------------------------------------
let t0 = 0;
let events: string[] = [];
const mark = (e: string) => events.push(`${e}@${Math.round(performance.now() - t0)}`);

// ---- reward icon CDN (axios) -------------------------------------------------------------
const ICON = readFileSync(path.join(ROOT, "src/assets/images/None.png"));
let iconRequests = 0;
jest.mock("axios", () => {
  const get = async (url: string) => {
    if (!/act-webstatic\.hoyoverse\.com/.test(String(url))) throw new Error("unexpected " + url);
    iconRequests++;
    mark("icon>");
    await sleep(LAT.icon);
    mark("icon<");
    return { data: ICON.buffer.slice(ICON.byteOffset, ICON.byteOffset + ICON.byteLength) };
  };
  return { __esModule: true, default: { get, create: () => ({ get }) }, get };
});

// ---- HoYoLAB below the SDK ---------------------------------------------------------------
const MONTH = Number(new Date(Date.now() + 8 * 3600_000).toISOString().slice(5, 7));
const TODAY = new Date(Date.now() + 8 * 3600_000).toISOString().slice(0, 10);
const DAY = Number(TODAY.slice(8, 10));
const awards = Array.from({ length: 31 }, (_, i) => ({
  icon: `https://act-webstatic.hoyoverse.com/event-static/bench/icon-${i % 6}.png`,
  name: ["正式調查員紀錄", "變頻音擎電源", "丁尼", "晶質鍍劑", "菲林", "邦布演算法模組"][i % 6],
  cnt: [2, 3, 3000, 2, 20, 1][i % 6],
}));
const server = { signed: false, total: DAY - 1, calls: [] as string[] };
function route(url: URL, method: string) {
  const p = url.pathname;
  server.calls.push(`${method} ${p.split("/").pop()}`);
  if (p.endsWith("/info"))
    return { lat: LAT.info, body: { retcode: 0, message: "OK", data: { total_sign_day: server.total, today: TODAY, is_sign: server.signed, is_sub: false, region: "", sign_cnt_missed: 0, short_sign_day: 0, send_first: false } } };
  if (p.endsWith("/home"))
    return { lat: LAT.home, body: { retcode: 0, message: "OK", data: { month: MONTH, awards, biz: "nap", resign: false, short_extra_award: { has_extra_award: false } } } };
  if (p.endsWith("/sign") && method === "POST") {
    if (server.signed) return { lat: LAT.sign, body: { retcode: -5003, message: "已簽到", data: null } };
    server.signed = true;
    server.total += 1;
    return { lat: LAT.sign, body: { retcode: 0, message: "OK", data: { code: "ok", risk_code: 0, gt: "", challenge: "", success: 0, is_risk: false } } };
  }
  throw new Error("unstubbed " + url);
}
const https = require("https");
https.request = (target: URL | string, options: any, callback: (res: any) => void) => {
  const url = new URL(String(target));
  const req: any = new EventEmitter();
  req.write = () => {};
  req.destroy = () => {};
  req.end = () => {
    const { lat, body } = route(url, options.method || "GET");
    const tag = `${options.method || "GET"} ${url.pathname.split("/").pop()}`;
    mark(`${tag}>`);
    setTimeout(() => {
      mark(`${tag}<`);
      const res: any = new PassThrough();
      res.statusCode = 200;
      res.headers = { "content-type": "application/json" };
      res.complete = true;
      callback(res);
      res.end(Buffer.from(JSON.stringify(body)));
    }, lat);
  };
  return req;
};

// ---- Discord interaction -----------------------------------------------------------------
function attachmentBytes(payload: any) {
  return (payload?.files || []).reduce((sum: number, f: any) => sum + (f.attachment?.length || 0), 0);
}
function interaction(userId: string) {
  const i: any = {
    id: "1", user: { id: userId }, locale: "zh-TW", createdTimestamp: Date.now(),
    deferred: false, replied: false, ephemeral: true, commandName: "daily",
    options: { getUser: () => null, getString: () => null },
    deferReply: async () => { mark("defer>"); await sleep(LAT.ack); i.deferred = true; mark("defer<"); },
    reply: async (p: any) => { if (i.deferred || i.replied) throw new Error("already acknowledged"); mark("reply>"); await sleep(LAT.ack + (LAT.perMB * attachmentBytes(p)) / 2 ** 20); i.replied = true; mark("reply<"); i.last = p; },
    editReply: async (p: any) => { if (!i.deferred) throw new Error("editReply before defer"); const bytes = attachmentBytes(p); mark(`edit>${bytes ? `(${Math.round(bytes / 1024)}KB)` : ""}`); await sleep(LAT.edit + (LAT.perMB * bytes) / 2 ** 20); mark("edit<"); i.last = p; },
    followUp: async () => { throw new Error("unexpected followUp"); },
  };
  return i;
}

// ---- variants ----------------------------------------------------------------------------
// Both variants are copied with the same edits: ts-jest compiles to CommonJS, where the card's
// `import.meta.url` does not exist, so the copies use CommonJS's own __dirname instead.
const copies: string[] = [];
const results: any[] = [];
let cwd = "";
beforeAll(() => {
  // BENCH_BASE_DIR: the base files exported beforehand, for a copy of the tree without git.
  const show = (p: string) => process.env.BENCH_BASE_DIR
    ? readFileSync(path.join(process.env.BENCH_BASE_DIR, path.basename(p)), "utf8")
    : execSync(`git show ${BASE}:${p}`, { cwd: ROOT, encoding: "utf8", maxBuffer: 1 << 26 });
  const current = (p: string) => readFileSync(path.join(ROOT, p), "utf8");
  // "jpeg" is a what-if, not shipped: the branch with the card encoded as JPEG quality 92.
  const jpeg = (p: string) => current(p).replace('canvas.encode("webp", 100)', 'canvas.encode("jpeg", 92)');
  for (const [variant, read] of [["before", show], ["after", current], ["jpeg", jpeg]] as const) {
    const out = (p: string) => p.replace(/\.ts$/, `.bench-${variant}.ts`);
    const card = read("src/utilities/canvas/dailyCard.ts").replace(
      /const __filename = fileURLToPath\(import\.meta\.url\);\r?\nconst __dirname = dirname\(__filename\);/,
      "",
    );
    if (card.includes("import.meta")) throw new Error("card copy still uses import.meta");
    if (variant === "jpeg" && !card.includes("jpeg")) throw new Error("jpeg what-if did not apply");
    const files: Record<string, string> = {
      "src/utilities/core/dailyRewards.ts": read("src/utilities/core/dailyRewards.ts"),
      "src/utilities/canvas/dailyCard.ts": card,
      "src/commands/slash/zzz/daily.ts": read("src/commands/slash/zzz/daily.ts")
        .replace('utilities/core/dailyRewards.js"', `utilities/core/dailyRewards.bench-${variant}.js"`)
        .replace('utilities/canvas/dailyCard.js"', `utilities/canvas/dailyCard.bench-${variant}.js"`),
    };
    for (const [p, text] of Object.entries(files)) {
      writeFileSync(path.join(ROOT, out(p)), text);
      copies.push(path.join(ROOT, out(p)));
    }
  }
  // Today's wallpaper as another cluster left it: selected in the DB, file on disk.
  const wallpaper = process.env.BENCH_WALLPAPER;
  if (!wallpaper) throw new Error("set BENCH_WALLPAPER to a wallpaper image");
  const url = "https://upload-os-bbs.hoyolab.com/bench/wallpaper.jpg";
  mkdirSync(path.join(DIR, "cache", "wallpapers"), { recursive: true });
  copyFileSync(wallpaper, path.join(DIR, "cache", "wallpapers", `wp_${TODAY}_${createHash("sha256").update(url).digest("hex")}.img`));
  (global as any).__wallpaperSelection = { date: TODAY, url };
  cwd = process.cwd();
  process.chdir(DIR); // the wallpaper manager keeps its cache under process.cwd()
});
afterAll(() => {
  process.chdir(cwd);
  for (const f of copies) try { unlinkSync(f); } catch {}
  if (process.env.BENCH_OUT) writeFileSync(process.env.BENCH_OUT, JSON.stringify(results, null, 1));
});

async function freshDb(userId: string) {
  mockDb = createFakeDb({
    zzz: { wallpaperToday: (global as any).__wallpaperSelection },
    [userId]: { locale: "tw", account: [{ uid: "1300123456", nickname: "Proxy", cookie: "ltoken_v2=v2_bench; ltuid_v2=123456789; cookie_token_v2=v2_bench; account_id_v2=123456789; account_mid_v2=bench" }] },
  });
}

const VARIANTS = (process.env.BENCH_VARIANTS || "before,after,jpeg").split(",");
function loadVariant(variant: string) {
  let mod: any;
  jest.isolateModules(() => {
    mod = require(`../src/commands/slash/zzz/daily.bench-${variant}`).default;
  });
  return mod;
}

async function runOnce(command: any, variant: string, scenario: string, state: string, n: number) {
  const userId = `10000000000000${String(n).padStart(4, "0")}`;
  await freshDb(userId);
  server.signed = scenario === "signed";
  server.total = DAY - (server.signed ? 0 : 1);
  server.calls = [];
  iconRequests = 0;
  events = [];
  const i = interaction(userId);
  const tr = (key: string) => key;
  t0 = performance.now();
  try {
    await command.execute({}, i, [], tr, mockDb, {});
  } catch (error: any) {
    writeFileSync(path.join(DIR, "error.txt"), `[bench] ${variant} ${scenario} threw: ${error?.stack || error}\n${events.join(" ")}`);
    throw new Error(String(error?.message || error));
  }
  const total = Math.round(performance.now() - t0);
  const kind = i.last?.files?.length ? `file:${Math.round(attachmentBytes(i.last) / 1024)}KB` : i.last?.embeds?.length ? `embed:${i.last.embeds[0].data.title}` : "other";
  // Let fire-and-forget work settle so it does not bleed into the next run.
  await sleep(400);
  const row = { variant, scenario, state, total, reply: kind, hoyolab: server.calls.join(","), iconRequests, events: events.join(" ") };
  results.push(row);
  return row;
}

function median(xs: number[]) { const s = [...xs].sort((a, b) => a - b); return s[Math.floor(s.length / 2)]; }

test("daily latency", async () => {
  try {
    await bench();
  } catch (error: any) {
    writeFileSync(path.join(DIR, "error.txt"), `${error?.stack || JSON.stringify(error)}`);
    throw error;
  }
}, 30 * 60_000);

async function bench() {
  for (const scenario of ["signed", "claim"]) {
    for (const state of ["cold", "warm"]) {
      for (let r = 0; r < RUNS; r++) {
        for (const variant of VARIANTS) {
          // cold: first /daily on this cluster today (fresh module state, fonts warm).
          // warm: the cluster served another /daily a moment ago (same module state).
          const command = loadVariant(variant);
          // One untimed run warms the code paths. cold: an already-signed run, so no card cache
          // is filled; warm: a claim, so wallpaper / icon caches hold what a previous user left.
          await runOnce(command, variant, state === "cold" ? "signed" : "claim", state, 9000 + r);
          results.pop();
          await runOnce(command, variant, scenario, state, r);
        }
      }
    }
  }
  const table: string[] = [];
  for (const scenario of ["signed", "claim"]) for (const state of ["cold", "warm"]) for (const variant of VARIANTS) {
    const rows = results.filter((x) => x.variant === variant && x.scenario === scenario && x.state === state);
    table.push(`${scenario.padEnd(6)} ${state} ${variant.padEnd(6)} median ${median(rows.map((x) => x.total))} ms  min ${Math.min(...rows.map((x) => x.total))}  max ${Math.max(...rows.map((x) => x.total))}  n=${rows.length}  ${rows[0].reply}  [${rows[0].hoyolab}] icons=${rows[0].iconRequests}\n    ${rows[0].events}`);
  }
  console.log(table.join("\n"));
  writeFileSync(path.join(DIR, "table.txt"), table.join("\n"));
}
