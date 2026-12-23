import { createCanvas } from "@napi-rs/canvas";
import {
  numberLocale,
  safeImage,
  uiFont,
  uiLocale,
  uiText
} from "../settings/presentation.js";
import { ZZZ_REDEEM_BACKGROUND, type ZZZRedeemCardPayload } from "../canvas/redeemCard.js";
import type { MimoFailure } from "./failure.js";

const WIDTH = 920,
  HEIGHT = 330,
  MARGIN = 30;
/** Artwork stands on the bottom edge; `crop` is the part of the source to show. */
const ART = {
  file: "src/assets/images/agents/1061.webp",
  crop: { x: 540, y: 0, width: 660, height: 570 },
  x: 600,
  width: 320
};
const TEXT_WIDTH = ART.x - MARGIN - 24;

const copy = {
  connection: ["redeemFailed", "failConnection", "failConnectionNote"],
  other: ["redeemFailed", "failOther", "failOtherNote"],
  auth: ["failPaused", "failAuth", "failAuthNote"],
  uncertain: ["failUncertain", "failNoReply", "failUncertainNote"]
} as const;

const cjk = (locale: unknown) => ["tw", "cn", "jp"].includes(uiLocale(locale));
/** Without a code the error may be the bot's own, so HoYoLAB is not blamed for it. */
const causeOf = (failure: MimoFailure) =>
  failure.kind === "other" && failure.code === undefined
    ? "failUnknown"
    : copy[failure.kind][1];

/** One line for the message text, so the cause is readable without opening the image. */
export function failureLine(locale: unknown, failure: MimoFailure): string {
  const [title] = copy[failure.kind];
  const code = failure.code === undefined ? "" : ` (${failure.code})`;
  return `${uiText(locale, title)}${cjk(locale) ? "：" : ": "}${uiText(locale, causeOf(failure))}${code}`;
}

export function noticeFacts(
  payload: ZZZRedeemCardPayload,
  failure: MimoFailure
): { label: string; value: string }[] {
  const locale = uiLocale(payload.locale),
    points = payload.points,
    number = (value: number) => value.toLocaleString(numberLocale[locale]);
  return [
    // Before the first successful run the balance is unknown and stored as 0.
    ...(points?.remaining
      ? [
          {
            label: `${uiText(locale, "points")} · ${uiText(locale, "remaining")}`,
            value: number(points.remaining)
          }
        ]
      : []),
    ...(points?.earned
      ? [
          {
            label: uiText(locale, "earned"),
            value: `+${number(points.earned)}`
          }
        ]
      : []),
    // An unconfirmed purchase may still have used points.
    ...(points && failure.kind !== "uncertain"
      ? [{ label: uiText(locale, "spent"), value: number(points.spent) }]
      : []),
    ...(failure.retryAt
      ? [
          {
            label: uiText(locale, "nextRetry"),
            value: new Intl.DateTimeFormat(numberLocale[locale], {
              hour: "2-digit",
              minute: "2-digit",
              hourCycle: "h23",
              timeZone: "Asia/Taipei"
            }).format(failure.retryAt)
          }
        ]
      : [])
  ];
}

/** Card for a run that failed before it redeemed anything. */
export async function buildMimoNoticeCard(
  payload: ZZZRedeemCardPayload,
  failure: MimoFailure
): Promise<Buffer> {
  const locale = uiLocale(payload.locale),
    font = uiFont(locale),
    [title, , note] = copy[failure.kind],
    cause = causeOf(failure);
  const canvas = createCanvas(WIDTH, HEIGHT),
    ctx = canvas.getContext("2d");
  const wrap = (text: string, width: number): string[] => {
    const lines: string[] = [];
    let line = "";
    // Break between words where there are any, and between characters in CJK text.
    for (const token of text.match(/[\u3000-\u9fff\uff00-\uffef]|[^\s\u3000-\u9fff\uff00-\uffef]+\s*|\s+/g) ||
      []) {
      if (line && ctx.measureText(line + token.trimEnd()).width > width) {
        // A closing mark never starts a line.
        if (/^[，。、：；！？）]$/.test(token)) {
          line += token;
          continue;
        }
        lines.push(line.trimEnd());
        line = "";
      }
      line += token;
    }
    if (line.trim()) lines.push(line.trimEnd());
    return lines;
  };
  ctx.fillStyle = "#14171b";
  ctx.fillRect(0, 0, WIDTH, HEIGHT);
  const background = await safeImage(ZZZ_REDEEM_BACKGROUND);
  if (background) {
    const scale = WIDTH / background.width;
    ctx.globalAlpha = 0.15;
    ctx.drawImage(background, 0, 0, WIDTH, background.height * scale);
    ctx.globalAlpha = 1;
  }
  const art = await safeImage(ART.file);
  if (art) {
    const { x, y, width, height } = ART.crop,
      drawnHeight = (ART.width * height) / width;
    ctx.drawImage(
      art,
      x,
      y,
      width,
      height,
      ART.x,
      HEIGHT - drawnHeight,
      ART.width,
      drawnHeight
    );
  }
  ctx.fillStyle = "#e9a897";
  ctx.fillRect(28, 27, 4, 31);
  ctx.fillStyle = "#f5f7f9";
  ctx.font = `400 27px ${font}`;
  ctx.fillText(`Mimo · ${uiText(locale, title)}`, 48, 52, TEXT_WIDTH);
  ctx.font = `400 16px ${font}`;
  ctx.fillStyle = "#b9c1ca";
  const account = payload.accounts[0];
  ctx.fillText(
    [
      account && account.nickname !== account.uid ? account.nickname : "",
      account ? `UID ${account.uid}` : "",
      `${new Intl.DateTimeFormat(numberLocale[locale], {
        dateStyle: "medium",
        timeStyle: "short",
        timeZone: "Asia/Taipei"
      }).format(payload.at ?? Date.now())} · UTC+8`
    ]
      .filter(Boolean)
      .join("   "),
    MARGIN,
    84,
    TEXT_WIDTH
  );
  ctx.fillStyle = "#f5f7f9";
  ctx.font = `400 34px ${font}`;
  ctx.fillText(uiText(locale, cause), MARGIN, 144, TEXT_WIDTH);
  ctx.fillStyle = "#c7d0da";
  ctx.font = `400 19px ${font}`;
  const detail =
    uiText(locale, note) +
    (failure.code === undefined
      ? ""
      : cjk(locale)
        ? `（${uiText(locale, "errorCode")} ${failure.code}）`
        : ` (${uiText(locale, "errorCode")} ${failure.code})`);
  wrap(detail, TEXT_WIDTH)
    .slice(0, 3)
    .forEach((line, i) => ctx.fillText(line, MARGIN, 178 + i * 27, TEXT_WIDTH));

  const facts = noticeFacts(payload, failure),
    column = TEXT_WIDTH / Math.max(3, facts.length);
  ctx.strokeStyle = "#3a424b";
  ctx.lineWidth = 1;
  ctx.beginPath();
  ctx.moveTo(MARGIN, 252.5);
  ctx.lineTo(MARGIN + TEXT_WIDTH, 252.5);
  ctx.stroke();
  facts.forEach(({ label, value }, i) => {
    const x = MARGIN + i * column;
    ctx.fillStyle = "#9da7b2";
    ctx.font = `400 15px ${font}`;
    ctx.fillText(label, x, 278, column - 16);
    ctx.fillStyle = "#f5f7f9";
    ctx.font = `400 25px ${font}`;
    ctx.fillText(value, x, 308, column - 16);
  });
  return canvas.toBuffer("image/png");
}
