/**
 * /codes latency benchmark: main (4523a9c) vs this branch, same stubs.
 * Run: npx jest --roots "<rootDir>/bench" --testMatch "**\/*.bench.test.ts" --runInBand
 *
 * Real: the command handlers, the code-list cache, account/DB helpers (in-memory quick.db fake),
 * card rendering and PNG encoding. Simulated with fixed delays measured in production:
 *   Discord interaction ack (defer/reply) 300 ms   - telemetry floor of /account 285 ms, /setup 360 ms
 *   Discord editReply/followUp 200 ms, +200 ms when it uploads an image
 *   seria code list 400 ms                          - curl from the Mac, 3 samples 391-408 ms
 *   HoYoverse redeem exchange 300 ms                - DB spacing 3.45-3.6 s = edit + exchange + 3000 ms
 *   HoYoverse cookie refresh 120 ms                 - log/DB gaps 85-145 ms
 * The 3000 ms redeem-all gap is real time in both versions.
 */
import { execSync } from "node:child_process";
import { readFileSync, unlinkSync, writeFileSync } from "node:fs";
import path from "node:path";
import { createFakeDb, type FakeDb } from "../tests/helpers/fakeDb";

const LAT = { ack: 300, edit: 200, upload: 200, seria: 400, exchange: 300, cookie: 120 };
const BASE = "4523a9c";
const sleep = (ms: number) => new Promise(r => setTimeout(r, ms));
let mockDb: FakeDb;
let seriaCalls = 0;
const CODES = JSON.parse(readFileSync(path.join(__dirname, "seria-codes.json"), "utf8")).codes;

jest.mock("axios", () => ({ __esModule: true, default: { get: async (url: string) => {
  if (!String(url).includes("hoyo-codes.seria.moe")) throw new Error("unexpected " + url);
  seriaCalls++; await sleep(LAT.seria); return { data: { codes: CODES } };
} } }));
jest.mock("../src/index.js", () => ({ client: { get db() { return mockDb; }, cluster: { id: 1 } } }));
jest.mock("../src/utilities/core/config.js", () => ({ loadConfig: () => ({}), getConfig: () => ({}), getVerifyBaseUrl: () => "https://example.invalid" }));
jest.mock("../src/utilities/core/logger.js", () => ({ __esModule: true, default: class { info() {} error() {} warn() {} success() {} } }));
// RedeemStore needs the real SQLite driver; its per-UID lookups are index hits (~0 ms on the Mac).
jest.mock("../src/utilities/core/redeemEngine.js", () => ({ ...jest.requireActual("../src/utilities/core/redeemEngine.js"),
  recordedRedeemCodes: async (_db: any, uid: string) => (await mockDb.get<string[]>(`${uid}.redeemedCodes`)) || [], recordManualRedeem: () => {} }));

const files = {
  redeem: "src/commands/slash/zzz/redeem.bench-before.ts",
  utilities: "src/utilities/utilities.bench-before.ts",
};
beforeAll(() => {
  const show = (p: string) => execSync(`git show ${BASE}:${p}`, { encoding: "utf8", maxBuffer: 1 << 26 });
  writeFileSync(files.utilities, show("src/utilities/utilities.ts"));
  writeFileSync(files.redeem, show("src/commands/slash/zzz/redeem.ts").replace(/utilities\/utilities\.js"/g, 'utilities/utilities.bench-before.js"'));
});
afterAll(() => { for (const f of Object.values(files)) try { unlinkSync(f); } catch {} });

function load(version: "before" | "after"): { command: any; utilities: any } {
  let command: any, utilities: any;
  jest.isolateModules(() => {
    utilities = require(version === "before" ? "../src/utilities/utilities.bench-before" : "../src/utilities/utilities");
    command = require(version === "before" ? "../src/commands/slash/zzz/redeem.bench-before" : "../src/commands/slash/zzz/redeem").default;
  });
  return { command, utilities };
}

global.fetch = (async (url: any) => {
  const u = String(url);
  if (u.includes("webExchangeCdkeyRisk")) { await sleep(LAT.exchange); return { json: async () => ({ retcode: 0, message: "OK" }) }; }
  if (u.includes("fetch_cookie_accountinfo")) { await sleep(LAT.cookie); return { ok: true, json: async () => ({ code: 200, data: { cookie_info: { cookie_token: "t2", account_id: "1" } } }) }; }
  throw new Error("unexpected fetch " + u);
}) as any;

function interaction(subcommand: string, code?: string) {
  const t0 = performance.now();
  const marks: number[] = [];
  const mark = () => { marks.push(performance.now() - t0); };
  const i: any = { t0, marks, user: { id: "owner" }, locale: "zh-TW", deferred: false, replied: false,
    memberPermissions: { has: () => false },
    options: { getSubcommand: () => subcommand, getUser: () => null, getString: (k: string) => k === "code" ? code ?? null : null },
    async deferReply() { await sleep(LAT.ack); i.deferred = true; },
    async reply() { await sleep(LAT.ack); i.replied = true; mark(); },
    async editReply(p: any) { await sleep(LAT.edit + (p?.files?.length ? LAT.upload : 0)); mark(); },
    async followUp(p: any) { await sleep(LAT.edit + (p?.files?.length ? LAT.upload : 0)); mark(); },
  };
  return i;
}

function freshDb(cache?: "fresh") {
  mockDb = createFakeDb({ owner: { locale: "tw", account: [{ uid: "1300000001", nickname: "Bench", cookie: "ltuid_v2=1; ltoken_v2=a; cookie_token_v2=b; account_id_v2=1" }] } });
  if (cache) void mockDb.set("redeemCodesCacheV2", { data: CODES, timestamp: Date.now() - 60_000 });
}

async function run(version: "before" | "after", subcommand: string, opts: { cache: "cold" | "warm"; codes?: number; code?: string }) {
  // cold: no fresh copy anywhere (today's usual case on clusters 1-4);
  // warm: a copy under the TTL exists (in-process for main, shared DB for the branch).
  freshDb(opts.cache === "warm" && version === "after" ? "fresh" : undefined);
  const { command, utilities } = load(version);
  if (opts.cache === "warm" && version === "before") await utilities.getRedeemCodes(); // fill main's in-process cache
  if (opts.codes !== undefined) {
    // Only the first N public codes are unredeemed for this account.
    const all = CODES.map((c: any) => String(c.code).toUpperCase());
    await mockDb.set("1300000001", { redeemedCodes: all.slice(opts.codes) });
  }
  seriaCalls = 0;
  const i = interaction(subcommand, opts.code);
  const tr = (k: string) => k;
  await command.execute({} as any, i, [], tr, mockDb);
  const handler = performance.now() - i.t0;
  await sleep(600); // let unawaited replies and background work finish before reading marks
  return { handler, visible: Math.max(...i.marks), seria: seriaCalls };
}

const results: string[] = [];
async function scenario(name: string, subcommand: string, opts: any, n: number) {
  const out: Record<string, { handler: number[]; visible: number[] }> = {};
  for (const version of ["before", "after"] as const) {
    out[version] = { handler: [], visible: [] };
    for (let k = 0; k < n; k++) {
      const r = await run(version, subcommand, opts);
      out[version].handler.push(r.handler); out[version].visible.push(r.visible);
    }
  }
  const med = (a: number[]) => [...a].sort((x, y) => x - y)[a.length >> 1];
  const b = out.before, a = out.after;
  results.push(`${name.padEnd(28)} n=${n}  handler ${med(b.handler).toFixed(0)} -> ${med(a.handler).toFixed(0)} ms (${(med(b.handler) / med(a.handler)).toFixed(2)}x)`
    + `  visible ${med(b.visible).toFixed(0)} -> ${med(a.visible).toFixed(0)} ms (${(med(b.visible) / med(a.visible)).toFixed(2)}x)`);
}

jest.setTimeout(600_000);
// The branch's 60 s cache warmer would refill the "cold" database mid-run; the benchmark measures requests only.
const realSetInterval = global.setInterval;
(global as any).setInterval = (fn: any, ms: number, ...rest: any[]) => ms === 60_000 ? { unref() {} } : realSetInterval(fn, ms, ...rest);
test("codes benchmark", async () => {
  const runs = Number(process.env.BENCH_RUNS || 5);
  await scenario("list cold", "list", { cache: "cold" }, runs);
  await scenario("list warm", "list", { cache: "warm" }, runs);
  await scenario("redeem success cold", "redeem", { cache: "cold", code: "ZENLESSGIFT" }, runs);
  await scenario("redeem success warm", "redeem", { cache: "warm", code: "ZENLESSGIFT" }, runs);
  await scenario("redeemall 1 code warm", "redeemall", { cache: "warm", codes: 1 }, 3);
  await scenario("redeemall 3 codes warm", "redeemall", { cache: "warm", codes: 3 }, 2);
  await scenario("redeemall 7 codes warm", "redeemall", { cache: "warm", codes: 7 }, 2);
  console.log(results.join("\n"));
});
