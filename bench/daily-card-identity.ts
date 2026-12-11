/**
 * Pixel check for the /daily card: base (9fee35b) PNG vs this branch's PNG and lossless WebP,
 * same payload, wallpaper, icons and timestamp.
 * Run: npx tsx bench/daily-card-identity.ts <wallpaper image> [outDir]
 */
import { execSync } from "node:child_process";
import { mkdirSync, unlinkSync, writeFileSync } from "node:fs";
import path from "node:path";
import { createCanvas, loadImage } from "@napi-rs/canvas";

const ROOT = path.join(import.meta.dirname, "..");
const wallpaper = process.argv[2];
const outDir = process.argv[3];
if (!wallpaper) throw new Error("usage: daily-card-identity.ts <wallpaper> [outDir]");

const basePath = path.join(ROOT, "src/utilities/canvas/dailyCard.identity-base.ts");
writeFileSync(basePath, execSync("git show 9fee35b:src/utilities/canvas/dailyCard.ts", { cwd: ROOT, encoding: "utf8" }));
try {
  const base = await import(`file://${basePath}`);
  const branch = await import(`file://${path.join(ROOT, "src/utilities/canvas/dailyCard.ts")}`);
  const icon = path.join(ROOT, "src/assets/images/None.png");
  const payloads = {
    claimed: { nickname: "Proxy 調查員", uid: "1300123456", status: "success", rewardName: "丁尼", rewardIcon: icon, rewardCount: 3000, totalDays: 11, shortSignDay: 11, signCntMissed: 1, tomorrowRewardName: "邦布演算法模組（長名稱測試）", tomorrowRewardIcon: icon, tomorrowRewardCount: 1, labelTodayReward: "今日獎勵", labelCheckedIn: "已簽到", labelTomorrowReward: "明日獎勵", labelMonthSignIn: "本月簽到", labelMonthMissed: "本月漏簽" },
    noRewards: { nickname: "Proxy", uid: "1300123456", status: "success", rewardName: "", totalDays: 30, shortSignDay: 30, signCntMissed: 0, labelCheckedIn: "已簽到" },
  } as const;
  const now = new Date("2026-12-11T02:05:00Z");
  const pixels = async (buf: Buffer) => {
    const image = await loadImage(buf);
    const canvas = createCanvas(image.width, image.height);
    canvas.getContext("2d").drawImage(image, 0, 0);
    return canvas.getContext("2d").getImageData(0, 0, image.width, image.height).data;
  };
  let ok = true;
  for (const [name, payload] of Object.entries(payloads)) {
    const before: Buffer = await base.buildZZZDailyCard(payload, { background: wallpaper, now });
    const afterPng: Buffer = await branch.buildZZZDailyCard(payload, { background: wallpaper, now });
    const afterWebp: Buffer = await branch.buildZZZDailyCard(payload, { background: wallpaper, now, format: "webp" });
    const [a, b] = [await pixels(before), await pixels(afterWebp)];
    let differing = 0;
    for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) differing++;
    const samePng = before.equals(afterPng);
    ok &&= samePng && differing === 0;
    console.log(`${name}: base PNG ${before.length} B, branch PNG byte-identical: ${samePng}, branch WebP ${afterWebp.length} B (${Math.round((100 * afterWebp.length) / before.length)}%), differing pixel bytes vs base: ${differing}`);
    if (outDir) {
      mkdirSync(outDir, { recursive: true });
      writeFileSync(path.join(outDir, `${name}-before.png`), before);
      writeFileSync(path.join(outDir, `${name}-after.webp`), afterWebp);
    }
  }
  if (!ok) process.exitCode = 1;
} finally {
  unlinkSync(basePath);
}
