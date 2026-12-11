import { startTelemetry } from "./telemetry.js";
import { client } from "./index.js";
import { Collection } from "discord.js";
import { ClusterClient } from "discord-hybrid-sharding";
import { QuickDB } from "quick.db";
import Logger from "./utilities/core/logger.js";
import { ApplicationCommandType, Client } from "discord.js";
import { getAllFiles, shouldLoadCommand } from "./utilities/getAllFiles.js";
import path from "path";
import { fileURLToPath } from "url";
import OptimizationManager from "./optimizations/index.js";
import { getConfig } from "./utilities/core/config.js";
import { syncGuildCommandOverrides } from "./utilities/core/guildCommandOverrides.js";
import { startMemoryReclaim } from "./utilities/core/memoryReclaim.js";

const config = getConfig();
const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

// Client Variables
client.db = new QuickDB();
// 所有 worker thread 共用 json.sqlite：啟用 WAL 並設定忙碌等待，避免 SQLITE_BUSY
try {
  const sqlite = (client.db as any).driver.database;
  sqlite.pragma("journal_mode = WAL");
  sqlite.pragma("busy_timeout = 5000");
} catch (error) {
  new Logger("系統").error(`資料庫 WAL 設定失敗: ${String((error as Error)?.message || error)}`);
}
client.cluster = new ClusterClient(client as unknown as Client); // Cast to Client if needed or augment correctly
client.commands = {
  slash: new Collection(),
  message: new Collection(),
};

async function getMessageCommands(
  client: Client,
  messageCommandPaths: string[],
) {
  const result = [];

  for (let path of messageCommandPaths) {
    const file = (await import(`file://${path}`))?.default;
    const splitted = path.split("/");
    const folder = splitted[splitted.length - 2];

    if (file.name) {
      const properties = { folder, ...file };
      client.commands.message.set(file.name, properties);
      result.push(file);
    }
  }

  return result;
}

async function bindEvents() {
  const eventsDir = path.join(__dirname, "events");
  const paths = await getAllFiles(eventsDir);

  for (let path of paths) {
    await import(`file://${path}`);
  }

  return paths;
}

async function getSlashCommands(client: Client, slashCommandPaths: string[]) {
  const result = [];

  for (let path of slashCommandPaths) {
    const file = (await import(`file://${path}`))?.default;

    if (!shouldLoadCommand(file)) continue;

    if ("data" in file && "execute" in file) {
      client.commands.slash.set(file.data.name, file);
    } else {
      new Logger("系統").error(
        `${path} 處的指令缺少必要的「資料」或「執行」屬性`,
      );
    }

    if (
      [ApplicationCommandType.Message, ApplicationCommandType.User].includes(
        file.type,
      )
    )
      delete file.description;

    result.push(file.data);
  }

  return result;
}

export async function load(client: Client) {
  // Message command
  const messageDir = path.join(__dirname, "commands", "message");
  const messageCommandPaths = await getAllFiles(messageDir);
  const messageCommands = await getMessageCommands(client, messageCommandPaths);

  // Slash command
  const slashDir = path.join(__dirname, "commands", "slash");
  const slashCommandPaths = await getAllFiles(slashDir);
  const slashCommands = await getSlashCommands(client, slashCommandPaths);

  // Event
  const eventPaths = await bindEvents();

  new Logger("系統").success(
    `已載入 ${eventPaths.length} 事件、${slashCommands.length} 斜線指令、${messageCommands.length} 訊息指令`,
  );

  client.on("clientReady", async () => {
    // 指令註冊只需在 cluster 0 執行一次，避免每個 cluster 重複呼叫 Discord API
    if (client.cluster.id !== 0) return;
    try {
      await client.application?.commands.set(slashCommands);
    } catch (error) {
      new Logger("系統").error(
        `全域指令註冊失敗: ${String((error as Error)?.message || error)}`,
      );
      return;
    }
    if (client.application) {
      await syncGuildCommandOverrides(client.application, slashCommands).catch(() =>
        new Logger("系統").error("伺服器指令同步失敗；全域指令已同步"),
      );
    }
  });
}

startTelemetry(client, client.cluster, 'zzz', 'ZZZ', config.JLWEBHOOK);
await load(client);

// ====================================
// 初始化優化功能
// ====================================
const optimizations = new OptimizationManager(client, client.db);
await optimizations.initialize();

// 將優化工具附加到客户端，以便在其他部分使用
(client as any).optimizations = optimizations.getManager();
startMemoryReclaim(client);

client.login(
  process.env.NODE_ENV === "dev"
    ? config.TEST_TOKEN || config.TOKEN
    : config.TOKEN,
);
