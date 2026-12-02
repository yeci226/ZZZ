import { readFileSync } from "node:fs";
import path from "node:path";
import {
  createCanvas,
  GlobalFonts,
  loadImage,
  type SKRSContext2D,
} from "@napi-rs/canvas";
import type { ReferenceActor, ReferenceRun } from "./analyticsSource.js";
import {
  referenceNameTables,
  resolveSuit,
  resolveWeapon,
} from "./analyticsNames.js";
import {
  ensureZzzCanvasFonts,
  getZzzCanvasFont,
  normalizeZzzLocale,
} from "./canvasFonts.js";
import { getPaperAccent, safeAccent } from "./profileColors.js";
import { loadAgentCardArt } from "./profileCharacterFormal.js";
import { resolveGachaWeaponIcon } from "./gachaWeaponIcons.js";

// Same paper palette as the formal profile card.
const C = {
  paper: "#f4eee7",
  bright: "#fbf7f0",
  ink: "#171719",
  muted: "#817a75",
  line: "rgba(23,23,25,0.14)",
};
const W = 1000;
const PAD = 24;
const GAP = 14;
const COL = (W - PAD * 2 - GAP * 2) / 3;
const NUM = "ZZZ Reference Numeric";
const ASSETS = path.resolve("src", "assets");

let numericReady = false;
function fonts() {
  ensureZzzCanvasFonts();
  if (numericReady) return;
  try {
    GlobalFonts.registerFromPath(
      path.join(ASSETS, "Nunito-BlackItalic.ttf"),
      NUM,
    );
  } catch {
    // Falls back to the CJK family.
  }
  numericReady = true;
}

type Copy = {
  teams: string;
  gear: string;
  dps: string;
  seconds: string;
  engine: string;
  sets: string;
  mains: string;
  share: string;
  subs: string;
  restEach: (value: number) => string;
  owned: (rank?: number) => string;
  notOwned: string;
  source: string;
  footer: string;
  tenThousand: (value: number) => string;
  stat: Record<string, string>;
};
const STAT_KEYS = {
  "crit rate": "crit_rate",
  "crit dmg": "crit_dmg",
  "pen ratio": "pen_ratio",
  "atk%": "atk_pct",
  "hp%": "hp_pct",
  "def%": "def_pct",
  er: "er",
  "dmg%": "dmg",
  impact: "impact",
  ap: "ap",
  am: "am",
} as Record<string, string>;
const COPY: Record<"tw" | "cn" | "en", Copy> = {
  tw: {
    teams: "參考隊伍",
    gear: "參考配裝",
    dps: "隊伍 DPS",
    seconds: "秒",
    engine: "音擎",
    sets: "驅動盤套裝",
    mains: "主詞條 4 / 5 / 6",
    share: "傷害占比",
    subs: "副詞條分配",
    restEach: (v) => "其餘各 "+v,
    owned: (rank) => (rank === undefined ? "已持有" : `你的 M${rank}`),
    notOwned: "未持有",
    source: "來源影畫",
    footer:
      "ZZZ Analytics 中性訓練環境的測試紀錄，不是此帳號的傷害預測；配裝名稱依來源。",
    tenThousand: (v) => `${(v / 10_000).toFixed(1)} 萬`,
    stat: {
      crit_rate: "暴擊率",
      crit_dmg: "暴擊傷害",
      pen_ratio: "穿透率",
      atk_pct: "攻擊力%",
      hp_pct: "生命值%",
      def_pct: "防禦力%",
      er: "能量回復",
      dmg: "屬性傷害",
      impact: "衝擊力",
      ap: "異常精通",
      am: "異常掌控",
      flat_atk: "攻擊力",
      flat_hp: "生命值",
      flat_def: "防禦力",
      flat_pen: "穿透值",
    },
  },
  cn: {
    teams: "参考队伍",
    gear: "参考配装",
    dps: "队伍 DPS",
    seconds: "秒",
    engine: "音擎",
    sets: "驱动盘套装",
    mains: "主词条 4 / 5 / 6",
    share: "伤害占比",
    subs: "副词条分配",
    restEach: (v) => "其余各 "+v,
    owned: (rank) => (rank === undefined ? "已持有" : `你的 M${rank}`),
    notOwned: "未持有",
    source: "来源影画",
    footer:
      "ZZZ Analytics 中性训练环境的测试记录，不是此账号的伤害预测；配装名称依来源。",
    tenThousand: (v) => `${(v / 10_000).toFixed(1)} 万`,
    stat: {
      crit_rate: "暴击率",
      crit_dmg: "暴击伤害",
      pen_ratio: "穿透率",
      atk_pct: "攻击力%",
      hp_pct: "生命值%",
      def_pct: "防御力%",
      er: "能量回复",
      dmg: "属性伤害",
      impact: "冲击力",
      ap: "异常精通",
      am: "异常掌控",
      flat_atk: "攻击力",
      flat_hp: "生命值",
      flat_def: "防御力",
      flat_pen: "穿透值",
    },
  },
  en: {
    teams: "Reference Team",
    gear: "Reference Builds",
    dps: "Team DPS",
    seconds: "s",
    engine: "W-Engine",
    sets: "Drive Disc Sets",
    mains: "Main stats 4 / 5 / 6",
    share: "Damage share",
    subs: "Substat rolls",
    restEach: (v) => v+" each",
    owned: (rank) => (rank === undefined ? "Owned" : `Yours M${rank}`),
    notOwned: "Not owned",
    source: "Source",
    footer:
      "ZZZ Analytics test run in a neutral training setup, not a damage prediction for this account.",
    tenThousand: (v) => `${(v / 1_000_000).toFixed(2)}M`,
    stat: {
      crit_rate: "CRIT Rate",
      crit_dmg: "CRIT DMG",
      pen_ratio: "PEN Ratio",
      atk_pct: "ATK%",
      hp_pct: "HP%",
      def_pct: "DEF%",
      er: "Energy Regen",
      dmg: "Element DMG",
      impact: "Impact",
      ap: "Anomaly Prof.",
      am: "Anomaly Mastery",
      flat_atk: "ATK",
      flat_hp: "HP",
      flat_def: "DEF",
      flat_pen: "PEN",
    },
  },
};
const copyFor = (locale: string) => {
  const loc = normalizeZzzLocale(locale);
  return COPY[loc === "tw" || loc === "cn" ? loc : "en"];
};

const ELEMENT_ICON: Record<number, string> = {
  200: "physic",
  201: "fire",
  202: "ice",
  203: "thunder",
  204: "ice",
  205: "ether",
};
const STAT_ICON: Record<string, string> = {
  crit_rate: "crit",
  crit_dmg: "critdmg",
  pen_ratio: "penratio",
  atk_pct: "atk",
  flat_atk: "atk",
  hp_pct: "hp",
  flat_hp: "hp",
  def_pct: "def",
  flat_def: "def",
  er: "sprecover",
  impact: "stun",
  ap: "mystery",
  am: "power",
  flat_pen: "penvalue",
};

let agentData:
  | {
      names: Record<string, Record<string, { name: string; color?: string }>>;
      elements: Record<string, { elementType: number }>;
    }
  | undefined;
function agents() {
  if (!agentData) {
    const read = (file: string) => {
      try {
        return JSON.parse(readFileSync(path.join(ASSETS, file), "utf8"));
      } catch {
        return {};
      }
    };
    agentData = {
      names: read("disc-leaderboard-names.json"),
      elements: read("disc-leaderboard-elements.json").agents ?? {},
    };
  }
  return agentData;
}

const images = new Map<string, Promise<any | null>>();
function image(file: string | null | undefined) {
  if (!file) return Promise.resolve(null);
  if (!images.has(file))
    images.set(
      file,
      loadImage(file).catch(() => null),
    );
  return images.get(file)!;
}
function tinted(source: any, color: string) {
  if (!source) return null;
  const canvas = createCanvas(source.width, source.height);
  const context = canvas.getContext("2d");
  context.drawImage(source, 0, 0);
  context.globalCompositeOperation = "source-in";
  context.fillStyle = color;
  context.fillRect(0, 0, source.width, source.height);
  return canvas;
}

function rounded(
  ctx: SKRSContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  r = 14,
) {
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.arcTo(x + w, y, x + w, y + h, r);
  ctx.arcTo(x + w, y + h, x, y + h, r);
  ctx.arcTo(x, y + h, x, y, r);
  ctx.arcTo(x, y, x + w, y, r);
  ctx.closePath();
}
function panel(ctx: SKRSContext2D, x: number, y: number, w: number, h: number) {
  rounded(ctx, x, y, w, h);
  ctx.fillStyle = "rgba(251,247,240,0.92)";
  ctx.fill();
  ctx.strokeStyle = C.line;
  ctx.lineWidth = 1;
  ctx.stroke();
}
function write(
  ctx: SKRSContext2D,
  value: string,
  x: number,
  y: number,
  size: number,
  color: string,
  family: string,
  options: { weight?: number; align?: CanvasTextAlign; max?: number } = {},
) {
  let px = size;
  const font = () =>
    family === NUM
      ? `900 italic ${px}px ${NUM}`
      : `${options.weight ?? 500} ${px}px ${family}`;
  ctx.font = font();
  while (options.max && px > 10 && ctx.measureText(value).width > options.max) {
    px -= 1;
    ctx.font = font();
  }
  ctx.fillStyle = color;
  ctx.textAlign = options.align ?? "left";
  ctx.textBaseline = "alphabetic";
  ctx.fillText(value, x, y);
}
function label(ctx: SKRSContext2D, value: string, x: number, y: number, family: string) {
  write(ctx, value, x, y, 12, C.muted, family, { weight: 700 });
}
function chip(
  ctx: SKRSContext2D,
  value: string,
  x: number,
  y: number,
  fill: string,
  color: string,
  family: string,
  align: "left" | "right" = "left",
) {
  ctx.font = `700 14px ${family}`;
  const w = ctx.measureText(value).width + 18;
  const left = align === "right" ? x - w : x;
  rounded(ctx, left, y, w, 24, 12);
  ctx.fillStyle = fill;
  ctx.fill();
  write(ctx, value, left + 9, y + 17, 14, color, family, { weight: 700 });
}
function fitIcon(ctx: SKRSContext2D, img: any, x: number, y: number, size: number) {
  if (!img) return;
  const scale = Math.min(size / img.width, size / img.height);
  const w = img.width * scale,
    h = img.height * scale;
  ctx.drawImage(img, x + (size - w) / 2, y + (size - h) / 2, w, h);
}

export type ReferenceCardInput = {
  run: ReferenceRun;
  mode: "teams" | "gear";
  page: number;
  total: number;
  locale: string;
  roster?: { id: string; name: string; rank?: number }[];
};

type ActorView = {
  actor: ReferenceActor;
  name: string;
  accent: string;
  ink: string;
  art: { image: any; faceX: number } | null;
  weapon: { name: string; icon: any };
  sets: { name: string; icon: any; pieces: number }[];
  mains: { key: string; icon: any }[];
  subIcons: Record<string, any>;
  owned?: { rank?: number } | null;
};

async function actorView(
  actor: ReferenceActor,
  locale: string,
  roster: ReferenceCardInput["roster"],
): Promise<ActorView> {
  const { names, elements } = agents();
  const loc = normalizeZzzLocale(locale);
  const element = elements[actor.id]?.elementType ?? 0;
  const accent = safeAccent(names.tw?.[actor.id]?.color, element);
  const ink = getPaperAccent(accent);
  const name = names[loc]?.[actor.id]?.name ?? names.en?.[actor.id]?.name ?? actor.name;
  const tables = await referenceNameTables();
  const e = actor.equipment;
  const weapon = resolveWeapon(tables, e.w_engine, locale);
  const property = (key: string) =>
    image(path.join(ASSETS, "images", "icons", "property", `${key}.png`)).then(
      (img) => tinted(img, ink),
    );
  const setIcon = async (id?: string) =>
    id
      ? image(
          path.join(ASSETS, "images", "icons", "diskdrives", `${id.slice(0, 3)}_S.webp`),
        )
      : null;
  const sets = await Promise.all(
    (
      [
        [e.disc_4pc, 4],
        [e.disc_2pc, 2],
      ] as const
    )
      .filter(([source]) => source)
      .map(async ([source, pieces]) => {
        const suit = resolveSuit(tables, source, locale);
        return { name: suit.name, icon: await setIcon(suit.id), pieces };
      }),
  );
  const mains = await Promise.all(
    [e.slot4, e.slot5, e.slot6].map(async (source) => {
      const key = STAT_KEYS[String(source ?? "").toLowerCase()] ?? "";
      const iconName =
        key === "dmg" ? (ELEMENT_ICON[element] ?? "physic") : STAT_ICON[key];
      return { key: key || String(source ?? "?"), icon: iconName ? await property(iconName) : null };
    }),
  );
  const subIcons: Record<string, any> = {};
  for (const key of Object.keys(actor.substats))
    if (STAT_ICON[key]) subIcons[key] = await property(STAT_ICON[key]!);
  const ownedEntry = roster?.find((c) => c.id === actor.id);
  return {
    actor,
    name,
    accent,
    ink,
    art: await loadAgentCardArt(actor.id, names.tw?.[actor.id]?.name).catch(
      () => null,
    ),
    weapon: {
      name: weapon.name || "?",
      icon: weapon.id ? await image(await resolveGachaWeaponIcon(weapon.id).catch(() => null)) : null,
    },
    sets,
    mains,
    subIcons,
    owned: roster ? (ownedEntry ? { rank: ownedEntry.rank } : null) : undefined,
  };
}

function drawArt(
  ctx: SKRSContext2D,
  view: ActorView,
  x: number,
  y: number,
  w: number,
  h: number,
  copy: Copy,
  family: string,
) {
  ctx.save();
  rounded(ctx, x, y, w, h);
  ctx.clip();
  ctx.fillStyle = view.accent;
  ctx.fillRect(x, y, w, h);
  const art = view.art;
  if (art) {
    // Cover the panel, centre the main face horizontally, keep the top.
    const scale = Math.max(w / art.image.width, h / art.image.height) * 1.05;
    const dw = art.image.width * scale,
      dh = art.image.height * scale;
    const left = Math.min(0, Math.max(w - dw, w / 2 - art.faceX * dw));
    ctx.drawImage(art.image, x + left, y, dw, dh);
  }
  const fade = ctx.createLinearGradient(0, y + h * 0.55, 0, y + h);
  fade.addColorStop(0, "rgba(23,23,25,0)");
  fade.addColorStop(1, "rgba(23,23,25,0.78)");
  ctx.fillStyle = fade;
  ctx.fillRect(x, y, w, h);
  ctx.restore();

  write(ctx, view.name, x + 16, y + h - 18, 30, C.bright, family, {
    weight: 900,
    max: w - 32,
  });
  chip(ctx, `${copy.source} ${view.actor.equipment.mindscape || "M?"}`, x + 12, y + 12, "rgba(23,23,25,0.78)", C.bright, family);
  if (view.owned !== undefined)
    chip(
      ctx,
      view.owned ? copy.owned(view.owned.rank) : copy.notOwned,
      x + w - 12,
      y + 12,
      view.owned ? C.bright : "rgba(23,23,25,0.78)",
      view.owned ? view.ink : "rgba(251,247,240,0.72)",
      family,
      "right",
    );
}

function drawGearBlocks(
  ctx: SKRSContext2D,
  view: ActorView,
  x: number,
  top: number,
  copy: Copy,
  family: string,
) {
  let y = top;
  // W-Engine
  panel(ctx, x, y, COL, 76);
  fitIcon(ctx, view.weapon.icon, x + 10, y + 8, 60);
  label(ctx, copy.engine, x + 80, y + 26, family);
  write(ctx, view.weapon.name, x + 80, y + 54, 19, C.ink, family, {
    weight: 800,
    max: COL - 80 - 52,
  });
  write(ctx, view.actor.equipment.phase || "", x + COL - 14, y + 54, 20, view.ink, NUM, {
    align: "right",
  });
  y += 76 + 10;
  // Disc sets
  panel(ctx, x, y, COL, 104);
  label(ctx, copy.sets, x + 14, y + 22, family);
  view.sets.forEach((set, index) => {
    const row = y + 32 + index * 34;
    fitIcon(ctx, set.icon, x + 12, row, 32);
    write(ctx, set.name, x + 52, row + 23, 17, C.ink, family, {
      weight: 700,
      max: COL - 52 - 50,
    });
    chip(ctx, `${set.pieces}`, x + COL - 12, row + 4, view.accent, C.bright, NUM, "right");
  });
  y += 104 + 10;
  // Main stats on discs 4 / 5 / 6
  panel(ctx, x, y, COL, 92);
  label(ctx, copy.mains, x + 14, y + 22, family);
  const cell = (COL - 28) / 3;
  view.mains.forEach((main, index) => {
    const cx = x + 14 + index * cell;
    fitIcon(ctx, main.icon, cx + cell / 2 - 14, y + 30, 28);
    write(ctx, copy.stat[main.key] ?? main.key, cx + cell / 2, y + 80, 14, C.ink, family, {
      weight: 700,
      align: "center",
      max: cell - 6,
    });
  });
  return y + 92;
}

export async function renderReferenceCard(input: ReferenceCardInput): Promise<Buffer> {
  fonts();
  const { run, mode, locale } = input;
  const copy = copyFor(locale);
  const family = getZzzCanvasFont(locale);
  const views = await Promise.all(
    run.actors.slice(0, 3).map((actor) => actorView(actor, locale, input.roster)),
  );
  // Substats at the source's floor value (usually 2) are folded into one line.
  const subRows = views.map((view) => {
    const rows = Object.entries(view.actor.substats)
      .filter(([, value]) => value > 0)
      .sort((a, b) => b[1] - a[1]);
    const floor = Math.min(...rows.map(([, value]) => value));
    const shown = rows.filter(([, value]) => value > floor);
    return shown.length
      ? { shown, rest: rows.filter(([, value]) => value === floor), floor }
      : { shown: rows, rest: [], floor };
  });
  const shownMax = Math.max(1, ...subRows.map((r) => r.shown.length));
  const subsHeight =
    34 + shownMax * 26 + (subRows.some((r) => r.rest.length) ? 30 : 0) + 6;
  const header = 118;
  const artHeight = mode === "teams" ? 300 : 170;
  const lower =
    76 + 10 + 104 + 10 + 92 + 10 + (mode === "teams" ? 74 : subsHeight);
  const height = header + artHeight + 10 + lower + 54;
  const canvas = createCanvas(W, height);
  const ctx = canvas.getContext("2d");
  ctx.imageSmoothingQuality = "high";
  ctx.fillStyle = C.paper;
  ctx.fillRect(0, 0, W, height);

  // Header band in the lead agent's colour, cut like the profile card.
  const lead = views[0]?.accent ?? "#de493e";
  ctx.beginPath();
  ctx.moveTo(0, 0);
  ctx.lineTo(470, 0);
  ctx.lineTo(420, header - 14);
  ctx.lineTo(0, header - 14);
  ctx.closePath();
  ctx.fillStyle = lead;
  ctx.fill();
  write(ctx, "ZZZ ANALYTICS", PAD, 34, 14, "rgba(251,247,240,0.78)", NUM);
  write(ctx, mode === "teams" ? copy.teams : copy.gear, PAD, 84, 44, C.bright, family, {
    weight: 900,
    max: 380,
  });
  chip(ctx, `${input.page + 1} / ${input.total}`, W - PAD, 16, C.ink, C.bright, NUM, "right");
  label(ctx, copy.dps, 560, 34, family);
  write(ctx, Math.round(run.dps).toLocaleString("en-US"), 556, 86, 50, C.ink, NUM);
  write(ctx, `${run.duration}`, W - PAD - 26, 70, 34, C.ink, NUM, { align: "right" });
  write(ctx, copy.seconds, W - PAD, 70, 15, C.muted, family, { align: "right", weight: 700 });
  write(ctx, run.date.replaceAll("-", "."), W - PAD, 94, 15, C.muted, NUM, { align: "right" });

  const top = header;
  const maxSub = Math.max(
    1,
    ...views.flatMap((v) => Object.values(v.actor.substats)),
  );
  views.forEach((view, index) => {
    const x = PAD + index * (COL + GAP);
    drawArt(ctx, view, x, top, COL, artHeight, copy, family);
    const y = drawGearBlocks(ctx, view, x, top + artHeight + 10, copy, family) + 10;
    if (mode === "teams") {
      panel(ctx, x, y, COL, 74);
      label(ctx, copy.share, x + 14, y + 22, family);
      const share = run.damage > 0 ? (view.actor.damage / run.damage) * 100 : 0;
      write(ctx, `${share.toFixed(1)}%`, x + COL - 14, y + 48, 30, view.ink, NUM, {
        align: "right",
      });
      write(ctx, copy.tenThousand(view.actor.damage), x + 14, y + 48, 16, C.ink, family, {
        weight: 700,
      });
      rounded(ctx, x + 14, y + 58, COL - 28, 6, 3);
      ctx.fillStyle = "rgba(23,23,25,0.10)";
      ctx.fill();
      rounded(ctx, x + 14, y + 58, Math.max(6, (COL - 28) * (share / 100)), 6, 3);
      ctx.fillStyle = view.accent;
      ctx.fill();
    } else {
      panel(ctx, x, y, COL, subsHeight);
      label(ctx, copy.subs, x + 14, y + 22, family);
      const { shown, rest, floor } = subRows[index]!;
      if (rest.length) {
        const ry = y + 34 + shown.length * 26 + 4;
        rest.forEach(([key], i) =>
          fitIcon(ctx, view.subIcons[key], x + 12 + i * 22, ry, 18),
        );
        write(ctx, copy.restEach(floor), x + COL - 14, ry + 15, 13, C.muted, family, {
          weight: 700,
          align: "right",
          max: COL - 24 - rest.length * 22,
        });
      }
      shown.forEach(([key, value], row) => {
        const ry = y + 34 + row * 26;
        fitIcon(ctx, view.subIcons[key], x + 12, ry + 2, 20);
        write(ctx, copy.stat[key] ?? key, x + 38, ry + 17, 14, C.ink, family, {
          weight: 700,
          max: 80,
        });
        const barX = x + 120,
          barW = COL - 120 - 50;
        rounded(ctx, barX, ry + 8, barW, 8, 4);
        ctx.fillStyle = "rgba(23,23,25,0.08)";
        ctx.fill();
        rounded(ctx, barX, ry + 8, Math.max(8, (barW * value) / maxSub), 8, 4);
        ctx.fillStyle = value >= maxSub * 0.5 ? view.accent : "rgba(23,23,25,0.28)";
        ctx.fill();
        write(ctx, `${value}`, x + COL - 14, ry + 18, 17, value >= maxSub * 0.5 ? view.ink : C.muted, NUM, {
          align: "right",
        });
      });
    }
  });

  ctx.fillStyle = C.line;
  ctx.fillRect(PAD, height - 44, W - PAD * 2, 1);
  write(ctx, copy.footer, PAD, height - 18, 13, C.muted, family, {
    weight: 600,
    max: W - PAD * 2,
  });
  return canvas.toBuffer("image/png");
}
