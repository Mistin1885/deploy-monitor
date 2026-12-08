# Nextcloud 部署經驗與改善

日期：2026-12-08。來源：`Mistin1885/nextcloud-server`，分支 `deploy-35.0.3`，commit `88be43afa0f18000749b51cd56482d97faf6a5d8`。此 commit 已包含測試部署檔，工作目錄乾淨，不另建空 commit。

## 實際觀察與這次修改

| 遇到的問題 | 原因／證據 | 這次處理 |
| --- | --- | --- |
| 助手聲稱找不到 `compose.test.yaml` | 檢查程式在挑選部署檔前截取前 3,000 個 blob；大型 repo 的 `apps/` 占滿清單。自動讀檔也只識別四個預設 Compose 檔名 | 保留 GitHub 回傳的完整路徑證據，優先呈現 Compose 變體、Dockerfile、`.gitmodules`、README。模型摘要仍有限制，回報省略數量；API tree 截斷時可在固定 commit 查詢精確路徑，查證成功後補入證據 |
| Docker build 需要 `3rdparty`，普通 clone 未取回內容 | `3rdparty` 是 pin 到另一個 repo commit 的 Git submodule | 檢查結果列出 submodule 路徑／commit；助手先讀 `.gitmodules` 與部署 README。Pre Deploy 說明補上從 repo root 初始化 submodule 的做法、URL 與權限檢查，不自動套用跨 repo 憑證或產生替代依賴 |
| Deploy 約 14 分鐘期間缺乏回饋 | 此次 clone 約 10 分 34 秒，build 約 3 分鐘；Core 在 Periphery 回應後才收到完整階段 log | 所有 Deployment 分頁提供進行中執行卡、經過時間、最後成功查詢時間、失敗提示與 execution link；明確說明不是百分比或逐行建置進度，避免重複送出 |
| 首次 Deploy 的短暫 Confirm 按鈕難以操作 | 首次部署使用有時限的二次點擊，重部署才使用確認視窗 | 首次與重部署統一用穩定確認視窗，遵循既有管理員確認偏好；執行中停用重複送出 |
| Compose Config log 與部署資訊包含明文環境密碼 | 原先僅遮蔽平台 Secret 插值，使用者直接填入 Environment 的值沒有納入 | 普通敏感環境變數加入 log replacers；成功渲染的 Compose 證據遮蔽所有服務環境值與 build args。執行及 History 所需原始設定保留於原本私有路徑，只有對外回傳的證據遮蔽；失敗的 config stdout 不保留 |
| Running／healthy 之後網站仍未安裝 | 需要以 `www-data` 執行 repo 的 `nextcloud-test-install`，之後 `occ status` 才回報 installed=true | Services 顯示 Docker 原始 status；助手結果卡分開提供容器證據與應用初始化、HTTP/login、檔案操作待驗證項目。助手先讀 README／安裝腳本，不從容器狀態推論應用可用 |
| 首次初始化與每次部署的 hook 容易混淆 | Nextcloud 安裝會寫入資料庫與設定，不適合不加判斷地在每次 Post Deploy 重做 | UI 與助手明確區分一次性初始化／可重複啟動／背景作業；不把安裝或重設密碼自動變成 recurring hook。這次沿用手動受控初始化，不擴大助手任意終端執行權限 |

## 已完成的 Nextcloud 驗證

- 本機部署設定測試 7 項通過。
- Deploy Monitor 完成來源建置，App 與 PostgreSQL 容器均 healthy。
- 初始化後 `occ status`：installed=true、maintenance=false、needsDbUpgrade=false。
- admin 已登入，瀏覽器可開啟儀表板、管理頁與檔案頁。
- App 的 config、custom_apps、data 實際掛載於 `/data/nextcloud`；入口 `http://127.0.0.1:18880/`。
- 未宣稱完成跨網段、Cloudflare、大檔 chunk upload、上下載完整性或正式環境驗收。

## 邊界與後續工作

1. **Clone 效能**：此次未把所有 repo 強制切成 shallow clone，避免破壞固定舊 commit、分支切換與相對 submodule。後續可加入明確的 clone 策略設定及相應整合測試；目前進度改善不代表 clone 已變快。
2. **即時 log**：本次提供真實 execution 狀態與計時，不宣稱已完成 Core／Periphery 逐行串流。此項需獨立調整執行通道、緩衝及斷線恢復。
3. **機密範圍**：本次修正新產生的 Compose 執行證據；不刪除或遷移既有 Updates／deployed config，不保證遮蔽第三方應用任意輸出的所有秘密。歷史記錄應限管理者存取，若曾提供給非預期對象，另行安排輪替。
4. **安全與資料**：未重新部署 Nextcloud、未修改其密碼或清除資料。未以助手自動執行安裝／migration 換取便利。
5. **測試部署限制**：Nextcloud 後台仍有 HTTP/HSTS、通知、維護時段、MIME 遷移、記憶體快取、郵件及選用 PHP 模組等提示。正式入口與背景排程應另行配置。

## 平台回歸驗證

回歸測試涵蓋大型 repo 部署檔優先選取、Compose 非預設檔名、submodule commit 證據、截斷 tree 的精確讀檔與敏感路徑阻擋、healthy 不等於 installed，以及明文／引號環境值及渲染 Compose 遮蔽。完整 Docker build、來源標籤與瀏覽器驗證結果以交付報告為準。

## 地端依賴限制

助手新增後端檢查，不只依賴模型遵循 prompt。固定 commit 的來源、部署草稿及目前 Environment 都會檢查；建立／啟動／重新部署在確認執行前再次檢查。發現雲端服務連線則阻擋；只有 SDK 線索或檢查未完成時標為待查證，也不放行。大型 repo 可接續分批檢查。

泛化 prompt 涵蓋資料庫、Auth／RLS、Storage、Realtime、cache/session、queue/jobs、搜尋／向量索引及必要推論／外部 API。要求開發 AI 保留功能與資料，選擇合適的地端替代、提出備份與移轉計畫，並完成斷網下的核心功能驗證。PostgreSQL 是選項，並非所有資料模型的直接替代。

這是保守的靜態檢查，並非網路隔離證明。SDK 線索目前不能只憑聊天聲稱自架而豁免；即使是自架 Supabase 或 S3 相容服務，保留相同 SDK 仍可能停在待查證。文件、測試、依賴套件目錄與 lockfile 不作為直接 runtime 證據；任意動態載入、submodule 內容及執行期外部設定仍需額外驗收。限制套用於助手部署流程，既有手動控制與運行中的服務不受改動。

## LangGraph 測試環境修復

先前重複出現缺少相依套件，是開發測試使用系統 Python 或不完整臨時環境。新增統一入口 `bash servicemonitor/assistant/test.sh`，使用可重用的 `.dev/assistant-venv`，依映像的 requirements 安裝並確認版本，實際匯入 LangGraph、LangSmith 與 SQLite checkpoint workflow。相依套件缺少會使 setup 失敗，不再以略過測試表示成功。

主機 CI 在建置映像前執行同一入口，已成功建立環境；隨後在代理工作環境再次執行也通過，沒有重新安裝或缺少 LangGraph。`.dev/` 不進 Git 或 Docker context。

## 本次交付驗證紀錄

- CI run：`20261208T055859Z-4b6550ba`，結果 passed。
- 執行來源：`aeaa427b48c38c478aad7fffb84e6b12f353313f-dirty`，來源指紋 `5ac0bb87141959f119fdf0568f079901cf4b842b5ca7c1eb7875e214fc14896e`。本節紀錄在部署後補寫；應用程式碼未再變更。
- 主機 CI 流程測試 20 項、Rust 檢查、UI build、Docker build、來源標籤及運行健康驗證通過。
- 助手測試共 144 項：136 通過、8 項 Gradio runtime 測試由獨立 Docker 階段負責；本機與助手映像測試結果一致。
- 瀏覽器確認新增 Docker status 與初始化提醒；部署確認視窗可開啟及取消，未觸發 Nextcloud 重部署。深／淺色與 390px 窄螢幕已檢查，最後還原原本視窗與深色模式。
- Nextcloud App 與 DB 在平台更新後仍為 healthy。進行中部署卡尚未以新的一次完整 Nextcloud 部署驗證；其 UI build 與資料查詢流程通過檢查。
