import { ActionRowBuilder, ButtonBuilder } from "discord.js";

const isButtonRow = (row: unknown): row is ActionRowBuilder<ButtonBuilder> =>
  row instanceof ActionRowBuilder &&
  row.components.length > 0 &&
  row.components.every((component) => component instanceof ButtonBuilder);

/** Merge neighbouring button-only rows while they fit Discord's 5 per row. */
export function packButtonRows<T>(rows: T[]): T[] {
  const packed: unknown[] = [];
  for (const row of rows) {
    const last = packed[packed.length - 1];
    if (
      isButtonRow(last) &&
      isButtonRow(row) &&
      last.components.length + row.components.length <= 5
    ) {
      packed[packed.length - 1] =
        new ActionRowBuilder<ButtonBuilder>().addComponents(
          ...last.components,
          ...row.components,
        );
    } else packed.push(row);
  }
  return packed as T[];
}
