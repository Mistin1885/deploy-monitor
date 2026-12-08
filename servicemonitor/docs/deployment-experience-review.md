# File Browser 部署經驗與改善

日期：2026-12-08。案例來源：`Mistin1885/filebrowser`，commit `1672af6a6ffc0ee59601e46e74e019f13e78365e`。

## 實際遇到的限制

| 問題 | 本次觀察 | 影響與改善 |
| --- | --- | --- |
| 所有 symlink 一律擋下 | 助手檢查與 Periphery 暫存來源都拒絕 symlink。實際三個連結都解析至 repo 內，包含測試資料夾與兩張圖片 | 改成逐一解析；安全相對連結保留，不要求修改原始碼。外部、斷裂、循環與無法完整檢查的連結才需處理 |
| fork 被當成可能解法 | 單純 fork 仍保留相同連結 | 明確告知 fork 不改變連結，也不代表 token 有寫入權限 |
| 主機儲存需求無法由助手完成 | 使用者指定 `/data/filebrowser`；助手只能接受 named volume，但管理員手動 Compose 已能掛載 | 新增精確 `/data/<directory>` 掛載審核；僅管理員可核准，顯示服務、來源、目的與讀寫模式，執行時再查權限 |
| 找到 Compose 不等於可部署 | `_docker/docker-compose.yaml` 是 Playwright、截圖、效能測試及驗證代理環境 | 列出 Dockerfile／Compose 候選與測試用途提示，要求讀取實際服務；缺少正式 Compose 時準備草稿 |
| 助手遇阻只叫使用者交給別的 AI | 缺少可審核的小範圍修復流程 | 新增 symlink 修復提案：移除指定連結，或以現有 repo 內文字目標檔取代；展示影響、勾選授權、確認後才 commit |
| 登入途中逾期 | Deployment 已建立，但送出 Deploy 前需重新登入 | 清楚區分已保存／已送出；助手 401 提示保留對話及草稿。過期審核可重新檢查後產生新確認，不重跑模型 |
| 建置期間看不到細節 | Updates 只有 Processing，完成後才有完整階段內容 | 助手執行卡顯示最後查詢時間及已回傳階段；尚無 log 時說明正在等待，避免誤判卡死或重複部署 |
| Running 不等於使用者已能操作 | File Browser 首次登入需自行設定密碼 | 分開報告建置、容器健康、瀏覽器登入與檔案操作。初始密碼日誌不送進模型；使用者自行完成改密碼 |
| 平台檔案與本機檔案可能不同步 | 本次透過 UI Defined Compose 建置固定 Git commit，另在 repo 保存 Compose 副本 | 文件明確說明來源模式及固定版本；本機修改不會自動更新 UI Defined Compose |

## 修改與授權流程

1. 檢查固定 commit，讀取 Dockerfile／Compose／README 與連結目標。
2. 安全內部連結直接保留；若有問題，說明精確路徑、目標與修復選項。
3. 提案卡列出每個檔案的變更與原因。移除只影響連結本身，不刪除目標；轉為普通檔案後不再隨原目標更新。
4. 使用者勾選同意列出的 source 變更，並輸入確認名稱。聊天中的「同意」不能代替此步。
5. 後端重新驗證身份、寫入權限、branch HEAD、symlink 身份及目標內容，只提交核准的路徑，禁止 force push。
6. 寫入成功後重新檢查新 commit；儲存部署設定與 Deploy 仍分開審核。

如果帳號只有讀取權限，保留審核內容給使用者手動修改。不自動另建 repo、不擴大 token 權限、不反覆重試失敗的 Git 寫入。一般業務程式、套件鎖檔與資料庫變更仍交給開發 AI。

## 儲存審核界線

允許管理員審核 `/data/<directory>` 下的明確 bind mount，預設不勾選。核准綁定精確映射，執行前重新確認管理員身份。這不代表系統已驗證主機目錄權限或主機既存 symlink；審核畫面會提示檢查。其他主機路徑、Docker socket、privileged、host networking 與自訂 volume driver 不在助手範圍內。

來源暫存不會透過 symlink 遞迴複製資料，也不允許部署 overlay 透過 symlink 寫進其他來源路徑。既有容器、資料目錄與 File Browser 本身不因這次平台修改而重新部署。

## 後續可獨立改善

- **真正即時的 Docker build log**：目前僅顯示平台已回傳的階段；逐行串流需要改 Core／Periphery 執行通道。
- **單一部署設定來源**：讓 UI Defined Compose 可明確轉存 Git，並顯示與 repo 副本的差異。
- **更完整 preflight**：由目標主機檢查資料目錄可寫性、UID/GID、磁碟容量及實際 socket 衝突；目前不能把 YAML 通過說成這些檢查都通過。
- **首次登入交接**：由部署驗證卡提供入口與待辦，不由模型讀取或代設帳密。
- **端到端部署驗證**：除了容器 health，再以預先核准的探測路徑檢查 HTTP；檔案服務則提供非敏感測試檔的上傳／下載驗證。避免任意 URL 探測擴大網路存取範圍。

## 驗證範圍

新增測試涵蓋安全／外部／斷裂／循環連結、含空白路徑、目標內容竄改、branch drift、精確刪除與非 force push、掛載授權缺失／映射變更／管理員撤權、過期審核與初始密碼遮蔽。
實際 File Browser 三個 symlink 已用固定 commit 的 Git tree／blob 重新檢查，全部可安全保留。
主機 Docker 與瀏覽器驗證結果以交付時的執行報告為準；單元測試不代表第三方應用已完整通過部署驗證。
