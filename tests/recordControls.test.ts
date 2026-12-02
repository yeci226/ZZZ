import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, test } from "@jest/globals";
import { saveDeadlyHistory, saveShiyuHistory, zzzPeriodId } from "../src/utilities/zzz/recordCache";
import {
  buildRecordBuffEmbed,
  buildRecordControls,
  parseRecordControlId,
  recordBuffs,
  validRecordValue,
} from "../src/utilities/zzz/recordControls";

const DIR = path.resolve("previews", "record-cards");
const deadlyRaw = JSON.parse(readFileSync(path.join(DIR, "deadly-p49.json"), "utf8"));
const deadly = deadlyRaw.data ?? deadlyRaw;
const shiyu = JSON.parse(readFileSync(path.join(DIR, "shiyu-history.json"), "utf8")).entries[0].data;

function fakeDb() {
  const store = new Map<string, any>();
  return {
    get: async (key: string) => store.get(key),
    set: async (key: string, value: any) => void store.set(key, value),
  };
}
const OWNER = "283946584461410305";
const TARGET = "111111111111111111";

describe("record card controls", () => {
  test("deadly: kind select, period select and buff button, all with parseable ids", async () => {
    const db = fakeDb();
    await saveDeadlyHistory(db as any, TARGET, 0, 1, deadly);
    const rows = await buildRecordControls(
      db,
      "tw",
      { kind: "deadly", ownerId: OWNER, targetUserId: TARGET, accountIndex: 0, value: "1" },
      deadly,
    );
    const json = rows.map((row) => row.toJSON() as any);
    expect(json).toHaveLength(3);
    const [kind, period, buff] = json.map((row) => row.components[0]);
    expect(kind.options.map((o: any) => [o.value, o.default])).toEqual([
      ["deadly", true],
      ["shiyu", false],
    ]);
    expect(parseRecordControlId(kind.custom_id)).toMatchObject({ action: "kind", ownerId: OWNER, targetUserId: TARGET });
    expect(period.options.filter((o: any) => o.default).map((o: any) => o.value)).toEqual(["1"]);
    expect(period.options.length).toBeGreaterThanOrEqual(3);
    for (const option of period.options) expect(validRecordValue("deadly", option.value)).toBe(true);
    expect(parseRecordControlId(period.custom_id)).toMatchObject({ action: "period", kind: "deadly", accountIndex: 0 });
    const parsed = parseRecordControlId(buff.custom_id)!;
    expect(parsed).toMatchObject({ action: "buff", kind: "deadly", periodId: zzzPeriodId("deadly", deadly, 1) });
    for (const row of json) expect(row.components[0].custom_id.length).toBeLessThanOrEqual(100);

    const embed = await buildRecordBuffEmbed(db, "tw", "deadly", TARGET, 0, parsed.periodId!);
    const fields = embed!.toJSON().fields!;
    expect(fields.length).toBeGreaterThan(0);
    for (const field of fields) {
      expect(field.value).not.toMatch(/<color|\\n/);
      expect(field.value.length).toBeLessThanOrEqual(1024);
    }
  });

  test("shiyu: buffs are listed once with every place they apply", async () => {
    const db = fakeDb();
    await saveShiyuHistory(db as any, TARGET, 0, 1, shiyu);
    const buffs = recordBuffs("shiyu", shiyu, "tw");
    expect(buffs.length).toBeGreaterThan(0);
    expect(new Set(buffs.map((b) => b.name + b.text)).size).toBe(buffs.length);
    const embed = await buildRecordBuffEmbed(db, "tw", "shiyu", TARGET, 0, zzzPeriodId("shiyu", shiyu, 1));
    expect(embed).not.toBeNull();
  });

  test("no battle details: no buff button; unknown period: no embed", async () => {
    const db = fakeDb();
    const rows = await buildRecordControls(
      db,
      "en",
      { kind: "deadly", ownerId: OWNER, targetUserId: TARGET, accountIndex: 0, value: "1" },
      { ...deadly, list: [], hard_list: [] },
    );
    expect(rows).toHaveLength(2);
    expect(await buildRecordBuffEmbed(db, "en", "deadly", TARGET, 0, "nope")).toBeNull();
  });

  test("rejects malformed ids and values", () => {
    expect(parseRecordControlId("zrec-kind:abc:1:0")).toBeNull();
    expect(parseRecordControlId("zrec-period:other:1:2:0")).toBeNull();
    expect(parseRecordControlId("zrec-buff:deadly:1:0")).toBeNull();
    expect(validRecordValue("deadly", "history:shiyu:60")).toBe(false);
    expect(validRecordValue("deadly", "3")).toBe(false);
  });
});
