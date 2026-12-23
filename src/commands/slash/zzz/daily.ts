import { commandTipContent } from "../../../utilities/core/commandTips.js";
import {
  resolveDailySignIn,
  dailyAwardAt,
  normalizeDailyInfo,
  type DailyInfo,
  type DailyRewards,
} from "../../../utilities/core/dailyRewards.js";
import {
  AttachmentBuilder,
  ChatInputCommandInteraction,
  SlashCommandBuilder,
  EmbedBuilder,
  MessageFlags,
  LocalizationMap,
  Client,
} from "discord.js";
import {
  buildZZZDailyCard,
  type ZZZDailyCardPayload,
} from "../../../utilities/canvas/dailyCard.js";
import { getRandomColor, getUserLang } from "../../../utilities/utilities.js";
import { QuickDB } from "quick.db";
import {
  getLegacyAccounts,
  markGeneralInvalid,
  restoreGeneralValidity,
} from "../../../utilities/accountStore.js";
import {
  createZzzDailyClient,
  getZzzClientLanguage,
} from "../../../utilities/zzz/clientFactory.js";
import {
  isExplicitAuthenticationError,
  isDailyRoleMissingError,
} from "../../../utilities/zzz/autoDailyAuth.js";
import { getDailyMissingRoleKey } from "../../../utilities/core/dailyAuthState.js";
import { isConnectionError } from "../../../utilities/core/connectionError.js";
import { buildDailySignInPresentation } from "../../../utilities/zzz/dailyPresentation.js";
import { automationText } from "../../../utilities/settings/automationCopy.js";
import {
  blockExpiredAccount,
  inspectAccountAccess,
} from "../../../utilities/accountAccess.js";

/** Lossless (quality 100): the same pixels as PNG in a smaller upload. */
const CARD_FORMAT = "webp" as const;

function dailyCardPayload(
  nickname: string,
  uid: string,
  info: DailyInfo,
  rewards: DailyRewards,
  tr: any,
): ZZZDailyCardPayload {
  const presentation = buildDailySignInPresentation(info, rewards.awards);
  const signedDay = presentation.signedDays;
  const todaySign = dailyAwardAt(info, rewards);
  const tmrSign = dailyAwardAt(info, rewards, 1);
  return {
    nickname,
    uid,
    status: "success",
    rewardName: todaySign?.name || "",
    rewardIcon: todaySign?.icon,
    rewardCount: todaySign?.cnt,
    totalDays: signedDay,
    shortSignDay: signedDay,
    signCntMissed: presentation.missedDays,
    tomorrowRewardName: tmrSign?.name,
    tomorrowRewardIcon: tmrSign?.icon,
    tomorrowRewardCount: tmrSign?.cnt,
    labelTodayReward: tr("card_TodayReward"),
    labelCheckedIn: tr("daily_Signed"),
    labelTomorrowReward: tr("card_TomorrowReward"),
    labelMonthSignIn: tr("card_MonthSignIn"),
    labelMonthMissed: tr("card_MonthMissed"),
  };
}

/** The card prints the minute (Taipei is a whole-hour offset), so equal keys mean equal images. */
function cardKey(payload: ZZZDailyCardPayload, now: Date) {
  return `${Math.floor(now.getTime() / 60_000)}|${JSON.stringify(payload)}`;
}

export default {
  data: new SlashCommandBuilder()
    .setName("daily")
    .setDescription("Daily check-in")
    .setNameLocalizations({
      "zh-TW": "每日簽到",
    } as LocalizationMap)
    .setDescriptionLocalizations({
      "zh-TW": "領取每日簽到獎勵",
      vi: "Nhận phần thưởng điểm danh hằng ngày",
      fr: "Obtenez des récompenses de connexion quotidiennes",
    } as LocalizationMap)
    .addStringOption((option) =>
      option
        .setName("account")
        .setDescription("Account")
        .setNameLocalizations({
          "zh-TW": "帳號",
          vi: "tàikhoản",
          fr: "compte",
        } as LocalizationMap)
        .setRequired(false)
        .setAutocomplete(true),
    ),

  async execute(
    client: Client,
    interaction: ChatInputCommandInteraction,
    args: any[],
    tr: any,
    db: QuickDB,
    emoji: any,
  ) {
    // The account lookups and the first status read run while Discord acknowledges.
    // Every reply waits for the acknowledgement, and a failed one still ends the command.
    const deferred = interaction.deferReply({ flags: MessageFlags.Ephemeral });
    deferred.catch(() => {});
    const reply = async (payload: Parameters<typeof interaction.editReply>[0]) => {
      await deferred;
      return interaction.editReply(payload);
    };

    const hintLocale =
      (await getUserLang(interaction.user.id)) || interaction.locale;
    const hint = commandTipContent(interaction, "daily", hintLocale);
    // Reject cached automatic options without signing in or opening a settings panel.
    if (
      ["autosign", "time", "tag", "notify_type"].some(
        (name) => interaction.options.getString(name) != null,
      )
    ) {
      return reply({
        content: automationText(hintLocale, "hintDaily"),
      });
    }
    const user = interaction.options.getUser("user") ?? interaction.user;
    const accountOwnerId = user.id;
    const haveAccount = await getLegacyAccounts(db as any, accountOwnerId);
    if (!haveAccount.length) {
      return reply({
        embeds: [
          new EmbedBuilder()
            .setConfig("#E76161", "sob")
            .setTitle(tr("daily_NonAccount"))
            .setDescription(tr("daily_NonAccountDesc")),
        ],
      });
    }

    const accountOption = interaction.options.getString("account");
    const accountIndex = accountOption === null ? 0 : Number(accountOption);
    const account =
      Number.isInteger(accountIndex) && accountIndex >= 0
        ? haveAccount[accountIndex]
        : undefined;
    if (!account?.cookie || !account.uid) {
      return reply({
        embeds: [
          new EmbedBuilder()
            .setColor("#E76161")
            .setTitle(tr("daily_NonAccount"))
            .setDescription(tr("daily_NonAccountDesc")),
        ],
      });
    }

    const nickname = account.nickname || "Unknown";
    const access = {
      ownerId: accountOwnerId,
      accountIndex,
      account,
    };
    // Same check as blockExpiredAccount, which answers through the acknowledged reply.
    if ((await inspectAccountAccess(db as any, access)).status === "expired") {
      await deferred;
      if (await blockExpiredAccount(interaction, db, access)) return;
    }
    const locale = await getUserLang(accountOwnerId);
    const zzz = createZzzDailyClient({
      cookie: account.cookie,
      lang: getZzzClientLanguage(locale || interaction.locale),
    });
    const uid = String(account.uid);
    // A success card is predictable from the pre-claim status (the claim adds today's day),
    // so it renders while the POST is in flight; it is used only if the outcome matches.
    let predicted: Promise<{ key: string; card: Promise<Buffer> } | null> =
      Promise.resolve(null);
    let rewards;
    let res;
    try {
      const result = await resolveDailySignIn(zzz.daily, {
        prefetchRewards: true,
        skipRewardsWhenSigned: true,
        beforeClaim: async (before, table) => {
          predicted = table.then((rewards) => {
            if (!rewards) return null;
            const now = new Date();
            const payload = dailyCardPayload(
              nickname,
              uid,
              normalizeDailyInfo(before, before),
              rewards,
              tr,
            );
            const card = buildZZZDailyCard(payload, { now, format: CARD_FORMAT });
            card.catch(() => {});
            return { key: cardKey(payload, now), card };
          });
          predicted.catch(() => {});
          // Claim only after Discord acknowledged, as before.
          await deferred;
        },
      });
      await db.delete(
        getDailyMissingRoleKey(
          accountOwnerId,
          String(account.cookie),
          String(account.uid),
        ),
      );
      rewards = result.rewards;
      res = { info: result.info };
      const status = result.status;
      await restoreGeneralValidity(
        db as any,
        accountOwnerId,
        String(account.uid),
      );
      if (status === "already_signed") {
        return reply({
          content: hint,
          embeds: [
            new EmbedBuilder().setColor("#A2CDB0").setTitle(tr("daily_Signed")),
          ],
        });
      }
    } catch (error: any) {
      await deferred;
      const authenticationError = isExplicitAuthenticationError(error);
      if (authenticationError) {
        await markGeneralInvalid(
          db as any,
          accountOwnerId,
          String(account.uid),
        );
      }
      return interaction.editReply({
        embeds: [
          new EmbedBuilder()
            .setColor("#E76161")
            .setTitle(tr("daily_Failed"))
            .setDescription(
              authenticationError
                ? tr("daily_AuthExpiredDesc")
                : isDailyRoleMissingError(error)
                  ? tr("daily_MissingRoleDesc")
                  : isConnectionError(error)
                    ? tr("daily_ConnectionFailedDesc")
                    : String(error?.message || error),
            ),
        ],
      });
    }

    const signedInfo = res.info;
    const todaySign = dailyAwardAt(signedInfo, rewards);

    try {
      const now = new Date();
      const payload = dailyCardPayload(nickname, uid, signedInfo, rewards, tr);
      const guess = await predicted.catch(() => null);
      const render = () =>
        buildZZZDailyCard(payload, { now, format: CARD_FORMAT });
      const cardBuf =
        guess && guess.key === cardKey(payload, now)
          ? await guess.card.catch(render)
          : await render();
      await interaction.editReply({
        content: hint,
        files: [
          new AttachmentBuilder(cardBuf, { name: `daily-zzz.${CARD_FORMAT}` }),
        ],
      });
    } catch (e) {
      // Fallback to embed
      await interaction.editReply({
        content: hint,
        embeds: [
          new EmbedBuilder()
            .setColor(getRandomColor() as any)
            .setTitle(`${nickname} (${account.uid}) ${tr("daily_SignSuccess")}`)
            .setThumbnail(todaySign?.icon || null)
            .setDescription(
              todaySign
                ? tr("daily_Description", {
                    a: `${todaySign.name} ×${todaySign.cnt}`,
                  })
                : null,
            ),
        ],
      });
    }
  },
};
