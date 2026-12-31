# Backup Agent 安裝與維護

Backup Agent 是在 Docker 主機上執行的 systemd 服務。管理員透過 Deploy Monitor Core 提交操作，Agent 負責列出掛載、匯出資料庫、執行 Restic、排程與隔離還原。兩者透過本機 Unix socket 通訊，無須開放網路連接埠。

每台提供 Backup 頁面的 Core 主機安裝一次。它只掃描該主機的 Docker Engine，不會自動涵蓋其他 Server。只接收 R2 備份的儲存端不需安裝。要在新機使用 UI 還原，請在新機安裝 Core 和 Agent。

## 1. 首次安裝

以下以 Ubuntu 24.04、systemd、一般 rootful Docker 為例。使用可信任的 Deploy Monitor checkout，在 repo 根目錄執行。Agent 以 root 運行，請先檢查安裝腳本與規則。

在 repo 根目錄以可存取 Docker 的帳號直接執行部署。只在安裝 Agent 時會用 sudo，不需要用 sudo 跑整個 CI/CD。

```bash
bash servicemonitor/cicd.sh deploy
```

部署會在清理和建置前檢查主機工具。若顯示 WARNING，依畫面列出的缺件複製安裝指令，再次執行 deploy。以只缺 Restic 和 curl 為例：

```bash
sudo apt-get update
sudo apt-get install -y restic curl
bash servicemonitor/cicd.sh deploy
```

只想檢查相依套件時，執行 `bash backup/install-ui.sh --check-deploy`。需系統 Python 3.12 以上、Restic 0.16.4 以上、支援 --aws-sigv4 的 curl、systemd 和 Docker Engine。若 apt 候選版本太舊，先透過主機核准的套件來源更新。Docker CE 套件需先設定 Docker 官方 apt 來源。已使用其他發行版的 Docker 時請使用對應的套件來源。

通過建置及來源核對後，部署會執行 backup/install-ui.sh，將程式和規則安裝到 /opt/dm-backup，啟用開機自動啟動並重啟 Agent。確認服務 active 且本機 socket 回應正常才會更新容器。全新安裝無須 R2 金鑰，也不會自行建立排程。

```bash
sudo systemctl is-enabled dm-backup-ui.service
sudo systemctl is-active dm-backup-ui.service
sudo test -S /run/dm-backup-ui/control.sock && echo 'Socket OK'
```

## 2. 驗證 Core 連線

同版 servicemonitor/compose.yaml 的 core 服務需要唯讀掛載 `/run/dm-backup-ui:/run/dm-backup-ui:ro`。已運行新版 Core 可直接開啟頁面。若仍用舊版，請按 [本機部署流程](../servicemonitor/CICD.md) 更新 Core，單獨重啟 Agent 無法新增容器掛載。

以管理員開啟 Resources → Backup → Backup scope → Refresh。展開專案應能看到來源勾選框、Host 路徑與服務掛載。此檢查不需連到 R2。接著依[備份操作說明](README.md)建立或連接儲存庫。新機還原時選 Use existing backup repository，保持 Manual only。

## 3. 更新或重啟

日常更新使用 `bash servicemonitor/cicd.sh deploy` 即可。先查看 Activity，避開正在執行的工作和下一次排程。若 Agent 正在執行工作，安裝會中止，待完成後重新執行。首次從沒有更新鎖的舊版升級時，請避免同時手動啟動工作。

更新會保留連線、已儲存的策略與排程。重啟後可能補跑逾期工作。若要暫停排程，先將 Run every 改為 Manual only 並儲存。安裝會保留已自訂的 rules.json 和 defaults.json，並在 /opt/dm-backup 下提供新版 .dist 檔供比對。舊版沒有 .dist 時，若主機檔案與新版不同，也會先保留。自行合併規則後請重新整理來源、核對並儲存策略。

如只需更新 Agent，或使用不會要求 sudo 的背景 request 模式，請在主機另外執行：

```bash
sudo bash backup/install-ui.sh
```

此腳本已包含 restart 與連線檢查。若此主機刻意不管理 Agent，直接部署可用 `bash servicemonitor/cicd.sh deploy --skip-backup-agent`。

## 4. 故障排除

```bash
sudo systemctl status dm-backup-ui.service --no-pager
sudo journalctl -u dm-backup-ui.service -n 60 --no-pager
```

| 畫面或症狀 | 檢查項目 |
| --- | --- |
| Host agent required | 依序確認服務、socket、Core 目錄掛載。不要放寬 socket 權限。 |
| 要求更新 Agent 或無子項目勾選 | 確認 Core 與 Agent 來自同一版，執行第 3 節後重新整理瀏覽器。 |
| NO RESOURCE | 檢查持久化掛載、資料庫類型以及已安裝的 rules.json。修改規則後重新整理、審核並儲存策略。 |
| Test connection 無法點選 | 確認已更新並重啟主機 Agent，使用 localhost 或 HTTPS，填妥帳號 ID、bucket 和兩個 S3 金鑰。 |
| 無法儲存 | 不需要先連接 R2。確認 Agent 已更新並重啟，選取至少一個來源並確認部分備份風險。若來源重疊或掛載有變，需重新檢查範圍。 |

設定檔 /var/lib/dm-backup-ui/settings.json 含明文憑證。不要貼出內容、加入 Git 或分享給其他容器。請另外保管 Restic 密碼及儲存庫位置。預設還原至 /var/lib/dm-backup-ui/restores/，不覆寫線上資料。
