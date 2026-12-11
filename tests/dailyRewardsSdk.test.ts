/**
 * resolveDailySignIn against the real hoyoapi daily module, with HTTPS replaced below the SDK:
 * the reward table is read alongside the status on the same client, and the SDK's own
 * follow-up reads after the POST come from that client's cache.
 */
import { EventEmitter } from "node:events";
import { PassThrough } from "node:stream";
import { resolveDailySignIn } from "../src/utilities/core/dailyRewards.js";
import {
  createZzzDailyClient,
  getZzzClientLanguage,
} from "../src/utilities/zzz/clientFactory.js";

const https = require("https");
const realRequest = https.request;
let calls: { method: string; path: string; lang: string | null }[] = [];
let signed = false;
// The SDK stamps the table with the current time, so the status must be dated today too.
const today = new Date(Date.now() + 8 * 3600_000).toISOString().slice(0, 10);
const month = Number(today.slice(5, 7));

beforeEach(() => {
  calls = [];
  signed = false;
  https.request = (target: URL | string, options: any, callback: (res: any) => void) => {
    const url = new URL(String(target));
    const method = options.method || "GET";
    calls.push({ method, path: url.pathname.split("/").pop()!, lang: url.searchParams.get("lang") });
    const req: any = new EventEmitter();
    req.write = () => {};
    req.destroy = () => {};
    req.end = () => {
      const name = url.pathname.split("/").pop();
      const body =
        name === "info"
          ? { retcode: 0, message: "OK", data: { total_sign_day: signed ? 3 : 2, today, is_sign: signed } }
          : name === "home"
            ? { retcode: 0, message: "OK", data: { month, awards: Array.from({ length: 31 }, (_, i) => ({ name: `R${i + 1}`, cnt: i + 1, icon: "" })) } }
            : signed
              ? { retcode: -5003, message: "signed", data: null }
              : ((signed = true), { retcode: 0, message: "OK", data: { code: "ok" } });
      setTimeout(() => {
        const res: any = new PassThrough();
        res.statusCode = 200;
        res.headers = { "content-type": "application/json" };
        res.complete = true;
        callback(res);
        res.end(Buffer.from(JSON.stringify(body)));
      }, 5);
    };
    return req;
  };
});
afterAll(() => {
  https.request = realRequest;
});

function client() {
  return createZzzDailyClient({
    cookie: "ltoken_v2=v2_test; ltuid_v2=123456789; cookie_token_v2=v2_test; account_id_v2=123456789",
    lang: getZzzClientLanguage("tw"),
  });
}

test("a claim costs three requests; the SDK's follow-up reads hit the client cache", async () => {
  const result = await resolveDailySignIn(client().daily, { prefetchRewards: true });
  expect(calls.map((c) => `${c.method} ${c.path}`)).toEqual(["GET info", "GET home", "POST sign"]);
  expect(calls.every((c) => c.lang === "zh-tw")).toBe(true);
  expect(result.status).toBe("success");
  expect(result.info).toMatchObject({ is_sign: true, total_sign_day: 3, today });
  expect(result.rewards.awards[2].name).toBe("R3");
});

test("without the prefetch the claim path makes the same requests one after another", async () => {
  const result = await resolveDailySignIn(client().daily);
  expect(calls.map((c) => `${c.method} ${c.path}`)).toEqual(["GET info", "POST sign", "GET home"]);
  expect(result.rewards.awards[2].name).toBe("R3");
});

test("an already-signed account is answered without waiting for the table", async () => {
  signed = true;
  const result = await resolveDailySignIn(client().daily, {
    prefetchRewards: true,
    skipRewardsWhenSigned: true,
  });
  expect(result.status).toBe("already_signed");
  expect(result.rewards.awards).toEqual([]);
  expect(calls.filter((c) => c.method === "POST")).toHaveLength(0);
});
