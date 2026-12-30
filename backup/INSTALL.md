# Backup Agent 安裝與維護

Backup Agent 是在 Docker 主機上執行的 systemd 服務。管理員透過 Deploy Monitor Core 提交操作，Agent 負責列出掛載、匯出資料庫、執行 Restic、排程與隔離還原。兩者透過本機 Unix socket 通訊，無須開放網路連接埠。

每台提供 Backup 頁面的 Core 主機安裝一次。它只掃描該主機的 Docker Engine，不會自動涵蓋其他 Server。只接收 R2 備份的儲存端不需安裝。要在新機使用 UI 還原，請在新機安裝 Core 和 Agent。

## 1. 首次安裝

以下以 Ubuntu 24.04、systemd、一般 rootful Docker 為例。使用可信任的 Deploy Monitor checkout，在 repo 根目錄執行。Agent 以 root 運行，請先檢查安裝腳本與規則。

```bash
python3 --version
sudo docker version
sudo apt-get update
sudo apt-get install restic curl
restic version
curl --help all | grep -- --aws-sigv4
```

確認 Python 3.12 以上、Docker 顯示 Server 資訊、Restic 至少 0.16.4。若套件版本太舊，先透過主機核准的套件來源更新。Test connection 需要支援 --aws-sigv4 的 curl。安裝程式會檢查此選項及 Restic 執行檔是否存在。

```bash
sudo bash backup/install-ui.sh
sudo systemctl is-enabled dm-backup-ui.service
sudo systemctl is-active dm-backup-ui.service
sudo test -S /run/dm-backup-ui/control.sock && echo 'Socket OK'
```

應看到 enabled、active 與 Socket OK。安裝程式將程式和規則複製到 /opt/dm-backup，註冊服務並開機自動啟動。全新安裝不需 R2 金鑰，也不會開啟備份排程。

## 2. 驗證 Core 連線

同版 servicemonitor/compose.yaml 的 core 服務需要唯讀掛載 `/run/dm-backup-ui:/run/dm-backup-ui:ro`。已運行新版 Core 可直接開啟頁面。若仍用舊版，請按 [本機部署流程](../servicemonitor/CICD.md) 更新 Core，單獨重啟 Agent 無法新增容器掛載。

以管理員開啟 Resources → Backup → Backup scope → Refresh。展開專案應能看到來源勾選框、Host 路徑與服務掛載。此檢查不需連到 R2。接著依[備份操作說明](README.md)建立或連接儲存庫。新機還原時選 Use existing backup repository，保持 Manual only。

## 3. 更新或重啟

先查看 Activity，避開執行中的工作及下一次排程。安裝會覆寫 /opt/dm-backup 下的 rules.json 和 defaults.json。若有自訂，先在 root 私有目錄保留副本，將差異合併至新版規則後再安裝。

```bash
sudo bash backup/install-ui.sh
sudo systemctl restart dm-backup-ui.service
sudo systemctl is-active dm-backup-ui.service
sudo test -S /run/dm-backup-ui/control.sock && echo 'Socket OK'
```

已啟動的服務需明確 restart 才會載入新版。更新保留既有連線與排程，重啟後可能補跑逾期工作。重新整理 Backup scope 並核對選取範圍。若只需暫停排程，將 Run every 改為 Manual only 並儲存原範圍。

### 從 5c0b93f1 更新為支援本機規則的版本

若主機已安裝 5c0b93f1 版 Agent，這次只有 runner.py 需要更新。確認沒有工作執行，從最新 repo 根目錄執行下列指令可保留主機自訂規則。其他版本請先核對差異，依上一節完整更新。

```bash
sudo install -m 700 backup/runner.py /opt/dm-backup/runner.py
sudo systemctl restart dm-backup-ui.service
sudo systemctl is-active dm-backup-ui.service
sudo test -S /run/dm-backup-ui/control.sock && echo 'Socket OK'
bash servicemonitor/cicd.sh deploy
```

Core 和 Agent 都更新後重新整理 Backup，未連 R2 時可以直接儲存規則。只更新其中一個仍會受到舊版限制。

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
