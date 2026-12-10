import { createFakeDb, type FakeDb } from "./helpers/fakeDb";

let mockDb: FakeDb;
const mockGet = jest.fn();
jest.mock("axios", () => ({ __esModule: true, default: { get: (...args: any[]) => mockGet(...args) } }));
jest.mock("../src/index.js", () => ({ client: { get db() { return mockDb; } } }));
jest.mock("../src/utilities/core/config.js", () => ({
  loadConfig: () => ({}), getConfig: () => ({}), getVerifyBaseUrl: () => "https://example.invalid",
}));
jest.mock("../src/utilities/core/logger.js", () => ({ __esModule: true, default: class { info() {} error() {} } }));

type Utilities = typeof import("../src/utilities/utilities.js");
function load(): Utilities {
  let mod!: Utilities;
  jest.isolateModules(() => { mod = require("../src/utilities/utilities.js"); });
  return mod;
}
const KEY = "redeemCodesCacheV2";

beforeEach(() => { mockGet.mockReset(); mockDb = createFakeDb({}); });

test("a copy another cluster saved within the TTL is used without a request", async () => {
  const { getRedeemCodes, peekRedeemCodes, REDEEM_CODES_CACHE_TTL } = load();
  await mockDb.set(KEY, { data: [{ code: "shared" }], timestamp: Date.now() - REDEEM_CODES_CACHE_TTL + 60_000 });
  expect(await peekRedeemCodes()).toEqual([{ code: "SHARED", rewards: undefined, rewardIcons: undefined }]);
  expect(await getRedeemCodes()).toEqual([{ code: "SHARED", rewards: undefined, rewardIcons: undefined }]);
  expect(mockGet).not.toHaveBeenCalled();
});

test("an expired copy is refetched, saved for other clusters, and concurrent callers share one request", async () => {
  const { getRedeemCodes, peekRedeemCodes, REDEEM_CODES_CACHE_TTL } = load();
  await mockDb.set(KEY, { data: [{ code: "OLD" }], timestamp: Date.now() - REDEEM_CODES_CACHE_TTL - 1 });
  expect(await peekRedeemCodes()).toBeNull();
  mockGet.mockResolvedValue({ data: { codes: [{ code: "NEW", rewards: "Polychrome*60" }] } });
  const [a, b] = await Promise.all([getRedeemCodes(), getRedeemCodes()]);
  expect(mockGet).toHaveBeenCalledTimes(1);
  expect(a).toEqual([{ code: "NEW", rewards: "Polychrome*60", rewardIcons: undefined }]);
  expect(b).toBe(a);
  expect(((await mockDb.get(KEY)) as any).data).toEqual(a);
});

test("a failed request still falls back to the last saved list", async () => {
  const { getRedeemCodes, REDEEM_CODES_CACHE_TTL } = load();
  await mockDb.set(KEY, { data: [{ code: "OLD" }], timestamp: Date.now() - 3 * REDEEM_CODES_CACHE_TTL });
  mockGet.mockRejectedValue(new Error("down"));
  expect(await getRedeemCodes()).toEqual([{ code: "OLD", rewards: undefined, rewardIcons: undefined }]);
});

test("auto-redeem discovery (fresh) asks the source even when a shared copy is warm", async () => {
  const { getRedeemCodes } = load();
  await mockDb.set(KEY, { data: [{ code: "WARM" }], timestamp: Date.now() - 60_000 });
  mockGet.mockResolvedValue({ data: { codes: [{ code: "NEW" }] } });
  expect((await getRedeemCodes({ fresh: true })).map((c: any) => c.code)).toEqual(["NEW"]);
  expect(mockGet).toHaveBeenCalledTimes(1);
});
