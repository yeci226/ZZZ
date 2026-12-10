import { RedeemPacer, accountPacer, REDEEM_COOLDOWN_MS, MAX_COOLDOWN_RETRIES } from "../src/utilities/zzz/redeemPacing";
import { REDEEM_POLICY, reserveRedeemSlot, redeemStore } from "../src/utilities/core/redeemEngine";
import { redeemAllSecondsLeft } from "../src/commands/slash/zzz/redeem";

jest.mock("../src/utilities/utilities.js", () => ({}));
jest.mock("../src/utilities/core/config.js", () => ({ loadConfig: () => ({}), getConfig: () => ({}), getVerifyBaseUrl: () => "https://example.invalid" }));
jest.mock("../src/index.js", () => ({ client: {} }));
jest.mock("../src/utilities/core/logger.js", () => ({ __esModule: true, default: class { info() {} error() {} } }));

function clock(start = 1_000_000) {
  let t = start;
  const sleeps: number[] = [];
  return { now: () => t, sleep: async (ms: number) => { sleeps.push(ms); t += ms; }, advance: (ms: number) => { t += ms; }, sleeps };
}
function database() {
  let sql: any;
  try { const SQLite = require("better-sqlite3"); sql = new SQLite(":memory:"); }
  catch {
    const { DatabaseSync } = require("node:sqlite"); sql = new DatabaseSync(":memory:");
    sql.transaction = (fn: any) => () => { sql.exec("BEGIN IMMEDIATE"); try { const value = fn(); sql.exec("COMMIT"); return value; } catch (e) { sql.exec("ROLLBACK"); throw e; } };
  }
  return { driver: { database: sql } };
}

test("spaces counted replies one window apart, measured from each reply", async () => {
  const c = clock();
  const pacer = new RedeemPacer(c);
  const sent: number[] = [];
  const send = async () => { sent.push(c.now()); c.advance(300); return { retcode: 0 }; };
  await pacer.run(send); await pacer.run(send); await pacer.run(send);
  expect(sent[0]).toBe(1_000_000); // the first exchange does not wait
  expect(sent[1] - (sent[0] + 300)).toBe(REDEEM_COOLDOWN_MS);
  expect(sent[2] - (sent[1] + 300)).toBe(REDEEM_COOLDOWN_MS);
});

test("already-redeemed and invalid replies count; -2016 and auth failures do not", async () => {
  for (const [retcode, counted] of [[-2017, true], [-2001, true], [-1073, true], [-100, false], [-1071, false]] as const) {
    const c = clock();
    const pacer = new RedeemPacer(c);
    await pacer.run(async () => ({ retcode }));
    const sent: number[] = [];
    await pacer.run(async () => { sent.push(c.now()); return { retcode: 0 }; });
    expect([retcode, sent[0] - 1_000_000]).toEqual([retcode, counted ? REDEEM_COOLDOWN_MS : 0]);
  }
});

test("-2016 waits a full window and retries the same code; only the final reply is returned", async () => {
  const c = clock();
  const pacer = new RedeemPacer(c);
  const replies = [{ retcode: -2016 }, { retcode: 0 }];
  const sent: number[] = [];
  const reply = await pacer.run(async () => { sent.push(c.now()); return replies.shift()!; });
  expect(reply).toEqual({ retcode: 0 });
  expect(sent).toEqual([1_000_000, 1_000_000 + REDEEM_COOLDOWN_MS]);
});

test("retries stop after the cap and return the last -2016", async () => {
  const c = clock();
  const pacer = new RedeemPacer(c);
  const send = jest.fn(async () => ({ retcode: -2016 }));
  expect(await pacer.run(send)).toEqual({ retcode: -2016 });
  expect(send).toHaveBeenCalledTimes(1 + MAX_COOLDOWN_RETRIES);
});

test("a thrown send counts as a window and is rethrown without retry", async () => {
  const c = clock();
  const pacer = new RedeemPacer(c);
  const send = jest.fn(async () => { throw new Error("network"); });
  await expect(pacer.run(send)).rejects.toThrow("network");
  expect(send).toHaveBeenCalledTimes(1);
  const sent: number[] = [];
  await pacer.run(async () => { sent.push(c.now()); return { retcode: 0 }; });
  expect(sent[0] - 1_000_000).toBe(REDEEM_COOLDOWN_MS);
});

test("honours a shared window up to one engine gap and ignores retry backoffs beyond it", async () => {
  const near = clock();
  await new RedeemPacer({ ...near, sharedNextAt: () => 1_000_000 + 4000 }).run(async () => ({ retcode: 0 }));
  expect(near.sleeps).toEqual([4000]);
  const far = clock();
  await new RedeemPacer({ ...far, sharedNextAt: () => 1_000_000 + REDEEM_POLICY.accountGap + 1 }).run(async () => ({ retcode: 0 }));
  expect(far.sleeps).toEqual([]);
});

test("manual window is written to auto_redeem_accounts, the engine slot waits for it, and engine values are never lowered", async () => {
  const db = database();
  const store = redeemStore(db);
  const c = clock(Date.now());
  const pacer = accountPacer(db, "1300000001", { now: c.now, sleep: c.sleep });
  await pacer.run(async () => ({ retcode: 0 }));
  expect(store.sql.prepare("SELECT next_at FROM auto_redeem_accounts WHERE uid=?").get("1300000001").next_at).toBe(c.now() + REDEEM_COOLDOWN_MS);
  expect(reserveRedeemSlot(store, "1300000001", c.now() + 1000)).toBe(false);
  // An engine reservation (now + accountGap) is respected by the next manual exchange and not shortened by it.
  const engineAt = c.now() + REDEEM_COOLDOWN_MS + 1;
  expect(reserveRedeemSlot(store, "1300000001", engineAt)).toBe(true);
  c.advance(engineAt - c.now()); // the engine has just reserved its slot
  const sent: number[] = [];
  await accountPacer(db, "1300000001", { now: c.now, sleep: c.sleep }).run(async () => { sent.push(c.now()); return { retcode: -100 }; });
  expect(sent[0]).toBe(engineAt + REDEEM_POLICY.accountGap);
  expect(store.sql.prepare("SELECT next_at FROM auto_redeem_accounts WHERE uid=?").get("1300000001").next_at).toBe(engineAt + REDEEM_POLICY.accountGap);
});

test("progress estimate follows the cooldown window", () => {
  expect(redeemAllSecondsLeft(1, 0)).toBe(1);
  expect(redeemAllSecondsLeft(7, 0)).toBe(Math.ceil((6 * REDEEM_COOLDOWN_MS + 1000) / 1000));
  expect(redeemAllSecondsLeft(7, 6)).toBe(Math.ceil((REDEEM_COOLDOWN_MS + 1000) / 1000));
});
