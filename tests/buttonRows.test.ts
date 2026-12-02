import {
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  StringSelectMenuBuilder,
} from "discord.js";
import { packButtonRows } from "../src/utilities/core/buttonRows.js";

const buttons = (...ids: string[]) =>
  new ActionRowBuilder<ButtonBuilder>().addComponents(
    ids.map((id) =>
      new ButtonBuilder()
        .setCustomId(id)
        .setLabel(id)
        .setStyle(ButtonStyle.Secondary),
    ),
  );
const ids = (rows: any[]) =>
  rows.map((row) => row.components.map((c: any) => c.data.custom_id));

it("puts the character view's four buttons on one row", () => {
  expect(
    ids(packButtonRows([buttons("rank"), buttons("teams", "gear"), buttons("home")])),
  ).toEqual([["rank", "teams", "gear", "home"]]);
});
it("starts a new row past five and leaves select rows alone", () => {
  const select = new ActionRowBuilder<StringSelectMenuBuilder>().addComponents(
    new StringSelectMenuBuilder().setCustomId("pick").addOptions({ label: "a", value: "a" }),
  );
  const packed = packButtonRows<any>([
    buttons("a", "b", "c"),
    buttons("d", "e", "f"),
    select,
    buttons("g"),
  ]);
  expect(packed).toHaveLength(4);
  expect(packed[2]).toBe(select);
});
