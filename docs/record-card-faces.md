# 戰績卡：新角色的影畫與臉框

`/deadly`、`/shiyu` 的戰績卡每格放一張角色去背影畫，並把臉對到同一個位置、同一個大小。
影畫會自動下載，**臉框不會自動產生**：每出一位新角色，都要人工量一次並補進表裡。

## 沒補會怎樣

圖不會壞。沒有臉框的角色會退回「以大致的臉部 x 置中、等高填滿」，臉可能偏，大小也和其他人不一致。

## 相關檔案

| 檔案 | 用途 |
|---|---|
| `src/utilities/zzz/agentFaces.ts` | 臉框表 `AGENT_FACES`，每位角色一行 |
| `src/utilities/zzz/agentCutout.ts` | 下載、裁切、快取去背影畫；`OTHER_SOURCE` 是特殊角色的圖片來源 |
| `src/assets/disc-leaderboard-names.json` | 角色名單（各語系名稱與代表色），手動維護 |
| `data/zzz-cutouts/<id>.png` | 影畫快取（不進 git） |
| `src/scripts/gridAgentCutout.ts` | 畫出帶格線的影畫，用來量臉框 |
| `src/scripts/previewAgentFaces.ts` | 全角色各一格的總覽圖，用來檢查 |
| `src/scripts/prewarmAgentCutouts.ts` | 部署時先把全部影畫抓好 |

## 新角色的步驟

1. **加進名單**：在 `disc-leaderboard-names.json` 各語系補上該角色（Enka store 的 `avatars.json` + `locs.json` 有全部語系）。

2. **出格線圖**（會順便下載影畫）：

   ```
   node_modules/.bin/tsx src/scripts/gridAgentCutout.ts <id>
   ```

   輸出在 `previews/record-cards/grid-<id>.png`，格線每 10% 一條並標了數字。

3. **量臉框**，數值都是佔影畫寬／高的比例：

   - 在格線圖上找出 **兩眼中點** `(ex, ey)` 與 **下巴** `(cx, cy)`。
   - 臉高 `h = 1.9 × (cy − ey)`
   - 臉中心 `x = ex + 0.1 × (cx − ex)`，`y = ey + 0.1 × (cy − ey)`

   在 `agentFaces.ts` 補一行：`"<id>": [x, y, h],`

4. **看結果**：

   ```
   IDS="<id> 1461" COLS=2 node_modules/.bin/tsx src/scripts/previewAgentFaces.ts previews/record-cards/check.png
   ```

   和旁邊的角色比臉的大小與位置；加 `GUIDES=1` 會畫出臉應該落在的框。不對就改數值再跑。改完跑一次不帶 `IDS` 的版本更新 `faces-overview.png`，**拿圖給使用者確認**（不要用文字或 ASCII 描述）。

5. **測試與部署**：`node_modules/.bin/tsc --noEmit -p .`、`node_modules/.bin/jest tests/recordCards.test.ts`。部署後在正式機跑一次 `prewarmAgentCutouts.ts`。

## 規則與例外

- **先填滿，再對臉**。影畫一定要蓋滿整格；蓋不滿時程式會放大或位移，臉偏一點是可接受的。所以特寫構圖（如照 1341）臉框照實填即可。
- **沒有人臉的角色**：量「看起來像臉」的部位。般岳（1471，機甲）量的是右上角有牙齒的頭部，不是胸口的燈。
- **一張圖有多個人物**：量該角色本人的臉。
- **修改了圖片來源**：先刪掉 `data/zzz-cutouts/<id>.png` 和 `<id>.json`，否則會沿用舊快取；臉框也要對新圖重量。

## 來源站沒有影畫的角色

一般角色的圖來自 nanoka：`https://static.nanoka.cc/assets/zzz/Mindscape_<id>_3.webp`。抓不到（404）時：

1. 到 Fandom wiki 查圖檔清單，找透明底的滿影畫：
   `https://zenless-zone-zero.fandom.com/api.php?action=query&list=allimages&aiprefix=Mindscape_<英文名>&format=json`
   要的是 `Mindscape_<英文名>_Full*.png`，網址後面加 `?format=original` 取原圖。
2. 把網址加進 `agentCutout.ts` 的 `OTHER_SOURCE`，再照上面的步驟量臉框。

已知例外：**佩洛伊斯（1551，英文名 Pyrois）**。他跟隨主角，滿影畫分哲、鈴兩張，nanoka 沒有；HoYoWiki（條目 1082）只有藍色的未點亮版本，不要用。目前固定用 Fandom 的 `Mindscape_Pyrois_Full_Wise.png`（戰績資料看不出玩家選的主角）。

都找不到時不用處理：卡片會自動退回方形頭像。

## 為什麼不自動找臉

試過用程式偵測（LBP 動漫臉偵測），在影畫上不準：側臉、遮臉、機械角色都會抓錯。所以維持人工量。
