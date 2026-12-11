import { RedeemEngine } from "../src/utilities/core/redeemEngine";

function database() {
  let sql: any;
  try { const SQLite = require("better-sqlite3"); sql = new SQLite(":memory:"); }
  catch {
    const { DatabaseSync } = require("node:sqlite"); sql = new DatabaseSync(":memory:");
    sql.transaction = (fn: any) => () => { sql.exec("BEGIN IMMEDIATE"); try { const value = fn(); sql.exec("COMMIT"); return value; } catch (e) { sql.exec("ROLLBACK"); throw e; } };
  }
  const values: any = { autoRedeem: { user: { channelId: "channel" } } };
  return { driver: { database: sql }, get: jest.fn(async (key: string) => values[key]), values };
}

describe("redeem queue summary log", () => {
  let engine: RedeemEngine;
  beforeEach(() => { jest.useFakeTimers(); jest.setSystemTime(1_000_000); });
  afterEach(() => { engine?.stop(); jest.useRealTimers(); });

  test("logs on count change or hourly, not when only the oldest timestamp moves", async () => {
    let clock = 1_000_000;
    const adapter: any = {
      db: database(), codes: jest.fn(async () => []), accounts: jest.fn(async () => []),
      exchange: jest.fn(async () => ({ retcode: 0 })), prepare: jest.fn(async () => null),
      authRecovered: jest.fn(async () => false), notify: jest.fn(async () => "sent"), log: jest.fn(),
    };
    engine = new RedeemEngine(adapter, () => clock);
    engine.store.seed("80001", "user", [{ code: "A" }]);
    engine.store.sql.prepare("UPDATE auto_redeem_v2 SET status='auth', updated_at=?").run(clock);
    const summaries = () => adapter.log.mock.calls.filter(([m]: [string]) => m.startsWith("兌換佇列:")).length;

    await engine.tick(false);
    expect(summaries()).toBe(1);

    clock += 60_000;
    engine.store.sql.prepare("UPDATE auto_redeem_v2 SET updated_at=?").run(clock);
    await engine.tick(false);
    expect(summaries()).toBe(1);

    clock += 3_600_000;
    await engine.tick(false);
    expect(summaries()).toBe(2);

    engine.store.seed("80002", "user", [{ code: "A" }]);
    engine.store.sql.prepare("UPDATE auto_redeem_v2 SET status='auth' WHERE uid='80002'").run();
    await engine.tick(false);
    expect(summaries()).toBe(3);
  });
});
