import Database from "better-sqlite3";
import { isConnectionError } from "../src/utilities/core/connectionError.js";
import { MimoApiError } from "../src/utilities/mimo/api.js";
import { MimoEngine, type MimoAdapter } from "../src/utilities/mimo/engine.js";
import { failureOf } from "../src/utilities/mimo/failure.js";
import {
  buildMimoNoticeCard,
  failureLine,
  noticeFacts
} from "../src/utilities/mimo/noticeCard.js";
import { MimoStore, defaultMimoConfig } from "../src/utilities/mimo/store.js";
import { locales } from "../src/utilities/settings/presentation.js";

describe("isConnectionError", () => {
  test.each([
    new Error("Daily request timed out"),
    new Error("Request timeout after 15000ms"),
    new Error("read ECONNRESET"),
    Object.assign(new Error("connect"), { code: "ETIMEDOUT" }),
    Object.assign(new Error("self-signed certificate"), {
      code: "DEPTH_ZERO_SELF_SIGNED_CERT"
    }),
    new TypeError("fetch failed", { cause: { code: "ENOTFOUND" } }),
    "Request timed out after 10000ms"
  ])("recognises %s", error => expect(isConnectionError(error)).toBe(true));
  test.each([
    Object.assign(new Error("Request timed out"), { code: 10035 }),
    Object.assign(new Error("Please login"), { code: -100 }),
    new Error("Daily claim failed (Code: -1)"),
    undefined,
    null
  ])("leaves %s alone", error => expect(isConnectionError(error)).toBe(false));
});

function run(gameError: unknown) {
  const sql = new Database(":memory:"),
    store = new MimoStore(sql),
    now = Date.UTC(2026, 11, 23, 9, 32);
  const config = {
    ...defaultMimoConfig("u", "h", "1300000001"),
    enabled: true,
    points: 35
  };
  store.putConfig(config);
  const adapter = {
    account: async () => ({
      cookie: "not-a-real-cookie",
      nickname: "test",
      uid: config.uid
    }),
    api: () => ({ game: jest.fn().mockRejectedValue(gameError) }),
    refresh: async () => false,
    redeem: jest.fn(),
    locale: async () => "tw",
    notify: jest.fn(async () => {})
  } as unknown as MimoAdapter;
  return {
    sql,
    store,
    now,
    kind: config.order[0],
    adapter,
    engine: new MimoEngine(store, adapter, () => now)
  };
}

describe("Mimo failure results", () => {
  beforeEach(() => jest.spyOn(console, "warn").mockImplementation(() => {}));
  afterEach(() => jest.restoreAllMocks());

  test.each([
    [new MimoApiError("network"), { kind: "connection" }],
    [new MimoApiError("network", 503), { kind: "connection" }],
    [new MimoApiError("network", 404), { kind: "other", code: 404 }],
    [new MimoApiError("rejected", -500001), { kind: "other", code: -500001 }]
  ])("%s is stored with its cause and the retry time", async (error, expected) => {
    const e = run(error);
    await e.engine.tick();
    const [stored] = e.store.results("h");
    expect(stored.payload.failure).toEqual({
      ...expected,
      retryAt: e.now + 3600000
    });
    expect(stored.payload.accounts[0]).toMatchObject({
      uid: "1300000001",
      nickname: "test"
    });
    e.sql.close();
  });
  test("an expired login has no retry time, because the subscription stops", async () => {
    const e = run(new MimoApiError("auth"));
    await e.engine.tick();
    expect(e.store.results("h")[0].payload.failure).toEqual({ kind: "auth" });
    e.sql.close();
  });
  test("a purchase that times out is unconfirmed, not a run that spent nothing", async () => {
    const e = run(new MimoApiError("network"));
    const offer = { award_id: 1, name: "x", icon: "", cost: 30, stock: 9, status: 1, user_count: 0, kind: e.kind, reward: { name: "x", kind: e.kind, quantity: 1 } };
    (e.adapter as any).api = () => ({
      game: async () => ({ game_id: 1, version_id: 1, point: 35, start_time: "0", end_time: "9999999999" }),
      tasks: async () => [],
      history: async () => [],
      shop: async () => [offer],
      buy: async () => { throw new MimoApiError("network"); }
    });
    await e.engine.tick();
    expect(e.store.results("h")[0].payload.failure.kind).toBe("uncertain");
    e.sql.close();
  });
  test("results saved before the cause was recorded still get a notice", () => {
    expect(failureOf({ reason: "redeemFailed", payload: {} })).toEqual({
      kind: "other"
    });
    expect(failureOf({ reason: "waiting", payload: {} })).toBeUndefined();
    expect(failureOf({ payload: {} })).toBeUndefined();
  });
});

describe("Mimo notice card", () => {
  const payload = {
    accounts: [{ nickname: "test", uid: "1300000001", codes: [] }],
    source: "mimo" as const,
    at: Date.UTC(2026, 11, 23, 9, 32),
    points: { earned: 0, spent: 0, remaining: 35 }
  };
  const retryAt = Date.UTC(2026, 11, 23, 10, 32);
  test("lists only facts that carry information", () => {
    const facts = noticeFacts(
      { ...payload, locale: "tw" },
      { kind: "connection", retryAt }
    );
    expect(facts.map(f => f.value)).toEqual(["35", "0", "18:32"]);
  });
  test("does not claim nothing was spent while a purchase is unconfirmed", () => {
    const facts = noticeFacts(
      { ...payload, locale: "tw" },
      { kind: "uncertain", retryAt }
    );
    expect(facts.map(f => f.value)).toEqual(["35", "18:32"]);
  });
  test("a connection problem never asks for a new login", () => {
    expect(failureLine("tw", { kind: "connection" })).toBe(
      "兌換失敗：連不上 HoYoLAB"
    );
    expect(failureLine("tw", { kind: "other", code: 429 })).toBe(
      "兌換失敗：HoYoLAB 回傳錯誤 (429)"
    );
  });
  test("an error without a code is not blamed on HoYoLAB", () => {
    expect(failureLine("tw", { kind: "other" })).toBe(
      "兌換失敗：執行時發生錯誤"
    );
  });
  test.each(locales.flatMap(l => (["connection", "other", "auth", "uncertain"] as const).map(kind => [l, kind] as const)))(
    "renders in %s for %s",
    async (locale, kind) => {
      const image = await buildMimoNoticeCard(
        { ...payload, locale },
        { kind, retryAt }
      );
      expect(image.subarray(1, 4).toString()).toBe("PNG");
    }
  );
});
