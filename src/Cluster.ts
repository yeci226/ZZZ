import { fileURLToPath } from "url";
import { dirname } from "path";
import { ClusterManager, HeartbeatManager } from "discord-hybrid-sharding";
import Logger from "./utilities/core/logger.js";
import { getConfig, getMissingWebLoginConfig } from "./utilities/core/config.js";

const __filename = fileURLToPath(import.meta.url);
const __dirname = dirname(__filename);

const config = getConfig();
const missingWebLoginConfig = getMissingWebLoginConfig();
if (missingWebLoginConfig.length > 0) {
  new Logger("WebLogin").error(
    `pending login sync disabled; missing configuration: ${missingWebLoginConfig.join(", ")}`,
  );
} else {
  new Logger("WebLogin").info("pending login sync configuration ready");
}
const token = process.env.NODE_ENV === "dev" ? config.TEST_TOKEN : config.TOKEN;

if (!token) {
  throw new Error("Discord token is required");
}

// Every cluster is a full copy of the bot in its own isolate (~85 MB each on the Mac), and the
// bot is nowhere near CPU bound, so one cluster holds all shards. CLUSTERS=auto in .env brings
// back one cluster per shard (or set a number).
const clusters = process.env.CLUSTERS === "auto" ? "auto" : Math.max(1, Number(process.env.CLUSTERS) || 1);

/**
 * @description 分片管理器 */
const clusterManager = new ClusterManager(`${__dirname}/index.js`, {
  totalShards: "auto",
  totalClusters: clusters,
  mode: "worker",
  respawn: true,
  token,
  restarts: {
    max: 5,
    interval: 1000 * 60 * 60 * 2,
  },
});

clusterManager.extend(
  new HeartbeatManager({ interval: 2000, maxMissedHeartbeats: 15 }),
);

clusterManager.on("clusterCreate", (cluster) => {
  // 每個 cluster 只保留一個記憶體記錄計時器（重啟時會再次觸發 ready）
  let memoryTimer: NodeJS.Timeout | undefined;

  cluster.on("ready", () => {
    new Logger("分片").info(`已啟動分片 #${cluster.id}`);
    if (memoryTimer) clearInterval(memoryTimer);
    memoryTimer = setInterval(
      () => {
        const memory = process.memoryUsage();
        new Logger("系統").info(
          `[Cluster #${cluster.id}] RSS: ${(memory.rss / 1024 / 1024).toFixed(2)}MB, Heap: ${(memory.heapUsed / 1024 / 1024).toFixed(2)}MB`,
        );
      },
      1000 * 60 * 10,
    );
  });

  cluster.on("reconnecting", () => {
    new Logger("分片").info(`重新連接分片 #${cluster.id} • Discord WS`);
  });

  cluster.on("death", () => {
    new Logger("分片").info(`重新啟動分片 ${cluster.id}`);
    if (memoryTimer) {
      clearInterval(memoryTimer);
      memoryTimer = undefined;
    }
  });
});

process.on("uncaughtException", (error) => {
  try {
    console.log(error);
    new Logger("集群").error(`未捕獲的異常: ${error}`);
  } catch {}
});

process.on("unhandledRejection", (reason, promise) => {
  try {
    new Logger("集群").error(`未處理的Promise拒絕: ${reason}`);
  } catch {}
});

(async () => {
  try {
    await clusterManager.spawn();
  } catch (error) {
    new Logger("集群").error(`啟動集群失敗: ${error}`);
    process.exit(1);
  }
})();
