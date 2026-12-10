const mockCards = jest.fn(async () => [Buffer.from("png")]);
jest.mock("../src/utilities/utilities.js", () => ({
  getUserLang: jest.fn(async () => "tw"), getRedeemCodes: jest.fn(async () => []), peekRedeemCodes: jest.fn(async () => null),
  getUserUid: jest.fn(async () => "130000001"), getUserCookie: jest.fn(async () => "cookie"),
  updateCookie: jest.fn(async () => ({})), getRandomColor: () => "#ffffff", failedReply: jest.fn(),
}));
jest.mock("../src/utilities/accountStore.js", () => ({ getLegacyAccountAtIndex: jest.fn(async () => ({ uid: "130000001", cookie: "cookie", nickname: "Test" })) }));
jest.mock("../src/utilities/accountAccess.js", () => ({ blockExpiredAccount: jest.fn(async () => false), inspectAccountAccess: jest.fn(async () => ({ status: "ready" })) }));
jest.mock("../src/utilities/core/logger.js", () => ({ __esModule: true, default: class { info() {} error() {} } }));
jest.mock("../src/utilities/core/redeemEngine.js", () => ({ ...jest.requireActual("../src/utilities/core/redeemEngine.js"), recordedRedeemCodes: jest.fn(async () => []), recordManualRedeem: jest.fn() }));
jest.mock("../src/utilities/canvas/redeemCard.js", () => ({ buildZZZRedeemCards: (...args: any[]) => (mockCards as any)(...args), redeemSummaryText: () => "ok" }));
import { EmbedBuilder } from "discord.js";
import redeem from "../src/commands/slash/zzz/redeem.js";
import { REDEEM_COOLDOWN_MS as REDEEM_ALL_GAP_MS } from "../src/utilities/zzz/redeemPacing.js";
import { getRedeemCodes, peekRedeemCodes, updateCookie } from "../src/utilities/utilities.js";
import { blockExpiredAccount, inspectAccountAccess } from "../src/utilities/accountAccess.js";

function deferred() { let resolve!: () => void; const promise = new Promise<void>(r => { resolve = r; }); return { promise, resolve }; }
function interaction(subcommand: string, ack: Promise<void> = Promise.resolve()): any {
  const log: string[] = [];
  return { log, user: { id: "owner" }, locale: "zh-TW",
    options: { getSubcommand: () => subcommand, getUser: () => null, getString: (key: string) => key === "code" ? "EXAMPLE" : null },
    deferReply: jest.fn(() => { log.push("defer"); return ack.then(() => { log.push("acked"); }); }),
    editReply: jest.fn(async () => { log.push("edit"); }), followUp: jest.fn(), reply: jest.fn(async () => { log.push("reply"); }) };
}
beforeEach(() => {
  jest.clearAllMocks();
  (EmbedBuilder.prototype as any).setConfig = function(color: string) { return this.setColor(color); };
});

test("list answers in one call when the code list is cached", async () => {
  jest.mocked(peekRedeemCodes).mockResolvedValueOnce([{ code: "A" }, { code: "B" }]);
  const i = interaction("list");
  await redeem.execute({} as any, i, [], (key: string) => key, {} as any);
  expect(i.deferReply).not.toHaveBeenCalled();
  expect(getRedeemCodes).not.toHaveBeenCalled();
  expect(i.reply).toHaveBeenCalledTimes(1);
  const message = i.reply.mock.calls[0][0];
  expect(message.flags).toBe(64);
  expect(message.embeds[0].data.description).toBe("0. A redeem_NoRedeem\n1. B redeem_NoRedeem");
  expect(message.content).toContain("/setup");
});

test("list defers and fetches together when the cache is cold", async () => {
  const ack = deferred();
  jest.mocked(getRedeemCodes).mockResolvedValueOnce([{ code: "A" }] as any);
  const i = interaction("list", ack.promise);
  const work = redeem.execute({} as any, i, [], (key: string) => key, {} as any);
  await new Promise(r => setImmediate(r));
  expect(i.deferReply).toHaveBeenCalledWith({ flags: 64 });
  expect(getRedeemCodes).toHaveBeenCalledTimes(1); // started before the ack resolved
  expect(i.editReply).not.toHaveBeenCalled();
  ack.resolve(); await work;
  expect(i.reply).not.toHaveBeenCalled();
  expect(i.editReply.mock.calls[0][0].embeds[0].data.description).toBe("0. A redeem_NoRedeem");
});

test("redeem exchanges while the ack is in flight and edits only after it", async () => {
  const ack = deferred();
  const fetcher = jest.spyOn(global, "fetch").mockResolvedValue({ json: async () => ({ retcode: 0, message: "OK" }) } as Response);
  try {
    const i = interaction("redeem", ack.promise);
    const work = redeem.execute({} as any, i, [], (key: string) => key, {} as any);
    await new Promise(r => setImmediate(r));
    expect(fetcher).toHaveBeenCalledTimes(1);
    expect(i.editReply).not.toHaveBeenCalled();
    ack.resolve(); await work;
    expect(i.log).toEqual(["defer", "acked", "edit"]);
    expect(updateCookie).toHaveBeenCalledWith("owner", 0, "cookie", "redeem");
  } finally { fetcher.mockRestore(); }
});

test("redeem with expired credentials answers only after the ack and never exchanges", async () => {
  const ack = deferred();
  jest.mocked(inspectAccountAccess).mockResolvedValueOnce({ status: "expired", account: null });
  jest.mocked(blockExpiredAccount).mockImplementationOnce(async (i: any) => { i.log.push("expired"); return true; });
  const fetcher = jest.spyOn(global, "fetch");
  try {
    const i = interaction("redeem", ack.promise);
    const work = redeem.execute({} as any, i, [], (key: string) => key, {} as any);
    await new Promise(r => setImmediate(r));
    expect(blockExpiredAccount).not.toHaveBeenCalled();
    ack.resolve(); await work;
    expect(i.log).toEqual(["defer", "acked", "expired"]);
    expect(fetcher).not.toHaveBeenCalled();
  } finally { fetcher.mockRestore(); }
});

test("an error before the ack settles is thrown only after it", async () => {
  const ack = deferred();
  const { recordedRedeemCodes } = jest.requireMock("../src/utilities/core/redeemEngine.js");
  recordedRedeemCodes.mockRejectedValueOnce(new Error("db down"));
  const i = interaction("redeem", ack.promise);
  let settled = false;
  const work = redeem.execute({} as any, i, [], (key: string) => key, {} as any).finally(() => { settled = true; });
  await new Promise(r => setImmediate(r));
  expect(settled).toBe(false);
  ack.resolve();
  await expect(work).rejects.toThrow("db down");
});

test.each([1, 3])("redeem all with %i codes spaces exchanges one cooldown window apart and never waits after the last", async count => {
  jest.useFakeTimers();
  const codes = Array.from({ length: count }, (_, n) => ({ code: `C${n}` }));
  jest.mocked(getRedeemCodes).mockResolvedValueOnce(codes as any);
  const starts: number[] = [];
  const fetcher = jest.spyOn(global, "fetch").mockImplementation(async () => { starts.push(Date.now()); return { json: async () => ({ retcode: 0, message: "OK" }) } as Response; });
  const timers = jest.spyOn(global, "setTimeout");
  try {
    const i = interaction("redeemall");
    const work = redeem.execute({} as any, i, [], (key: string) => key, {} as any);
    await jest.advanceTimersByTimeAsync(REDEEM_ALL_GAP_MS * count);
    await work;
    expect(fetcher).toHaveBeenCalledTimes(count);
    expect(timers.mock.calls.filter(([, ms]) => ms === REDEEM_ALL_GAP_MS)).toHaveLength(count - 1);
    for (let n = 1; n < starts.length; n++) expect(starts[n] - starts[n - 1]).toBeGreaterThanOrEqual(REDEEM_ALL_GAP_MS);
    // Progress edits before each exchange, then the result card.
    expect(i.editReply).toHaveBeenCalledTimes(count + 1);
    expect(updateCookie).toHaveBeenCalledWith("owner", 0, "cookie", "redeem");
  } finally { fetcher.mockRestore(); timers.mockRestore(); jest.useRealTimers(); }
});
