import { client } from "../../../index.js";
import {
  EmbedBuilder,
  AttachmentBuilder,
  ChatInputCommandInteraction,
  User,
} from "discord.js";
import { ZenlessZoneZero } from "@yeci226/hoyoapi";
import { drawQueue, drawTimeoutNotifier } from "../../canvas/drawQueue.js";
import {
  getRandomColor,
  drawInQueueReply,
  getUserLang,
  failedReply,
} from "../../utilities.js";
import { toI18nLang } from "../../core/i18n.js";
import { drawShiyuCard } from "./card.js";
import { saveShiyuHistory } from "../recordCache.js";
import { buildRecordControls } from "../recordControls.js";

export async function handleShiyuDraw(
  interaction: any,
  tr: (key: string, args?: any) => string,
  user: User,
  zzz: ZenlessZoneZero,
  schedule: number,
  options: {
    db?: any;
    dataOverride?: any;
    accountIndex?: number;
    targetUserId?: string;
    locale?: string;
    ownerId?: string;
    scheduleValue?: string;
  } = {},
) {
  const drawTask = async () => {
    try {
      await interaction.editReply({
        embeds: [
          new EmbedBuilder()
            .setTitle(tr("Searching"))
            .setColor(getRandomColor() as any)
            .setImage(
              "https://static.wikia.nocookie.net/zenless-zone-zero/images/b/bb/Bangboo_Net_Loading.gif",
            ),
        ],
      });

      // Request
      const userLocale =
        options.locale ||
        (await getUserLang(interaction.user.id)) ||
        toI18nLang(interaction.locale) ||
        "en";
      const hadalData =
        options.dataOverride ?? (await zzz.record.hadalInfo(schedule));
      if (!hadalData?.hadal_info_v2?.fourth_layer_detail)
        return failedReply(interaction, tr("NonData"), tr("NonDataDesc"));
      if (!options.dataOverride && options.db && options.targetUserId) {
        try {
          await saveShiyuHistory(
            options.db,
            options.targetUserId,
            options.accountIndex ?? 0,
            schedule,
            hadalData,
          );
        } catch (cacheError) {
          console.warn("[shiyu] failed to save history", cacheError);
        }
      }

      // Generate
      const imageBuffer = await drawShiyuCard(userLocale, hadalData);

      if (!imageBuffer) throw new Error(tr("profile_NoImageData"));

      const image = new AttachmentBuilder(imageBuffer, {
        name: `Shiyu_${zzz.uid}.png`,
      });

      const components =
        options.db && options.ownerId && options.targetUserId
          ? await buildRecordControls(
              options.db,
              userLocale,
              {
                kind: "shiyu",
                ownerId: options.ownerId,
                targetUserId: options.targetUserId,
                accountIndex: options.accountIndex ?? 0,
                value: options.scheduleValue ?? String(schedule),
              },
              hadalData,
            ).catch(() => [])
          : [];
      interaction.editReply({
        embeds: [],
        // A redraw from the controls replaces the old image instead of adding one.
        attachments: [],
        files: [image],
        components,
      });
    } catch (error: any) {
      if (error?.code == "-501000") {
        interaction.editReply({
          embeds: [
            new EmbedBuilder()
              .setTitle(tr("note_Error"))
              .setColor("#E76161")
              .setImage(
                "https://media.discordapp.net/attachments/1149960935654559835/1258313139078955039/image.png",
              )
              .setDescription(
                tr("note_Error_Description") + "\n\n" + `\`${error.message}\``,
              ),
          ],
        });
      } else {
        interaction.editReply({
          embeds: [
            new EmbedBuilder()
              .setColor("#E76161")
              .setTitle(tr("DrawError"))
              .setDescription(`\`${error}\``)
              .setThumbnail(
                "https://static.wikia.nocookie.net/zenless-zone-zero/images/0/02/Sticker_Set_1_Anby_sob.png",
              ),
          ],
        });
      }
    }
  };

  drawQueue.push(drawTask, drawTimeoutNotifier(interaction, tr));

  if (drawQueue.length !== 1) {
    drawInQueueReply(
      interaction,
      tr("DrawInQueue", { position: drawQueue.length - 1 }),
    );
  }
}
