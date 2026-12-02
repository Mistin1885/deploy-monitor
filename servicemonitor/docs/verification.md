# Deploy Monitor 驗證紀錄

驗證日期：2026-12-02。以下區分已實際操作、程式檢查與尚未驗證的範圍。



## Deployment hover styling — 2026-12-02 17:12 (Taipei)

- Disabled inherited Mantine table hover highlighting only for the expandable deployment list. Parent and expanded detail rows retain their regular backgrounds.
- Host run `20261202T091154Z-782ded6a` passed in 19.92 seconds. Source `926546377eb4710193231acd70161bb13a64fc2a-dirty`, SHA-256 `8cbb929559ef278ee29ce34df783b45f8fcf09be4d548bd20c8cb43e584b850a`.
- Browser confirmed in dark and light themes that the expanded row matches `:hover` while its computed background remains transparent and `data-hover` is absent. Saved `screenshots/deployments-no-hover.jpg`. Build, tests and ingress verification passed.

## Expandable deployment list — 2026-12-02 17:07 (Taipei)

- Deployment rows show a service count and an accessible expand/collapse arrow. Detail rows show service name, state, image and published ports using existing status/port controls. Child services do not enter batch selection; polling observers mount only while expanded.
- Preserved table sorting storage, server-side sort callbacks, search/filter integration and shared deployment selection. Normal text contrast is used for names, counts, labels, icons and empty port markers in both themes.
- Fixed the pre-existing service-page guard to use the common resource-type mapping: `/deployments/:id/service/:service` now opens Deployment Service instead of rejecting the renamed route.
- Local TypeScript/Vite build and 9 frontend tests passed. Host pipeline (15 CI tests, Docker builds and ingress verification) passed for final run `20261202T090610Z-a38849b8`, 18.32 seconds, completed at 17:06:30 Taipei.
- Deployed source: `926546377eb4710193231acd70161bb13a64fc2a-dirty`; source SHA-256 `0d691a342d7aed77a23089a827538a6cb1d02d20326e8060e686519b183c6062`. UI/API 200, webhooks blocked, disallowed and spoofed peers 403. Documentation/screenshots were updated after deployment.
- Browser: expanded actual `guide-demo-stack` with `web` and `worker`, both Running, busybox:1.37, published port 19120 for web and no public port for worker. Enter collapses, Space expands; selection survives expansion and sort interaction, select-all clears correctly, unmatched search shows No results. Clicking worker reaches its running service detail page.
- Inspected final light/dark contrast and 390px viewport. Document width 375px; wide table scrolls within its own container. Saved actual screenshots and restored normal viewport/dark theme. No service execution, configuration write or Git push was performed during these checks.
- Available live fixture contains one deployment with two services. Multi-deployment sort order, empty-source and API-failure branches were not simulated in the live service; source handling was reviewed. No claim of a second-machine LAN browser test.


## Unified source-file workflow — 2026-12-02 16:50 (Taipei)

- Compose, Dockerfile and custom files now share the same local editor, reset, copy-content action and optional reviewed save. Add file creates a local draft only. Loading a draft from source explicitly adds tracking; missing tracked files still block deployment.
- NotFound files show editable examples and setup guidance. Authentication/permission/connection failures remain distinct, with diagnostics collapsed. The header labels missing files as Source files needed instead of Remote Error.
- Read-only Git tokens are supported without push attempts. Direct saves are opt-in; token write access is explicitly not verified by the UI switch. Existing app authorization and server write checks are retained. Source must be loaded before a new draft can be saved remotely.
- GitHub official permission tables checked on 2026-12-02: Contents (read; optional write for direct saves) and Metadata (read). Codespaces and Codespaces metadata are not needed. Help links to the complete official reference and distinguishes ordinary source files from GitHub workflow edits.
  - https://docs.github.com/en/authentication/keeping-your-account-and-data-secure/managing-your-personal-access-tokens
  - https://docs.github.com/en/rest/authentication/permissions-required-for-fine-grained-personal-access-tokens
- Replaced the source-file copy control: secure Clipboard API, user-gesture HTTP fallback, and a manual-copy modal if the browser refuses. Success is reported only on successful copy.
- Local TypeScript and 9 frontend tests passed. Docker runs all UI test files, not just port parsing. 15 CI tests passed, including actual queue lock contention. Runner no longer exits when enqueue briefly owns queue.lock.
- Host run `20261202T084739Z-c534f02b` passed; subsequent header/copy follow-up `20261202T084918Z-b9975abf` was stopped by a TypeScript optional-field error before deployment. Fixed and locally checked; final run `20261202T084949Z-6728ed40` passed in 20.52 seconds at 16:50:11 Taipei.
- Final source: `85169711e167a1ba964a60a72e0102ce950f461e-dirty`, SHA-256 `c3fd4b9bfb975a6fe0b70487ac44e54f3298be79b669009435bce82d56c64f33`. UI/API 200, both webhook routes 404, fork labels correct, disallowed/spoofed peers 403.
- Final browser regression completed after user login: existing Compose and missing Dockerfile share the editor/action layout; missing-file traceback is absent, Source files needed replaces Remote Error. Add draft → edit → Reset → Remove draft succeeded without tracking or remote mutations. Write toggle exposes two Review & Save actions; missing Dockerfile review supports an editable commit message, Cancel and Reset. Returning to copy mode removes both save actions.
- Follow-up removed an unnecessary draft write when opening review, so cancelling an unchanged missing-file template does not leave a stale override. Final deployment `20261202T085411Z-7b3628a6` passed at 16:54:33 Taipei (21.27 seconds), source SHA-256 `2fd1a1d48095f5e18b2eb65c46d01658215457601adddcd8f3ae6708796ded3b`; same base revision plus uncommitted changes. Browser rechecked final cancel and copy mode.
- Dark/light source cards and 390px layout inspected; document width 375px within a 390px viewport. Token help shows the exact two required repository items and official full-reference link. Screenshots refreshed; viewport and dark theme restored, test draft removed, no credentials entered or changed.
- Copy buttons reported successful API completion/checkmark with no HTTPS error. Browser automation uses a separate virtual clipboard, so native clipboard contents and paste could not be independently inspected. HTTP LAN fallback is implemented but has not been tested from a second machine. No new read-only credential was provisioned, and no real GitHub push was attempted.

## English UI redesign — 2026-12-02 16:26 (Taipei)

- Reviewed the last committed baseline `85169711` together with the accumulated uncommitted UI changes. The preceding implementation was not a new commit.
- Reused existing Mantine/mogh_ui controls and theme styles. Removed the standalone Historical bar, oversized informational banners, and the wide Ports table. Source metadata and responsive port rows now expose short English labels with optional details.
- Restored upstream header proportions: 32px generic server icon and h2/450 text, vertically centered. Token label, help icon and input share the same vertical center in the desktop form.
- Browser checks: Historical title click collapses; Enter expands; exactly one Historical button and zero old Collapse/Expand buttons. Hide/Show Server Stats works. Light and dark appearances were inspected.
- Ports preview updates with an unsaved host-port edit; Reset discards it. Info Dockerfile editing opens English Review changes, accepts an edited commit message, and Cancel → Reset returns to disabled save/reset buttons without a blank page. No commit was pushed and no application was deployed for this UI regression.
- Checked responsive Ports and Info at 390px and Ports at 1000px. Fixed a full commit hash overflowing the deployment header; after redeployment, document scroll width was 375px within the 390px viewport for Info, Config and History. History retains its contained table scrolling.
- Latest successful host run: `20261202T082540Z-b94cbe3b`, 16:25:40–16:26:01 Taipei, 20.87 seconds. Source revision `85169711e167a1ba964a60a72e0102ce950f461e-dirty`; fingerprint `dfea4b14cff7f2441ebc53a9c85336ef77869b70cdd84bba373abb8e23c65c8c`.
- Local TypeScript check and Docker frontend build passed. Rust build layers reused cache. UI/API return 200, webhook routes 404, source labels match the fork, disallowed peers and spoofed forwarding headers return 403.
- The Traditional Chinese guide was regenerated with English control names and real screenshots. Documentation and screenshot updates occurred after deployment. Changes remain uncommitted.
- Scope limits: not every legacy screen was rechecked at every width; real Git push and a second LAN machine were not exercised. Older records below describe their respective earlier versions.

## 先前修正與 CI/CD：主機部署完成

- 基礎 revision `85169711e167a1ba964a60a72e0102ce950f461e` 加未提交修改。
- 主機 runner 已啟動；run `20261202T070457Z-11195091` 完成，2026-12-02 15:16（台灣）。source SHA-256：`da2ef33a99e5fcec70b05a9113b0847648b56a31b5a2bab60cb37cba0ff6229c`。
- 原失敗是 Git 測試的 PathBuf 型別不符，已修正。Docker 建置中 Git 測試 1 項、Periphery 測試 6 項、前端 port parser 4 項及 TypeScript／正式建置均通過；CI 的 10 項回歸測試通過。
- 入口 UI/API 200，兩層 Webhook 404，Core／Periphery fork 標籤與 revision 正確，非允許來源及偽造轉送標頭均 403。
- 瀏覽器已確認 Deploy Monitor 品牌、API 品牌、標題、品牌與使用者名稱同為 16px；Historical 收起／展開及 Hide／Show Server Stats 正常，測試後恢復顯示。
- Providers 問號開啟繁體中文 token 說明，內容與密碼遮罩欄位正常。
- `bu18-history-check` 正確讀取 `${DEMO_PORT:-18080}:80`、Env 名稱與 loopback 綁定；儲存主機 port 18083 後 Deploy 成功，新增 2.0.4，瀏覽器實際開啟範例網站。再還原 2.0.3，18082 網站正常，Current 為 2.0.3，維持五筆 History。最後已清除 port override，保留原環境值。
- Info 追蹤既有 Dockerfile 成功，顯示 Run Directory `.` 及 `./Dockerfile`。提交確認預設 `[Deploy Monitor] Update ./Dockerfile`，可修改訊息並取消；未推送 GitHub。
- 驗收發現取消後 Reset 會因兩個編輯器共用 model 而白畫面；已改用不同 basename 的 model filename。15:57 部署完成，16:03 瀏覽器實測編輯 Dockerfile → Review & Save → 取消 → Reset，草稿消失、按鈕恢復停用且頁面正常；未推送遠端。
- 截圖 dashboard、settings、source、api、history、history-restore 及新功能附圖已更新；其他章節保留前版實測截圖，並非全部重新驗證。
- 第二台 10.255.x.x 電腦的實際網路路徑仍待現場確認；Git push 僅有本地 Git 自動測試，沒有為驗收而推送遠端。

## AWS 與快取改善：主機驗證完成

- 已直接移除 AWS EC2 SDK 與 39 個專用／不再需要的 lockfile 套件，保留 TLS 加密庫。
- 舊 AWS Builder 可解析但不得啟動的測試已在 Docker 中通過；`--locked` 仍保留，未用放寬 lockfile 的方式跳過一致性檢查。
- CI 改 20 GiB 快取目標、保留 40 GiB 可用空間；Dockerfile 使用 Cargo／Yarn cache mounts 與先依賴後原始碼的順序。
- 主機使用者已重新啟動 policy 2 runner；後續空閒時會自動重載程式。CI 14 項回歸測試通過，包含拒絕舊 runner、禁止重啟無關 PID，以及來源變更時實際停止建置子程序。
- 前一補修 run `20261202T072754Z-c7ce8a25` 完成編譯但因來源已修改而拒絕部署；舊服務持續執行。自動重排程已取消，下一輪包含 AWS 與快取改善，不再單獨全編小幅前端修改。

## 最後部署與可移植建置實測

- 冷快取 run `20261202T074622Z-3c56c04c`：15:46:22–15:57:30（台灣），667.46 秒。Git 1、Periphery 6、Core AWS 相容性 1 項測試，以及前端 4 項 port 測試與正式建置通過；Cargo 保留 `--locked`。
- 熱快取 run `20261202T080142Z-c162e21a`：16:01:42–16:01:52（台灣），9.58 秒，含檢查、Compose build、up 與 verify。Rust 與 UI 步驟 CACHED，無重新 Compiling。這是相同應用程式的快取重用量測，不代表修改 Rust 後也只需 10 秒；未單獨量測 AWS 移除的加速幅度。
- 最後來源 revision `85169711e167a1ba964a60a72e0102ce950f461e-dirty`；source SHA-256 `121c1bda2c54573b600a9c09b13f4475c8eee4ad90267182b0307cd58afcec15`。目前尚未 commit；本節與手冊為部署後補記。
- UI/API 200、Core 與 gateway webhook 404、Core/Periphery fork 標籤正確、非允許來源及偽造標頭 403、所有平台容器 running。
- Compose 共用 build anchor；`docker compose config --quiet`、`git diff --check`、CI 14 項測試通過。
- Dockerfile、Compose、Cargo 依賴的改善不依賴 runner。獨立建置／啟動／驗證與快取管理方式見 `../BUILDING.md`。
- 編輯器取消後 Reset 回歸通過，截圖 `screenshots/editor-reset.jpg`。

## 前版執行中的版本來源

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

- Deploy Monitor 品牌、Server icon、指定左側導航、本機 API 入口。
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
