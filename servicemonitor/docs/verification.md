# BU18-RD2 驗證紀錄

驗證日期：2026-12-02。以下區分已實際操作、程式檢查與尚未驗證的範圍。

## 執行中的版本來源

- Repository：`/home/pega-user/Documents/ChatGPT/ServiceMonitor/deploy-monitor`
- Remote：`git@github.com:Mistin1885/deploy-monitor.git`
- 基礎 revision：`780ac68b992094a9fccd5fffb760e0c84fd3c3d1`，加上本次尚未 commit 的修改。
- Compose：`servicemonitor/compose.yaml`；應用建置：`servicemonitor/Dockerfile`，context 為此 fork 的根目錄。
- Core / Periphery 執行中容器的來源標籤均為 `https://github.com/Mistin1885/deploy-monitor`，revision 標籤為上述 SHA 加上 `-dirty`。
- 最後一次主機 Docker 建置完成、Core 成功重建啟動；現有 MongoDB、Periphery、gateway 保留運作。
- 瀏覽器讀到的前端入口為 `/assets/index-C8IBdGjz.js`，與最後本地正式建置一致；也實際確認最後加入的 archived 資源顯示方式已生效。
- 對外入口 `9120`；Core 內部入口由啟動檢查選為 `127.0.0.1:19122`。原本占用 19120 / 19121 的其他服務未為此被停止。

## 建置與檢查

| 項目 | 結果 |
| --- | --- |
| TypeScript 型別檢查及 Vite 正式建置 | 通過；最後一次 `corepack yarn build` exit 0 |
| Rust release-history 測試 | 主機 Docker 建置中 3 個測試通過 |
| Shell 語法 / Python 編譯 | 通過 |
| `git diff --check` | 通過 |
| 內部 port 衝突處理 | 實際避開原服務占用；選擇 19122，保留公開 9120 |
| `manage.sh verify` | 最後更新後全部通過，結果詳見下方 |

## 入口與來源限制

由主機執行統一入口 `bash komodo-bootstrap/manage.sh verify`：

- Local UI：HTTP 200。
- Local API reference：HTTP 200。
- Gateway 與直接 Core 的 Webhook 路由：均 HTTP 404。
- Core、Periphery、gateway：running。
- Core / Periphery：fork 來源標籤符合預期。
- 不在允許範圍的 Docker 網路來源：HTTP 403。
- 相同來源加上偽造 `X-Forwarded-For` / `CF-Connecting-IP`：仍 HTTP 403。

另從平台的 Server Terminal 實際發出上述兩種拒絕測試，均得到 403，已截圖。檢查腳本使用臨時容器，完成後自動移除；不依賴可能已清掉的舊 image manifest。

**尚未驗證：另一台 10.255.x.x 電腦到部署主機的實際網路路徑。** 需從該電腦開啟 `http://<部署主機的10.255位址>:9120`；本地成功無法證明現場路由與主機防火牆皆允許。

## 瀏覽器實際操作

使用已登入的 Chrome 操作正式服務，截圖保存在 `screenshots/` 並嵌入 HTML 手冊。

- BU18-RD2 品牌、Server icon、指定左側導航、本機 API 入口。
- 新 Deployment 來源精靈：Git、分支、Compose path、既有 Git 帳號、單一主機預選，以及 Pre Build Images 預設開啟。
- Config 修改環境值，檢視差異後再次 Save，確認設定真正儲存。
- History 位於 Log / Terminals 之後；切換到 Config / Services 仍正常。
- Dashboard 深淺色模式、Status / Historical / 原儀表板順序、圖表範圍縮放與收合展開。
- Containers 搜尋；既有範例容器仍在執行。
- Terminals 目標選項為 Server / Container / Deployment；實際建立連線並執行只讀檢查。
- Servers、Actions、Schedules、Settings 導航正常；沒有獨立 Builder 設定入口。
- Procedures 操作選單不再提供 Build / Repo / Sync / Swarm 等舊資源操作；既有流程保留並顯示遷移提示，沒有執行或修改既有流程。
- Alerts：舊 Sync 紀錄仍可讀，但名稱為 archived 文字而非連結；類型篩選選 Deployment State Change 後實際縮小結果。
- Updates：頁面上通往 Build / Repo / Sync / Builder / Swarm 的資源連結數為 0；舊紀錄不刪除。
- 本機 API 文件搜尋 DeployStack 並展開，顯示 `build_version` / `release_version` 參數。

## 版本與還原實測

獨立範例名稱 `bu18-history-check`，沒有覆寫使用者既有服務。

- Deployment ID：`6b0f8b7d5d8a05313c7aa548`
- 程式來源：`Mistin1885/stack-demo-ready`，`main`，`compose.yaml`
- 完整 commit：`7bc55f44e8440806c1e4e2f5e3fc188845088437`
- 環境值：`DEMO_PORT=127.0.0.1:18082`
- 範例網址：`http://127.0.0.1:18082/`

| 操作 | 實際結果 |
| --- | --- |
| 首次建置 | 保存 1.0.0；因原設定使用已占用的 18080，容器啟動失敗，該版沒有 Current 標記 |
| 改用 18082 並完整部署 | 自動建立 1.0.1，狀態 RUNNING、Current 正確 |
| 自訂版本 2.0.0 | 建置部署成功，版本欄位自訂生效 |
| 三次自動版本 | 依序建立 2.0.1、2.0.2、2.0.3 |
| 第六個成功保存的 image set | History 僅顯示 2.0.3、2.0.2、2.0.1、2.0.0、1.0.1，1.0.0 不再列入 |
| 對 1.0.1 按 Deploy version | 成功；Current 回到 1.0.1，五筆歷史沒有新增或重排 |
| 開啟還原的 Update 詳情 | 只有 History Deploy，訊息為 Retained images deployed without build or pull |
| Services 核對 | RUNNING，實際 image 為 `bu18-rd2/<stack-id>/service-0:r2`，port 18082 |
| 還原後重載範例網站 | 正常顯示 Stack Demo — Deploy Ready |
| 最後一次平台更新後 | 五筆版本與 Current 1.0.1 仍保留 |

這些版本使用同一個 Git commit；本次驗證了版本保存、選擇、保留上限與 image 標籤還原，沒有宣稱驗證不同應用程式內容或資料庫格式之間的相容性。

## 邊界與保留事項

- 未以其他權限帳號、第二台部署主機或多服務 Compose 完整跑過此版本流程。
- 未實際轉換、停止或刪除原有單容器服務；轉換仍需使用者核對資料位置與特殊參數。
- History 還原 image 與保存的 Compose，**不回復資料庫內容、volume 資料或主機掛入的檔案**。
- 原有 Build / Repo / Sync 等後端識別與歷史資料保留相容性；日常入口和新建選單已整合或撤下。
- 本次沒有 commit 或 push。執行中版本是上述基礎 commit 加未提交修改，不應把 `-dirty` 當成可獨立重現的正式版本號。
- HTML 手冊已檢查章節、連結、嵌入圖片與 JavaScript 語法。瀏覽器工具不允許直接開啟本地 `file://`，因此沒有將離線手冊本身標為瀏覽器驗收通過；截圖均來自實際服務。
