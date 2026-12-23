import { getAccountGameRoles } from "./gameRoles.js";
import { normalizeCodes } from "./core/redeemEngine.js";
import { client } from "../index.js";
import axios from "axios";
import crypto from "crypto";
import emoji from "../assets/emoji.js";
import {
  EmbedBuilder,
  MessageFlags,
  ChatInputCommandInteraction,
} from "discord.js";
import Logger from "./core/logger.js";
import { stripEphemeralFlagForEdit } from "./shared/index.js";
import { getInteractiveAccountAccess, notifyExpiredAccount } from "./accountAccess.js";
import { LanguageEnum, HoyoAPIError, Hoyolab } from "@yeci226/hoyoapi";
import {
  createZzzClient,
  getZzzClientLanguage,
} from "./zzz/clientFactory.js";
import { loadImage } from "@napi-rs/canvas";
import {
  upsertHoyolab,
  upsertCharacter,
  extractLtuidFromCookie,
  fallbackBucketKey,
  getLegacyAccountAtIndex,
  updateLegacyAccountAtIndex,
  restoreGeneralValidity,
  type AuthScope,
} from "./accountStore.js";
import {
  clearRedeemCookieState,
  clearRedeemCookieStateAfterLogin,
  migrateLegacyRedeemCookieState,
  setRedeemCookieInvalid,
  setRedeemNeedsCookieUpdate,
} from "./core/redeemCookieState.js";
import { isExplicitAuthenticationError } from "./zzz/autoDailyAuth.js";
// Use client.db directly in functions to avoid static capture issues
const BASE_URL = "https://bbs-api-os.hoyolab.com/community/post/wapi/";

declare global {
  var replyOrfollowUp: (
    interaction: ChatInputCommandInteraction,
    ...args: any[]
  ) => Promise<any>;
}

const zzzStaticUrl = "https://act-webstatic.hoyoverse.com/game_record/zzz";
const zzzStaticUrl2 = "https://act-webstatic.hoyoverse.com/game_record/nap";
const zzzStaticUrl3 = "https://act-webstatic.hoyoverse.com/game_record/zzzv2";
const squareUrl = `${zzzStaticUrl}/role_square_avatar/role_square_avatar_`;
const squareUrl2 = `${zzzStaticUrl2}/role_square_avatar/role_square_avatar_`;
const squareUrl3 = `${zzzStaticUrl3}/role_square_avatar/role_square_avatar_`;

export async function getAvatarUrl(agentId: string) {
  let url = squareUrl3 + `${agentId}.png`;
  try {
    await loadImage(url);
    return url;
  } catch {
    try {
      url = squareUrl2 + `${agentId}.png`;
      await loadImage(url);
      return url;
    } catch {
      return squareUrl + `${agentId}.png`;
    }
  }
}

export async function getNewsList(lang: string, type: number) {
  return await axios({
    headers: {
      "x-rpc-app_version": "2.43.0",
      "x-rpc-client_type": 4,
      "X-Rpc-Language": lang,
    },
    method: "get",
    url: BASE_URL + "getNewsList",
    params: { gids: 8, page_size: 25, type: type },
  }).then((response) => response.data);
}

export async function getPostFull(lang: string, postId: string) {
  return await axios({
    headers: {
      "x-rpc-app_version": "2.43.0",
      "x-rpc-client_type": 4,
      "X-Rpc-Language": lang,
    },
    method: "get",
    url: BASE_URL + "getPostFull",
    params: { gids: 8, post_id: postId },
  }).then((response) => response.data.data);
}

export async function parsePostContent(content: string) {
  content = content.replace(/<br\s*\/?>/g, "\n");
  content = content.replace(/<p[^>]*>/g, "\n");
  content = content.replace(/<\/p>/g, "");
  content = content.replace(/<\/?strong[^>]*>/g, "**");
  content = content.replace(/<\/?em[^>]*>/g, "*");
  content = content.replace(/<\/?span[^>]*>/g, "");
  content = content.replace(/<\/?div[^>]*>/g, "");
  content = content.replace(/<\/?img[^>]*>/g, "");
  content = content.replace(/<h4[^>]*>/g, "\n### ");
  content = content.replace(/<\/h4>/g, "");
  content = content.replace(/<h3[^>]*>/g, "\n## ");
  content = content.replace(/<\/h3>/g, "");
  content = content.replace(/&gt;/g, ">");
  content = content.replace(/&lt;/g, "<");
  content = content.replace(/&nbsp;/g, " ");

  content = content.replace(
    /<([a-z]+)\s+(?:[^>]*?\s+)?href="([^"]*)"[^>]*>(.*?)<\/\1>/gi,
    (match, tag, href, text) =>
      href == text ? `${emoji.link}${href}` : `${emoji.link}[${text}](${href})`,
  );

  content = content.replace(
    /<iframe[^>]*src="([^"]*)"[^>]*><\/iframe>/gi,
    (match, p1) => `### ${emoji.link}[影片](${p1})`,
  );

  content = content.replace(/\s*class="[^"]*"/g, "");
  // content = content.replace(/\n\s*\n/g, "\n");

  return content;
}

let _redeemCodesCache: { data: any[]; timestamp: number } | null = null;
let _redeemCodesFetch: Promise<any[]> | null = null;
let _redeemCodesWarmer: ReturnType<typeof setInterval> | undefined;
let _redeemCodesWarmFailing = false;
export const REDEEM_CODES_CACHE_TTL = 10 * 60 * 1000; // 10 minutes
// Refresh before the TTL ends so a served list is never older than it is today.
export const REDEEM_CODES_WARM_AGE = 8 * 60 * 1000;
const REDEEM_CODES_KEY = "redeemCodesCacheV2";

const isFreshCodes = (entry: any, maxAge = REDEEM_CODES_CACHE_TTL) =>
  !!entry && Array.isArray(entry.data) && Date.now() - Number(entry.timestamp) < maxAge;

/**
 * Cached list only, never the network: the in-process copy, else the copy any
 * cluster saved in the shared database, when either is younger than the TTL.
 */
export async function peekRedeemCodes(): Promise<any[] | null> {
  if (isFreshCodes(_redeemCodesCache)) return _redeemCodesCache!.data;
  const saved = await client.db.get(REDEEM_CODES_KEY).catch(() => null);
  if (!isFreshCodes(saved)) return null;
  try {
    _redeemCodesCache = { data: normalizeCodes(saved.data), timestamp: Number(saved.timestamp) };
    return _redeemCodesCache.data;
  } catch { return null; }
}

function fetchRedeemCodes(): Promise<any[]> {
  // One request per process at a time; callers arriving meanwhile share it.
  _redeemCodesFetch ??= (async () => {
    const { data } = await axios.get("https://hoyo-codes.seria.moe/codes?game=nap", { timeout: 10000 });
    const codes = normalizeCodes(data.codes);
    _redeemCodesCache = { data: codes, timestamp: Date.now() };
    await client.db.set(REDEEM_CODES_KEY, _redeemCodesCache);
    return codes;
  })().finally(() => { _redeemCodesFetch = null; });
  return _redeemCodesFetch;
}

/** Keeps the shared copy younger than REDEEM_CODES_WARM_AGE; clusters coordinate through the database. */
function startRedeemCodesWarmer() {
  if (_redeemCodesWarmer) return;
  _redeemCodesWarmer = setInterval(async () => {
    try {
      const saved = _redeemCodesFetch ? null : await client.db.get(REDEEM_CODES_KEY);
      if (_redeemCodesFetch || isFreshCodes(saved, REDEEM_CODES_WARM_AGE)) return;
      await fetchRedeemCodes();
      _redeemCodesWarmFailing = false;
    } catch {
      if (!_redeemCodesWarmFailing) new Logger("Utilities").error("兌換碼來源背景更新失敗，下次查詢時重試");
      _redeemCodesWarmFailing = true;
    }
  }, 60 * 1000);
  _redeemCodesWarmer.unref?.();
}

/** `fresh` always asks the source (auto-redeem discovery); the fallback on failure is the same. */
export async function getRedeemCodes(options: { fresh?: boolean } = {}) {
  startRedeemCodesWarmer();
  const cached = options.fresh ? null : await peekRedeemCodes();
  if (cached) return cached;

  const saved = _redeemCodesCache || await client.db.get(REDEEM_CODES_KEY);
  try {
    return await fetchRedeemCodes();
  } catch (error) {
    new Logger("Utilities").error("兌換碼來源暫時無法使用，保留最後有效清單");
    if (saved) return normalizeCodes(saved.data);
    throw error;
  }
}

export function secondsToHms(d: number | string, tr: (key: string) => string) {
  d = Number(d);
  var h = Math.floor(d / 3600);
  var m = Math.floor((d % 3600) / 60);
  var s = Math.floor((d % 3600) % 60);

  var hDisplay = h > 0 ? h.toString().padStart(2, "0") + tr("Hour") : "";
  var mDisplay = m > 0 ? m.toString().padStart(2, "0") + tr("Minute") : "";
  var sDisplay = s > 0 ? s.toString().padStart(2, "0") + tr("Second") : "";

  if (!hDisplay && !mDisplay && !sDisplay) {
    sDisplay = "已完成";
  }

  return hDisplay + mDisplay + sDisplay;
}

export async function getUserUid(userId: string, accountIndex: number) {
  const account = await getLegacyAccountAtIndex(client.db as any, userId, accountIndex);
  return account?.uid || null;
}

export async function getUserCookie(userId: string, accountIndex: number) {
  const account = await getLegacyAccountAtIndex(client.db as any, userId, accountIndex);
  return account?.cookie || null;
}

export async function getUserLang(userId: string) {
  const langKey = `${userId}.locale`;

  const lang = await client.db.get(langKey);
  return lang || null;
}

export function getRandomColor() {
  const letters = "0123456789ABCDEF";
  let color = "#";
  for (let i = 0; i < 6; i++) {
    const index = Math.floor(Math.random() * letters.length) % letters.length;
    color += letters[index];
  }

  const isValidHex = /^#[0-9A-F]{6}$/i.test(color);
  if (!isValidHex) return "#000000";

  return color;
}

const color = {
  0: "#AAC8A7",
  60: "#C3EDC0",
  100: "#FDFFAE",
  140: "#FFCF96",
  180: "#FF8080",
  220: "#BB2525",
};

export function getStaminaColor(stamina: number) {
  let selectedColor = null;

  for (const key of Object.keys(color)) {
    const numKey = parseInt(key);
    if (stamina >= numKey) selectedColor = color[numKey as keyof typeof color];
  }

  return selectedColor;
}

export async function drawInQueueReply(
  interaction: ChatInputCommandInteraction,
  title = "",
) {
  return interaction.editReply({
    embeds: [
      new EmbedBuilder()
        .setTitle(title)
        .setThumbnail(
          "https://static.wikia.nocookie.net/zenless-zone-zero/images/b/bb/Bangboo_Net_Loading.gif",
        ),
    ] as any,
    fetchReply: true,
  } as any);
}

export async function failedReply(
  interaction: ChatInputCommandInteraction,
  title = "",
  description = "",
) {
  const embed = new EmbedBuilder().setTitle(title).setConfig("#E76161", "sob");

  if (description) embed.setDescription(description);

  return replyOrfollowUp(interaction, {
    embeds: [embed],
    flags: MessageFlags.Ephemeral,
    fetchReply: true,
  } as any);
}

// const dotggCharacterUrl =
//   "https://api.dotgg.gg/cgfw/getgacha?game=zenless&type=characters";

// export async function getCharacterData(characterId) {
//   const response = await axios.get(dotggCharacterUrl);
//   const character = response.data.find(
//     (character) => character.id == characterId
//   );

//   return {
//     id: character.id,
//     name: character.name,
//     fullName: character.fullName,
//     iconUrl: `https://static.dotgg.gg/zenless/${character.icon}`,
//     faction: character.faction,
//   };
// }

const languageMapping = {
  tw: LanguageEnum.TRADIIONAL_CHINESE,
  cn: LanguageEnum.SIMPLIFIED_CHINESE,
  vi: LanguageEnum.VIETNAMESE,
  jp: LanguageEnum.JAPANESE,
  kr: LanguageEnum.KOREAN,
  fr: LanguageEnum.FRENCH,
  default: LanguageEnum.ENGLISH,
};

export async function setupDefaultLang(userId: string, userSystemLang: string) {
  const langMap = {
    "zh-TW": "tw",
    "zh-CN": "cn",
    ja: "jp",
    ko: "kr",
  } as Record<string, string>;

  const langCode = langMap[userSystemLang] || userSystemLang;

  if (languageMapping[langCode as keyof typeof languageMapping])
    await client.db.set(`${userId}.locale`, langCode);
}

export async function getUserHoyolabData(
  interaction: ChatInputCommandInteraction,
  tr: (key: string, args?: any) => string,
  userId: string,
  userLang?: string,
  accountIndex = 0,
) {
  const access = await getInteractiveAccountAccess(interaction, client.db, { ownerId: userId, accountIndex });
  if (!userLang) userLang = await getUserLang(userId);
  if (access.status === "expired") {
    await notifyExpiredAccount(interaction, { ownerId: userId, accountIndex, locale: userLang });
    return null;
  }
  const { cookie, uid } = access.account ?? {};

  const getLanguage = (locale: any) =>
    languageMapping[locale as keyof typeof languageMapping] ||
    languageMapping.default;
  const lang = userLang
    ? getLanguage(userLang)
    : getLanguage(interaction.locale);

  try {
    const hoyolab = new Hoyolab({ cookie, lang, uid } as any);
    const gameRecord = await hoyolab.gameRecordCard();
    const filteredData = (gameRecord as any).filter(
      (item: any) => item.game_id === 8,
    );

    return filteredData.find((item: any) => String(item.game_role_id) === String(uid)) ?? null;
  } catch (error) {
    const isHoyoAPIError = error instanceof HoyoAPIError;
    const errorCode = isHoyoAPIError ? (error.code ?? error) : error;

    checkAccount(
      interaction,
      tr,
      userId,
      isHoyoAPIError && error.code == 10035
        ? {
            ErrorCode: error.code,
          }
        : {
            hasCookie: cookie != null,
            Lang: lang,
            hasUid: uid != null,
            ErrorCode: errorCode,
          },
    );
    return null;
  }
}

export async function getBangbooData(bangbooId: string) {
  try {
    const { resolveGachaBangbooIcon } = await import("./zzz/gachaBangbooIcons.js");
    const iconUrl = await resolveGachaBangbooIcon(bangbooId)
      ?? `https://act-webstatic.hoyoverse.com/game_record/zzz/bangboo_square_avatar/bangboo_square_avatar_${bangbooId}.png`;
    return {
      id: bangbooId,
      iconUrl: iconUrl,
    };
  } catch (error) {
    console.log(error);
    return null;
  }
}

export async function getWeaponData(weaponId: string) {
  try {
    // Fallback to official CDN for weapon
    const iconUrl = `https://act-webstatic.hoyoverse.com/game_record/zzz/weapon_square_avatar/weapon_square_avatar_${weaponId}.png`;
    return {
      id: weaponId,
      iconUrl: iconUrl,
    };
  } catch (error) {
    console.log(error);
    return null;
  }
}

const wikiSearchCache: Record<string, string> = {};

export async function searchWikiEntry(keyword: string) {
  const cleanKeyword = keyword.replace(/[「」]/g, "");
  if (wikiSearchCache[cleanKeyword]) return wikiSearchCache[cleanKeyword];

  // 1. Check local index first (built by downloadAllWikiPaintings)
  try {
    const { loadWikiIndex } = await import("./zzz/autoDownloadIcons.js");
    const index = loadWikiIndex();
    // Exact match
    if (index[cleanKeyword]) {
      wikiSearchCache[cleanKeyword] = index[cleanKeyword];
      return index[cleanKeyword];
    }
    // Partial match (keyword contained in name, or name contained in keyword)
    const match = Object.entries(index).find(
      ([name]) => name.includes(cleanKeyword) || cleanKeyword.includes(name),
    );
    if (match) {
      wikiSearchCache[cleanKeyword] = match[1];
      return match[1];
    }
  } catch { /* fall through to API */ }

  // 2. Fall back to remote API
  try {
    const response = await axios
      .get(
        `https://sg-wiki-api.hoyolab.com/hoyowiki/zzz/wapi/search?keyword=${encodeURIComponent(cleanKeyword)}`,
        {
          headers: {
            "x-rpc-wiki_app": "zzz",
            "x-rpc-language": "zh-tw",
            Referer: "https://wiki.hoyolab.com/",
            Origin: "https://wiki.hoyolab.com",
            "User-Agent":
              "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36",
          },
        },
      )
      .then((res) => res.data);

    if (response.retcode === 0 && response.data?.list) {
      const list = response.data.list;
      // Find the best match:
      // 1. Exact name match
      // 2. Name that contains the keyword
      // 3. First item in the list
      const entry =
        list.find((e: any) => e.name === cleanKeyword) ||
        list.find((e: any) => e.name.includes(cleanKeyword)) ||
        list[0];
      if (entry) {
        const id = String(entry.entry_page_id || entry.id);
        wikiSearchCache[cleanKeyword] = id;
        return id;
      }
    }
  } catch (error) {
    console.error(`[Wiki] Search failed for ${keyword}:`, error);
  }
  return null;
}

const wikiPaintingsCache: Record<string, string[]> = {};

export async function fetchWikiPaintings(entryPageId: string | number): Promise<string[]> {
  const id = String(entryPageId);
  if (wikiPaintingsCache[id]) return wikiPaintingsCache[id];

  // 1. Prefer locally cached files (downloaded by downloadAllWikiPaintings)
  const { getLocalWikiPaintings } = await import("./zzz/autoDownloadIcons.js");
  const local = getLocalWikiPaintings(id);
  if (local.length > 0) {
    wikiPaintingsCache[id] = local;
    return local;
  }

  // 2. Fall back to remote API
  const headers = {
    "x-rpc-wiki_app": "zzz",
    "x-rpc-language": "zh-tw",
    Referer: "https://wiki.hoyolab.com/",
    Origin: "https://wiki.hoyolab.com",
    "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36",
  };

  try {
    const res = await axios.get(
      `https://sg-wiki-api.hoyolab.com/hoyowiki/zzz/wapi/entry_page?entry_page_id=${id}&lang=zh-tw`,
      { headers },
    );
    if (res.data?.retcode !== 0) return [];

    const modules: any[] = res.data?.data?.page?.modules ?? [];
    // Module id "4" = 意象影畫
    const paintingMod = modules.find((m: any) => String(m.id) === "4");
    if (!paintingMod) return [];

    const compData = paintingMod.components?.[0]?.data;
    if (!compData) return [];

    const parsed = typeof compData === "string" ? JSON.parse(compData) : compData;
    const imgs: string[] = (parsed.img_list ?? [])
      .map((item: any) => item.icon_url)
      .filter(Boolean);

    wikiPaintingsCache[id] = imgs;
    return imgs;
  } catch (e: any) {
    console.error(`[wiki paintings] fetch failed for entry ${id}:`, e?.response?.status ?? e?.message);
    return [];
  }
}

export async function getCharacterData(
  characterId: string | number,
  characterName?: string,
) {
  const id = String(characterId || "");
  if (!id) throw new Error("Character ID is required");

  try {
    // Fetch wiki paintings if a name is provided
    let paintings: Array<{ key: string; img: string }> = [];
    if (characterName) {
      const entryPageId = await searchWikiEntry(characterName);
      if (entryPageId) {
        const imgs = await fetchWikiPaintings(entryPageId);
        paintings = imgs.map((img, i) => ({ key: String(i), img }));
      }
    }

    return {
      id: id,
      iconUrl: `https://act-webstatic.hoyoverse.com/game_record/zzz/role_square_avatar/role_square_avatar_${id}.png`,
      portraitUrl: `https://act-webstatic.hoyoverse.com/game_record/zzz/role_vertical_painting/role_vertical_painting_${id}.png`,
      header_img_url: undefined,
      mindscapes: [] as string[],
      paintings,
    };
  } catch (error) {
    console.log(error);
    return null;
  }
}

export async function getUserZZZData(
  interaction: ChatInputCommandInteraction,
  tr: (key: string, args?: any) => string,
  userId: string,
  userLang?: string,
  accountIndex = 0,
  options: { authMode?: "required" | "optional" } = {},
) {
  const access = await getInteractiveAccountAccess(interaction, client.db, { ownerId: userId, accountIndex });
  if (options.authMode === "optional" && access.status !== "ready") return;
  if (access.status === "expired") {
    await notifyExpiredAccount(interaction, { ownerId: userId, accountIndex,
      locale: userLang || (await getUserLang(interaction.user.id)) || interaction.locale });
    return;
  }
  const { cookie, uid } = access.account ?? {};
  if (!cookie || !uid) {
    replyOrfollowUp(interaction, {
      embeds: [
        new EmbedBuilder()
          .setConfig("#E76161", "sob")
          .setTitle(tr("AccountNotFound"))
          .setDescription(
            tr("AccountNotFoundDesc", {
              hasCookie: tr(cookie ? "isSet" : "isNotSet"),
              hasUid: tr(uid ? "isSet" : "isNotSet"),
            }),
          ),
      ],
      flags: MessageFlags.Ephemeral,
    });
    return;
  }
  if (!userLang) userLang = await getUserLang(userId);

  const lang = getZzzClientLanguage(userLang || interaction.locale);

  try {
    return createZzzClient({ cookie, lang, uid: Number(uid) });
  } catch (error) {
    const isHoyoAPIError = error instanceof HoyoAPIError;
    const errorCode = isHoyoAPIError ? (error.code ?? error) : error;
    console.log(error);

    checkAccount(
      interaction,
      tr,
      userId,
      isHoyoAPIError && error.code == 10035
        ? {
            ErrorCode: error.code,
          }
        : {
            hasCookie: cookie != null,
            Lang: lang,
            hasUid: uid != null,
            ErrorCode: errorCode,
          },
    );
    return null;
  }
}

import { loadConfig, getVerifyBaseUrl } from "./core/config.js";
import { isConnectionError } from "./core/connectionError.js";
const config = loadConfig();

export function checkAccount(
  interaction: ChatInputCommandInteraction,
  tr: (key: string, args?: any) => string,
  userId: string,
  data: any,
) {
  if (data.ErrorCode == 10035) {
    replyOrfollowUp(interaction, {
      embeds: [
        new EmbedBuilder()
          .setColor("#FFE9D0")
          .setTitle("請先通過 Geetest 來繼續使用指令！")
          .setURL(
            `${getVerifyBaseUrl()}/verify?session=${crypto.randomBytes(16).toString('hex')}&userid=${userId}`,
          ),
      ],
      flags: MessageFlags.Ephemeral,
    });
  } else if (isConnectionError(data.ErrorCode)) {
    replyOrfollowUp(interaction, {
      embeds: [
        new EmbedBuilder()
          .setConfig("#E76161", "sob")
          .setTitle(tr("ConnectionFailed"))
          .setDescription(tr("ConnectionFailedDesc")),
      ],
      flags: MessageFlags.Ephemeral,
    });
  } else if (interaction.user.id == userId) {
    const accountStats = data;
    replyOrfollowUp(interaction, {
      embeds: [
        new EmbedBuilder()
          .setConfig("#E76161", "sob")
          .setTitle(tr("AccountNotFound"))
          .setDescription(
            tr("AccountNotFoundDesc", {
              hasCookie: tr(accountStats.hasCookie ? "isSet" : "isNotSet"),
              hasUid: tr(accountStats.hasUid ? "isSet" : "isNotSet"),
            }) +
              "\n\n" +
              "`" +
              accountStats.ErrorCode +
              "`",
          ),
      ],
      flags: MessageFlags.Ephemeral,
    });
  } else {
    replyOrfollowUp(interaction, {
      embeds: [
        new EmbedBuilder()
          .setConfig("#E76161", "sob")
          .setTitle(tr("NoSetAccount")),
      ],
      flags: MessageFlags.Ephemeral,
    });
  }
}

/**
 * 從 Cookie 字串中提取指定的欄位
 * @param {string} cookie Cookie 字串
 * @param {object} options 選項，支援 whitelist (白名單) 或 blacklist (黑名單)
 * @returns {string} 處理後的 Cookie 字串
 */
export function parseCookie(
  cookie: string,
  options: {
    whitelist?: string[];
    blacklist?: string[];
    separator?: string;
  } = {},
) {
  const { whitelist = [], blacklist = [], separator = ";" } = options;

  if (!cookie) return "";

  const cookiesArray = cookie.split(separator).map((c) => c.trim());
  const cookieMap = Object.fromEntries(
    cookiesArray.map((c) => {
      const [key, ...valueParts] = c.split("=");
      return [key, valueParts.join("=")];
    }),
  );

  if (whitelist.length !== 0) {
    const filteredCookiesArray = Object.keys(cookieMap)
      .filter((key) => whitelist.includes(key) && cookieMap[key] !== undefined)
      .map((key) => `${key}=${cookieMap[key]}`);

    return filteredCookiesArray.join(`${separator} `);
  }
  if (blacklist.length !== 0) {
    const filteredCookiesArray = Object.keys(cookieMap)
      .filter((key) => !blacklist.includes(key))
      .map((key) => `${key}=${cookieMap[key]}`);

    return filteredCookiesArray.join(`${separator} `);
  }

  return cookie;
}

async function applyScopedCookieRefreshSuccess(
  userId: string,
  uid: string | undefined,
  scope: AuthScope,
): Promise<void> {
  if (!uid) return;
  await migrateLegacyRedeemCookieState(client.db as any, uid);
  if (scope === "redeem") {
    await clearRedeemCookieState(client.db as any, uid);
    return;
  }
  await restoreGeneralValidity(client.db as any, userId, uid);
}

async function markScopedCookieNeedsManualUpdate(
  uid: string | undefined,
  scope: AuthScope,
): Promise<void> {
  if (!uid || scope !== "redeem") return;
  await migrateLegacyRedeemCookieState(client.db as any, uid);
  await setRedeemCookieInvalid(client.db as any, uid, true);
  await setRedeemNeedsCookieUpdate(client.db as any, uid, true);
}

export async function updateCookie(
  userId: string,
  accountIndex: number,
  cookieObj: string,
  scope: AuthScope = "general",
) {
  const account = await getLegacyAccountAtIndex(client.db as any, userId, accountIndex);
  if (!account) {
    throw new Error("Account not found");
  }
  const uid = account.uid;

  const webAPI =
    "https://webapi-os.account.hoyoverse.com/Api/fetch_cookie_accountinfo";

  const cookieForRefresh = parseCookie(cookieObj, {
    whitelist: ["cookie_token_v2", "account_id_v2", "ltuid_v2", "ltoken_v2"],
  });

  // 檢查是否有必要欄位進行刷新 (必須有 token 加上任一 ID)
  const hasToken = cookieForRefresh.includes("cookie_token_v2=");
  const hasID =
    cookieForRefresh.includes("ltuid_v2=") ||
    cookieForRefresh.includes("account_id_v2=");

  if (!hasToken || !hasID) {
    if (scope === "redeem") {
      await markScopedCookieNeedsManualUpdate(uid, scope);
    } else {
      await updateLegacyAccountAtIndex(
        client.db as any,
        userId,
        accountIndex,
        { invalid: true },
        { scope },
      );
    }
    return {
      error: true,
      message: "Cookie 資訊不完整（缺少 token 或 ID），已自動標記為跳過更新",
    };
  }

  // 如果原始 Cookie 中有 ltuid_v2 但沒有 account_id_v2，Hoyoverse API 有時會需要對應
  let finalCookieForRefresh = cookieForRefresh;
  const ltuidMatch = cookieForRefresh.match(/ltuid_v2=([^;]+)/);
  const accountIdMatch = cookieForRefresh.match(/account_id_v2=([^;]+)/);

  if (!accountIdMatch && ltuidMatch) {
    finalCookieForRefresh = `${cookieForRefresh}; account_id_v2=${ltuidMatch[1]}`;
  } else if (!ltuidMatch && accountIdMatch) {
    finalCookieForRefresh = `${cookieForRefresh}; ltuid_v2=${accountIdMatch[1]}`;
  }

  try {
    const response = await fetch(webAPI, {
      method: "GET",
      headers: {
        Cookie: finalCookieForRefresh,
      },
    });

    if (!response.ok) {
      throw new Error(`HTTP error! status: ${response.status}`);
    }

    const responseData = await response.json();
    if (responseData?.code !== 200) {
      return {
        error: true,
        message: `Error: ${responseData.message || "Unknown error"}`,
      };
    }

    const newCookieToken = responseData.data.cookie_info.cookie_token;
    const accountId = responseData.data.cookie_info.account_id;

    // 保留原始 Cookie 中除了 token 和 id 以外的部分
    const baseCookie = parseCookie(cookieObj, {
      blacklist: [
        "cookie_token_v2",
        "account_id_v2",
        "cookie_token",
        "account_id",
      ],
    });

    // 重新組合 Cookie，優先使用 v2 版本
    // 有些情況下需要保留基本的 login 資訊
    const newCookie = `${baseCookie}; cookie_token_v2=${newCookieToken}; account_id_v2=${accountId}`;

    // 清理可能重複的欄位
    const finalCleanCookie = parseCookie(newCookie, {
      blacklist: [], // 這裡主要用來確保格式統一
    });

    await updateLegacyAccountAtIndex(
      client.db as any,
      userId,
      accountIndex,
      {
        cookie: finalCleanCookie,
        invalid: false,
        lastUpdate: new Date().toISOString(),
      },
      { scope },
    );
    await applyScopedCookieRefreshSuccess(userId, uid, scope);
    return { success: true, cookie: finalCleanCookie };
  } catch (error: any) {
    const explicitAuthFailure =
      isExplicitAuthenticationError(error) ||
      /http error! status:\s*(?:401|403)\b/i.test(String(error?.message ?? error));
    if (explicitAuthFailure) {
      if (scope === "redeem") {
        await markScopedCookieNeedsManualUpdate(uid, scope);
      } else {
        await updateLegacyAccountAtIndex(
          client.db as any,
          userId,
          accountIndex,
          { invalid: true },
          { scope },
        );
      }
    }

    new Logger("Utilities").error(
      `[用戶 ${userId}] Cookie 刷新失敗（一般狀態${explicitAuthFailure ? "已確認失效" : "保持不變"}）: ${error.message}`,
    );
    throw error;
  }
}

global.replyOrfollowUp = async function (
  interaction: ChatInputCommandInteraction,
  ...args: any[]
) {
  if (interaction.deferred && !interaction.replied) {
    return await interaction.editReply(stripEphemeralFlagForEdit(args[0]));
  }
  if (interaction.replied) return await interaction.followUp(args[0]);
  return await interaction.reply(args[0]);
};

export async function getAllGameRoles(cookie: string) {
  return getAccountGameRoles(cookie, 8);
}

export async function getUserGameUid(cookie: string, game_id = 8) {
  const roles = await getAllGameRoles(cookie);

  const filteredData = roles.filter((item: any) => item.gameId === game_id);

  if (filteredData.length === 0) {
    throw new Error(`在此 Hoyolab 帳號中找不到 ${game_id} 角色資料`);
  }

  return {
    uid: filteredData[0].uid,
    nickname: filteredData[0].nickname,
  };
}

// Derive a 32-byte key from dedicated ENCRYPTION_KEY for AES-256 encryption of stored credentials
let warnedMissingEncryptionKey = false;
function getEncryptionKey(): Buffer {
  const encryptionKey = process.env.ENCRYPTION_KEY || (config as any).TOKEN;
  if (!process.env.ENCRYPTION_KEY && !warnedMissingEncryptionKey) {
    warnedMissingEncryptionKey = true;
    console.warn('[SECURITY] ENCRYPTION_KEY not set, falling back to DISCORD_TOKEN. Set a dedicated ENCRYPTION_KEY to avoid data loss on token rotation.');
  }
  return crypto.createHash("sha256").update(encryptionKey).digest();
}

export function encryptCredential(text: string): string {
  const key = getEncryptionKey();
  const iv = crypto.randomBytes(16);
  const cipher = crypto.createCipheriv("aes-256-cbc", key, iv);
  const encrypted = Buffer.concat([cipher.update(text, "utf8"), cipher.final()]);
  return iv.toString("hex") + ":" + encrypted.toString("hex");
}

export function decryptCredential(encrypted: string): string {
  const key = getEncryptionKey();
  const [ivHex, dataHex] = encrypted.split(":");
  const iv = Buffer.from(ivHex, "hex");
  const data = Buffer.from(dataHex, "hex");
  const decipher = crypto.createDecipheriv("aes-256-cbc", key, iv);
  return Buffer.concat([decipher.update(data), decipher.final()]).toString("utf8");
}

export async function storeUserCredentials(
  userId: string,
  accountIndex: number,
  email: string,
  password: string,
  deviceId: string,
  stoken?: string,
  ltuid_v2?: string,
  ltmid_v2?: string,
) {
  if (!(await getLegacyAccountAtIndex(client.db as any, userId, accountIndex))) return;

  await updateLegacyAccountAtIndex(client.db as any, userId, accountIndex, { credentials: {
    email: encryptCredential(email),
    password: encryptCredential(password),
    deviceId,
    ...(stoken && { stoken: encryptCredential(stoken), ltuid_v2, ltmid_v2 }),
  } });
}

export async function autoRefreshCookie(
  userId: string,
  accountIndex: number,
  _cookie: string,
  scope: AuthScope = "general",
) {
  const logger = new Logger("AutoRefreshCookie");

  try {
    const account = await getLegacyAccountAtIndex(client.db as any, userId, accountIndex);
    if (!account) return { success: false, message: "找不到帳號" };

    const uid = account.uid;
    const creds = account.credentials as any;

    // Strategy 1a: stoken from Hoyolab store (web-login accounts, per-ltuid_v2)
    // This is the primary path for accounts bound via web-login.
    const cookieLtuid = extractLtuidFromCookie(account.cookie ?? "");
    if (cookieLtuid) {
      const { getHoyolabByLtuid } = await import("./accountStore.js");
      const hoyo = await getHoyolabByLtuid(client.db as any, userId, cookieLtuid);
      if (hoyo?.stoken && hoyo?.ltmid_v2) {
        const stoken = decryptCredential(hoyo.stoken);
        const ltuid_v2 = cookieLtuid;
        const ltmid_v2 = hoyo.ltmid_v2;
        logger.info(`[用戶 ${userId}] [帳號 #${accountIndex}] 使用 Hoyolab stoken 靜默刷新 (ltuid=${ltuid_v2})...`);
        const { exchangeStokenForCookies } = await import("./zzz/login.js");
        const newTokens = await exchangeStokenForCookies(stoken, ltuid_v2, ltmid_v2);
        const baseCookie = [
          `stoken=${stoken}`,
          `ltuid_v2=${ltuid_v2}`,
          `ltmid_v2=${ltmid_v2}`,
          `account_id_v2=${ltuid_v2}`,
          `account_mid_v2=${ltmid_v2}`,
          `ltoken_v2=${newTokens.ltoken_v2}`,
          `cookie_token_v2=${newTokens.cookie_token_v2}`,
        ].join("; ");
        // Update cookie in both stores.
        const { upsertHoyolab } = await import("./accountStore.js");
        await upsertHoyolab(
          client.db as any,
          userId,
          {
            ltuid_v2,
            cookie: baseCookie,
            stoken: hoyo.stoken, // keep same encrypted stoken
            ltmid_v2,
          },
          { scope },
        );
        await applyScopedCookieRefreshSuccess(userId, uid, scope);
        logger.success(`[用戶 ${userId}] [帳號 #${accountIndex}] Hoyolab stoken 靜默刷新成功`);
        return { success: true, message: "Cookie 已靜默刷新", newCookie: baseCookie };
      }
    }

    // Strategy 1b: stoken from legacy credentials blob (app-login accounts)
    const stoken = creds?.stoken ? decryptCredential(creds.stoken) : null;
    const ltuid_v2 = creds?.ltuid_v2;
    const ltmid_v2 = creds?.ltmid_v2;

    if (stoken && ltuid_v2 && ltmid_v2) {
      logger.info(`[用戶 ${userId}] [帳號 #${accountIndex}] 使用 credentials stoken 靜默刷新...`);
      const { exchangeStokenForCookies } = await import("./zzz/login.js");
      const newTokens = await exchangeStokenForCookies(stoken, ltuid_v2, ltmid_v2);

      const baseCookie = [
        `stoken=${stoken}`,
        `ltuid_v2=${ltuid_v2}`,
        `ltmid_v2=${ltmid_v2}`,
        `account_id_v2=${ltuid_v2}`,
        `account_mid_v2=${ltmid_v2}`,
        `ltoken_v2=${newTokens.ltoken_v2}`,
        `cookie_token_v2=${newTokens.cookie_token_v2}`,
      ].join("; ");

      await updateLegacyAccountAtIndex(
        client.db as any,
        userId,
        accountIndex,
        {
          cookie: baseCookie,
          invalid: false,
          lastUpdate: new Date().toISOString(),
        },
        { scope },
      );
      await applyScopedCookieRefreshSuccess(userId, uid, scope);
      logger.success(`[用戶 ${userId}] [帳號 #${accountIndex}] credentials stoken 靜默刷新成功`);
      return { success: true, message: "Cookie 已靜默刷新", newCookie: baseCookie };
    }

    // Strategy 2: full re-login (only if stoken unavailable/expired)
    if (!creds?.email || !creds?.password || !creds?.deviceId) {
      return { success: false, message: "未儲存登入憑證，無法自動刷新" };
    }

    const email = decryptCredential(creds.email);
    const password = decryptCredential(creds.password);

    logger.info(`[用戶 ${userId}] [帳號 #${accountIndex}] stoken 不可用，嘗試重新登入...`);

    const { appLoginAccount } = await import("./zzz/login.js");
    const loginRes: any = await appLoginAccount(email, password, creds.deviceId);

    if (loginRes?.captcha || loginRes?.emailVerification) {
      await markScopedCookieNeedsManualUpdate(uid, scope);
      return { success: false, message: "需要人工驗證，請重新登入" };
    }

    if (!loginRes?.cookie) {
      return { success: false, message: "重新登入未取得 Cookie" };
    }

    // Update stoken in credentials if we got a new one
    if (loginRes.stoken && creds) {
      creds.stoken = encryptCredential(loginRes.stoken);
      creds.ltuid_v2 = loginRes.ltuid_v2;
      creds.ltmid_v2 = loginRes.ltmid_v2;
      await updateLegacyAccountAtIndex(client.db as any, userId, accountIndex, {
        credentials: creds,
      });
    }

    await updateLegacyAccountAtIndex(
      client.db as any,
      userId,
      accountIndex,
      {
        cookie: loginRes.cookie,
        invalid: false,
        lastUpdate: new Date().toISOString(),
      },
      { scope },
    );

    await applyScopedCookieRefreshSuccess(userId, uid, scope);

    logger.success(`[用戶 ${userId}] [帳號 #${accountIndex}] 重新登入刷新成功`);
    return { success: true, message: "Cookie 已自動刷新", newCookie: loginRes.cookie };
  } catch (error: any) {
    logger.error(`[用戶 ${userId}] [帳號 #${accountIndex}] 自動刷新失敗: ${error.message}`);
    // Transport/server failures remain retryable. Only an explicit human-verification
    // response above moves the redeem scope into needs-manual-update state.
    return { success: false, message: error.message };
  }
}

export async function updateAccountInfo(
  userId: string,
  { uid, cookie, nickname, region }: { uid: string; cookie: string; nickname?: string; region?: string },
): Promise<void> {
  const ltuid = extractLtuidFromCookie(cookie) ?? fallbackBucketKey(cookie);
  await upsertHoyolab(client.db, userId, { ltuid_v2: ltuid, cookie });
  await upsertCharacter(client.db, userId, ltuid, {
    uid: String(uid),
    nickname: nickname ?? null,
    region: region ?? null,
    lastUpdate: new Date().toISOString(),
    invalid: false,
  });

  // Explicit account linking restores general access and permits redemption
  // with newly supplied redeem credentials. Background refreshes stay scoped.
  await applyScopedCookieRefreshSuccess(userId, uid, "general");
  await clearRedeemCookieStateAfterLogin(client.db, String(uid), cookie);
  await client.db.delete(`${uid}.lastCookieRefresh`);

  new Logger("Utilities").info(
    `[用戶 ${userId}] updateAccountInfo OK [UID: ${uid}] (ltuid=${ltuid})`,
  );
}
