import {
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  EmbedBuilder,
  StringSelectMenuBuilder,
} from "discord.js";
import {
  getZzzScheduleAutocompleteChoices,
  listZzzHistory,
  zzzPeriodId,
  type ZzzHistoryKind,
} from "./recordCache.js";

/**
 * The controls under a /deadly or /shiyu card: switch between the two records,
 * pick a period, and read the buffs. Everything needed to redraw is in the
 * custom ids, so the controls keep working after a restart.
 */
export interface RecordControlContext {
  kind: ZzzHistoryKind;
  /** Who ran the command; only they may redraw the message. */
  ownerId: string;
  targetUserId: string;
  accountIndex: number;
  /** "1", "2" or "history:<kind>:<period id>", as the command's schedule option. */
  value: string;
}

const TEXT: Record<string, Record<string, string>> = {
  tw: {
    deadly: "危局強襲戰",
    shiyu: "式輿防衛戰",
    period: "選擇期數",
    buffs: "查看增益",
    onlyOwner: "只有發起指令的使用者可以切換。",
    noBuffs: "找不到這一期的增益資料。",
    node: "節點",
    frontier: "防線",
    hard: "絕境模式",
  },
  cn: {
    deadly: "危局强袭战",
    shiyu: "式舆防卫战",
    period: "选择期数",
    buffs: "查看增益",
    onlyOwner: "只有发起指令的用户可以切换。",
    noBuffs: "找不到这一期的增益数据。",
    node: "节点",
    frontier: "防线",
    hard: "绝境模式",
  },
  en: {
    deadly: "Deadly Assault",
    shiyu: "Shiyu Defense",
    period: "Select a period",
    buffs: "View buffs",
    onlyOwner: "Only the person who ran the command can switch this.",
    noBuffs: "No buff data found for this period.",
    node: "Node",
    frontier: "Frontier",
    hard: "Adversity",
  },
};

export function recordControlText(locale: string) {
  return TEXT[locale] ?? TEXT.en;
}

const ID = /^\d{1,20}$/;
const KIND = /^(deadly|shiyu)$/;

export function parseRecordControlId(customId: string): {
  action: "kind" | "period" | "buff";
  kind?: ZzzHistoryKind;
  ownerId?: string;
  targetUserId: string;
  accountIndex: number;
  periodId?: string;
} | null {
  const p = customId.split(":");
  const account = (raw?: string) => (/^\d{1,3}$/.test(raw ?? "") ? Number(raw) : null);
  if (p[0] === "zrec-kind" && p.length === 4 && ID.test(p[1]) && ID.test(p[2])) {
    const accountIndex = account(p[3]);
    if (accountIndex === null) return null;
    return { action: "kind", ownerId: p[1], targetUserId: p[2], accountIndex };
  }
  if (p[0] === "zrec-period" && p.length === 5 && KIND.test(p[1]) && ID.test(p[2]) && ID.test(p[3])) {
    const accountIndex = account(p[4]);
    if (accountIndex === null) return null;
    return { action: "period", kind: p[1] as ZzzHistoryKind, ownerId: p[2], targetUserId: p[3], accountIndex };
  }
  if (p[0] === "zrec-buff" && p.length === 5 && KIND.test(p[1]) && ID.test(p[2]) && p[4]) {
    const accountIndex = account(p[3]);
    if (accountIndex === null) return null;
    return { action: "buff", kind: p[1] as ZzzHistoryKind, targetUserId: p[2], accountIndex, periodId: p[4] };
  }
  return null;
}

/** A period select value is "1", "2" or a saved period of that kind. */
export function validRecordValue(kind: ZzzHistoryKind, value: string): boolean {
  return value === "1" || value === "2" || new RegExp(`^history:${kind}:[^:]+$`).test(value);
}

export async function buildRecordControls(
  db: any,
  locale: string,
  context: RecordControlContext,
  data: any,
): Promise<ActionRowBuilder<any>[]> {
  const t = recordControlText(locale);
  const { kind, ownerId, targetUserId, accountIndex } = context;
  const rows: ActionRowBuilder<any>[] = [
    new ActionRowBuilder<StringSelectMenuBuilder>().addComponents(
      new StringSelectMenuBuilder()
        .setCustomId(`zrec-kind:${ownerId}:${targetUserId}:${accountIndex}`)
        .addOptions(
          (["deadly", "shiyu"] as const).map((value) => ({
            label: t[value],
            value,
            default: value === kind,
          })),
        ),
    ),
  ];

  let choices: Array<{ name: string; value: string }> = [];
  try {
    choices = await getZzzScheduleAutocompleteChoices(db, kind, targetUserId, accountIndex, locale);
  } catch {
    // The period menu is left out; the rest still works.
  }
  if (choices.length) {
    rows.push(
      new ActionRowBuilder<StringSelectMenuBuilder>().addComponents(
        new StringSelectMenuBuilder()
          .setCustomId(`zrec-period:${kind}:${ownerId}:${targetUserId}:${accountIndex}`)
          .setPlaceholder(t.period)
          .addOptions(
            choices.slice(0, 25).map((choice) => ({
              label: choice.name.slice(0, 100),
              value: choice.value,
              default: choice.value === context.value,
            })),
          ),
      ),
    );
  }

  const buffId = `zrec-buff:${kind}:${targetUserId}:${accountIndex}:${zzzPeriodId(kind, data, context.value === "2" ? 2 : 1)}`;
  if (recordBuffs(kind, data, locale).length && buffId.length <= 100) {
    rows.push(
      new ActionRowBuilder<ButtonBuilder>().addComponents(
        new ButtonBuilder().setCustomId(buffId).setLabel(t.buffs).setStyle(ButtonStyle.Primary),
      ),
    );
  }
  return rows;
}

function plain(text: unknown): string {
  return String(text ?? "")
    .replace(/<[^>]+>/g, "")
    .replace(/\\n/g, "\n")
    .trim();
}

/** Every buff of a record, with where it applies; same buff on several battles is listed once. */
export function recordBuffs(
  kind: ZzzHistoryKind,
  data: any,
  locale: string,
): Array<{ name: string; text: string; where: string[] }> {
  const t = recordControlText(locale);
  const found = new Map<string, { name: string; text: string; where: string[] }>();
  const add = (buff: any, where: string) => {
    const name = plain(buff?.name ?? buff?.title);
    if (!name) return;
    const text = plain(buff?.desc ?? buff?.text);
    const key = `${name}\n${text}`;
    const entry = found.get(key) ?? { name, text, where: [] };
    if (where && !entry.where.includes(where)) entry.where.push(where);
    found.set(key, entry);
  };
  if (kind === "deadly") {
    for (const [list, hard] of [
      [data?.hard_list, true],
      [data?.list, false],
    ] as const)
      for (const battle of Array.isArray(list) ? list : []) {
        const boss = plain(battle?.boss?.[0]?.name);
        const where = hard ? [t.hard, boss].filter(Boolean).join(" · ") : boss;
        for (const buff of Array.isArray(battle?.buffer) ? battle.buffer : [battle?.buffer]) add(buff, where);
      }
  } else {
    const info = data?.hadal_info_v2 ?? {};
    const layers: Array<[string, any]> = [
      ["5", info.fitfh_layer_detail ?? info.fifth_layer_detail],
      ["4", info.fourth_layer_detail],
    ];
    for (const [number, layer] of layers) {
      if (!layer) continue;
      const label = `${t.frontier} ${number}`;
      add(layer.buffer, label);
      (layer.layer_challenge_info_list ?? []).forEach((node: any, index: number) =>
        add(node?.buffer, `${label} · ${t.node} ${index + 1}`),
      );
    }
  }
  return [...found.values()];
}

/** The buff list for the "view buffs" button, read from the saved record. */
export async function buildRecordBuffEmbed(
  db: any,
  locale: string,
  kind: ZzzHistoryKind,
  targetUserId: string,
  accountIndex: number,
  periodId: string,
): Promise<EmbedBuilder | null> {
  const entry = (await listZzzHistory(db, kind, targetUserId, accountIndex)).find(
    (item) => item.periodId === periodId,
  );
  const buffs = entry ? recordBuffs(kind, entry.data, locale) : [];
  if (!buffs.length) return null;
  const t = recordControlText(locale);
  return new EmbedBuilder()
    .setTitle(`${t[kind]}${entry?.periodNumber != null ? ` · ${entry.periodNumber}` : ""}`)
    .setColor("#26262a")
    .addFields(
      buffs.slice(0, 25).map((buff) => ({
        name: buff.name.slice(0, 256),
        value: [buff.where.length ? `-# ${buff.where.join("、")}` : "", buff.text || "—"]
          .filter(Boolean)
          .join("\n")
          .slice(0, 1024),
      })),
    );
}
