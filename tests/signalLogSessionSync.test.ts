import { GachaArchiveStore } from "../src/utilities/zzz/gachaArchive.js";

let mockStore: GachaArchiveStore;
const mockKv = new Map<string, unknown>();
jest.mock("../src/utilities/zzz/gachaArchive.js", () => ({
  ...jest.requireActual("../src/utilities/zzz/gachaArchive.js"),
  getGachaArchiveStore: () => mockStore,
}));
jest.mock("../src/index.js", () => ({
  client: { db: { get: async (key: string) => mockKv.get(key), set: async (key: string, value: unknown) => { mockKv.set(key, value); } } },
}));
jest.mock("../src/utilities/utilities.js", () => ({ getUserLang: async () => "tw", getUserZZZData: jest.fn() }));
jest.mock("../src/utilities/zzz/gachaSimulationCatalog.js", () => ({ cacheSimulationCalendar: jest.fn() }));

import { createSignalLogSession } from "../src/utilities/zzz/signalLogView.js";

const OWNER = "owner";
const UID = "1300000001";
const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** Record client whose gacha_record pages take `pageMs`; logs request order. */
function zzzClient(log: string[], options: { failRecords?: boolean; pageMs?: number } = {}) {
  let params: Record<string, unknown> = {};
  return {
    uid: Number(UID), region: "prod_gf_jp", lang: "zh-tw", cookie: "ltoken_v2=t; ltuid_v2=1",
    record: {
      request: {
        setQueryParams(next: Record<string, unknown>) { params = { ...params, ...next }; return this; },
        setDs() { return this; },
        async send(url: string) {
          const endpoint = url.split("/").pop()!;
          const sent = params;
          params = {};
          log.push(`record:${endpoint}:start`);
          if (endpoint === "gacha_record") {
            await wait(options.pageMs ?? 30);
            log.push(`record:${endpoint}:end`);
            if (options.failRecords) return { response: { retcode: -1, message: "fail" } };
            return { response: { retcode: 0, data: { has_more: false, gacha_item_list: [{
              id: `${sent.gacha_type}-1`, item_id: "1091", item_name: "x", item_type: "代理人", rarity: "B",
              gacha_type: sent.gacha_type, date: { year: 2026, month: 12, day: 1, hour: 8, minute: 0, second: 0 },
            }] } } };
          }
          if (endpoint === "cur_gacha_detail") return { response: { retcode: 0, data: { record_show_gachas: [{ gacha_type: "GACHA_TYPE_CHARACTER_UP" }] } } };
          return { response: { retcode: 0, data: {} } };
        },
      },
    },
  };
}

describe("createSignalLogSession official refresh", () => {
  const realFetch = globalThis.fetch;
  let log: string[];
  beforeEach(() => {
    mockStore = new GachaArchiveStore(":memory:");
    mockKv.clear();
    log = [];
    globalThis.fetch = (async (input: any) => {
      const path = new URL(String(input)).pathname.split("/").pop();
      log.push(`stats:${path}`);
      const data = path === "index"
        ? { cur_ver: "3.4", total_gacha_count: "1", total_s_count: "0", cur_tickets: [], type_stats: [] }
        : { list: [] };
      return new Response(JSON.stringify({ retcode: 0, data }), { status: 200 });
    }) as typeof fetch;
  });
  afterEach(() => { globalThis.fetch = realFetch; mockStore.close(); });

  const create = (zzz: any) => createSignalLogSession({
    interaction: { user: { id: OWNER } } as any, ownerId: OWNER, accountIndex: 0, source: "official",
    zzz, uid: UID, playerName: "p", linked: true, region: "prod_gf_jp",
  });

  it("requests the statistics while the record history is still being fetched", async () => {
    const session = await create(zzzClient(log, { pageMs: 50 }));
    const statsAt = log.indexOf("stats:index");
    const lastPageEnd = log.lastIndexOf("record:gacha_record:end");
    expect(statsAt).toBeGreaterThanOrEqual(0);
    expect(statsAt).toBeLessThan(lastPageEnd);
    expect(session.stale).toBe(false);
    expect(mockStore.countRecords({ ownerId: OWNER, uid: UID })).toBe(1);
    expect(mockStore.getOfficialStatIndex(OWNER, UID)).not.toBeNull();
  });

  it("still reports an unavailable sync when there is no archive, after the statistics settle", async () => {
    await expect(create(zzzClient(log, { failRecords: true }))).rejects.toThrow();
    expect(log).toContain("stats:index");
    expect(mockStore.getOfficialStatIndex(OWNER, UID)).not.toBeNull();
  });
});
