# Docker 主機增量備份

在**每台資料來源主機**獨立執行，不依賴 Deploy Monitor API。可涵蓋同一 Docker Engine 上的 Deploy Monitor、Service Hub 及其他應用。Restic 第一次建立完整快照，之後以同主機、同策略上次成功快照為 parent，去重並加密。每個快照都可單獨還原。資料庫每次匯出全量邏輯備份，再由 Restic 去重，沒有 WAL/PITR 或自動切換能力。

## 在 Deploy Monitor 使用 Resources → Backup

只有已啟用的 platform admin 可以看見頁面及使用 /access/backup。UI 管理 Core 所在的單一 Docker 主機。既有 CLI 的目的地和設定檔仍獨立可用。切勿讓兩組排程同時管理同一 repository 和保留策略。

### 主機安裝

[Backup Agent 安裝、升級與故障排除](INSTALL.md)

使用新版 Compose 部署 Core，確認其唯讀掛載 /run/dm-backup-ui。來源及復原主機各安裝一次。Ubuntu 24.04 範例，請從 repo 根目錄執行。

```bash
sudo apt-get install restic curl
restic version  # 使用 0.16.4 或以上
bash servicemonitor/cicd.sh deploy
sudo systemctl status dm-backup-ui.service
```

代理只監聽權限受限的 Unix socket，不開網路埠。Core 不掛 Docker socket。安裝不會設定 R2 或自動上傳。代理更新時，請確認沒有執行中的工作，直接執行 deploy 會安裝、重啟及驗證代理。僅更新代理時執行 `sudo bash backup/install-ui.sh`。沒有代理時，其他服務可以照常使用。代理有主機 root 權限，只安裝可信任版本。禁止讓其他容器或帳號讀取代理 socket、設定或復原目錄。

透過 HTTPS 或 localhost 輸入憑證。若只有 LAN HTTP，請從筆電執行 `ssh -N -L 127.0.0.1:19121:127.0.0.1:9120 USER@SERVER`，開啟 http://127.0.0.1:19121/backup 登入。操作前確認公司允許上傳選定資料。

### 先儲存規則，稍後連線

在 Configure 勾選來源、設定 Run every 與保留份數，再按 Review and save → Save policy。規則由這台主機的 Agent 保存，不需要 R2 帳號或金鑰。重新整理即可檢查已儲存的範圍。儲存策略不會建立本機資料快照。

- 尚未連線時，Back up now、檢查、快照讀取及還原都不可用。有設定週期時會顯示 Waiting for repository，不會累積逾期工作。
- 首次連線、初始化或切換到不同的 Account ID、bucket 或資料夾時，保留來源、週期與保留份數。有設定週期時顯示 Paused，請核對目的地並再次 Review and save → Save policy 才啟動排程。選 Manual only 時仍只會手動備份。
- 同一位置更新金鑰並重新連線，保留原來的下次執行時間。連線失敗不會取代原本設定。請先儲存規則再進行連線，尚未儲存的勾選不會保留。

### 如何選擇 Restic 儲存庫

先在 Cloudflare 建立 R2 bucket。Deploy Monitor 的初始化只會建立 Restic 儲存庫。即使在新主機上，若要還原或接續原本的備份，仍應使用既有儲存庫。

在 Repository 輸入 Account ID、Bucket name、Repository folder、Access Key ID 和 Secret Access Key，按 **Test connection**。Agent 只透過 R2 ListObjectsV2 讀取一頁清單，不上傳檔案、不儲存此次金鑰，也不會更改排程。測試不需 Restic 密碼，無法證明具有寫入或刪除權限。

| 檢查結果 | 下一步 |
| --- | --- |
| 發現 config 與 keys/ | 自動選取 **Use existing backup repository**。輸入原 Restic 密碼後正式連線，以確認能解密並列出快照。 |
| 路徑空白且沒有其他清單頁 | 自動選取 **Initialize new backup repository**。首次備份才設定新密碼。若要復原，請先重新核對 bucket 和資料夾，避免誤建另一個儲存庫。 |
| 有其他物件或無法辨識 | 不允許初始化。請確認資料夾層級，或選擇空白的專用路徑。 |
| 找不到 bucket、拒絕存取或逾時 | 確認 Account ID、bucket 名稱、金鑰權限、主機時間與連線。這些錯誤都不會被視為空路徑。 |

變更位置或 R2 金鑰後須重新測試。初始化前 Agent 會再次檢查資料夾。正式連線或初始化不會清空已儲存的本機規則。

### 首次建立與排程

1. Cloudflare Dashboard → R2 Object Storage → Overview → Create bucket，選 Standard，維持私有。使用預設全球端點。請勿使用自動物件到期政策，版本間共用資料區塊。
2. 在 Account Details 複製 Account ID。API Tokens → Manage → Create Account API token → Object Read & Write → 限定剛才的 bucket。保存 Access Key ID、Secret Access Key，勿填入 Cloudflare 登入密碼。[官方說明](https://developers.cloudflare.com/r2/api/tokens/)
3. Resources → Backup → Repository → Test connection → Initialize new backup repository。指定 bucket、專用資料夾與全新 Restic 密碼（至少 16 字元）。請在受控密碼庫另存密碼及位置。主機憑證以明文保存在 root 私有的 /var/lib/dm-backup-ui/settings.json，不會由 API 回傳。需另外保護主機磁碟。復原只需要有效的 R2 憑證和原 Restic 密碼。
4. Configure 預設不勾選。搜尋 project、服務和來源路徑，展開每列確認範圍。Include visible 和 Execute 只變更篩選後的列。Review and save 會列出所有勾選，包含其他篩選條件下的選擇。NO RESOURCE 表示目前沒有可選的備份來源。共用路徑衝突時不能保存。排除應用資料仍可能在平台 DB、stacks checkout 和歷史版本保留程式或設定，請按資料分類審核。
5. 先用 Manual only，儲存後按 Back up now。Check integrity 檢查 repository 結構。Activity 顯示最近 100 筆操作及 Operator 帳號，Scheduler 代表排程，舊紀錄無帳號時顯示 Unknown。確認隔離還原後再設定週期，首次排程從儲存時間加上選定間隔開始。排程由主機代理執行，主機重啟後補一次逾期工作。執行期間拒絕重複操作。日曆保留規則的清理只在成功的 scheduled 備份及檢查之後進行，作用域是同一主機名稱與策略標籤，變更範圍仍會套用到歷史快照。復原演練請使用不同主機名稱且保持手動模式。

### 選擇備份子項目

展開 Deployment / Project 後，Host 為主機來源，下一行為服務、容器內路徑及掛載權限。藍色 RO 表示唯讀，青綠色 RW 表示可讀寫。Config 是設定檔，Files 是檔案來源，Selected folders 僅依主機規則收錄指定內容，MongoDB 與 PostgreSQL 使用邏輯匯出。Shared 代表同一專案有多個掛載共用此來源，一次勾選會一起生效。

- **Included / Excluded** 表示整個項目納入或排除。展開後可逐項勾選，Include all / Exclude all 只作用於該專案。Include visible 會將篩選結果中的所有可用來源勾回，包含先前取消的子項目。
- 停止容器不影響勾選及儲存。初始化容器和正式資料庫若共用相同主機目錄、容器掛載位置、資料庫類型與 PostgreSQL 的 PGDATA，可同時勾選或只選正式專案。共用資料會隨納入的專案備份一次。執行時只透過勾選範圍內可用的容器匯出。若無法匯出、資料目錄設定不相容或相同掛載有多個運行中的資料庫，工作會失敗且不清理舊快照。Agent 不會啟動容器或改用直接複製資料庫目錄。
- **Partial** 表示僅納入部分來源。Review and save 會列出排除的路徑，管理員需確認風險才能儲存。例如只備份設定檔而漏掉 MongoDB 或金鑰，可能無法還原使用者、部署設定或解密資料。
- **NO RESOURCE** 表示沒有可用來源或個別來源需要主機規則。先確認資料是否寫入持久化掛載，再檢查 rules.json。可只選其他可用來源並確認風險。系統不會自行改用複製執行中資料庫檔案的方式。
- 儲存前可用 Cancel 返回修改，Back up now 只用已儲存的範圍。新增或變更掛載後應重新整理並核對，再次儲存。排除不會刪除舊快照，也無法移除另一份獨立副本中的相同內容。

## Manage 與緊急復原

- **Storage budget** 可先離線儲存正整數 GB，預設 10 GB（十進位）。首次連線或換位置須在該位置重新儲存才啟用容量清理。Refresh 會分頁查詢該 R2 資料夾所有物件的總大小，包含其他主機的物件。請使用專屬資料夾。這是軟上限，並非帳單或整個帳戶的使用量。R2 Standard 每月免費 10 GB-month 以每日峰值平均計算，上傳及 prune 可能暫時增加容量。
- 手動和排程備份都會檢查容量。備份與完整性檢查成功後，排程先套用原有保留規則。若啟用容量清理且仍超過預算，依序刪除本主機相同策略標籤最舊的可刪快照，每次最多 1 或 2 份，預設 2。每刪一份執行 prune、check 及重新計量。容量清理可縮短原有保留期限，兩種自動清理都保留最新 N 份（預設 3）及受保護快照。無法計量時跳過容量清理。獨立 CLI 和 timer 不使用 UI Agent 設定或保護清單。
- **Alerts** 設定容量、逾時、失敗與完成通知。Core 每 20 秒接收 Agent 事件，透過 Alerts、鈴鐺及符合 Custom 條件的既有通知端點發送。完成通知直接歸入已解決。逾時超過 15 分鐘由運作中的 Agent 檢查，停機期間無法即時發送。警示與失敗可在 Alerts 開啟 Open 篩選後查看及關閉。
- **Snapshots** 顯示還原大小與當次新增量。舊版缺少還原大小可按 Calculate sizes 補算，可能需要讀取大量遠端索引。新增量不等於刪除後釋放量。勾選後 Execute → Delete snapshots 只處理目前篩選內的選取，最多 100 筆。確認日期、主機和 ID 後輸入小寫 `confirm`。手動刪除可低於最低保留數，無法撤銷。
- **還原 A 再取回 C**。同一主機及標籤依序有 A、B、C 時，還原 A 前本機 Agent 會保護最新 C。從 Activity 找到原操作者的 Restore snapshot，按 Restore recovery point 或在 Manage 選 C → Restore。若清單尚未載入先按 Refresh。兩次各自產生經驗證的獨立目錄，不改線上服務，不會自動匯入 DB。確認不再需要保護時由任一 Admin 點 Protected 並輸入 `confirm` 解除。保護紀錄存在本機 Agent，依位置區分，不能阻止別台 Agent、獨立 CLI 或外部儲存管理工具刪除。建議每個 Repository 只由一台 Agent 負責清理。

### 從新主機還原

1. 新主機安裝乾淨的 Deploy Monitor 及代理，使用其本機 admin 登入。Repository → Test connection → Use existing backup repository，填相同 Account ID、bucket、資料夾、原始 Restic 密碼與有效的 S3 keys。**不要按 Initialize new backup repository**。無須建立舊的 Deployment 或上傳任何資料。
2. Manage → Refresh，依來源主機與時間搜尋，再展開 Snapshot ID。僅連接受信任、由自己管理的 repository。Restore → Restore and verify 會重新確認快照存在，檢查解壓後容量加 5 GiB 預留，然後還原至新的私有目錄並驗證。未完成的 -pending 快照無法選取。
3. Activity 查看完整路徑。預設為 /var/lib/dm-backup-ui/restores/ 下的唯一目錄。失敗可能留下部分檔案，需管理員檢查，不會自動刪除。若需第二顆硬碟，可透過 systemctl edit dm-backup-ui.service 在 [Service] 設定 Environment=DM_RESTORE_MOUNT=/mnt/recovery，重啟代理。該掛載點需由 root 持有且群組與其他人不可寫。
4. 此操作還原並驗證檔案及 DB 匯出檔。依下方第 5 節與 manifest.json 在隔離環境匯入資料庫、確認服務版本及金鑰再切換，UI 不會直接改寫正在執行的管理平台或應用。

## 1. 安裝與隔離測試

以 Ubuntu、Python 3.10+、Docker CLI、Restic 0.16.4+、systemd 為例。以下安裝在來源主機執行，建議使用受信任且由 root 管理的腳本副本。Docker socket 權限相當於主機管理權。請勿把密碼、盤點清單或 repository 放進 Git 或 Docker build context。

```bash
# 從 deploy-monitor repo 根目錄執行
sudo apt-get install restic curl
cd backup
python3 -B -m unittest -v
python3 -B smoke.py
sudo install -d -m 700 /opt/dm-backup /etc/dm-backup /backup
sudo install -m 700 backup.py schedule.sh render_timer.py /opt/dm-backup/
sudo install -m 600 rules.json defaults.json *.in /opt/dm-backup/
sudo -i
cd /opt/dm-backup
umask 077
```

`smoke.py` 使用臨時檔案、真實 Restic 及 SQLite，建立兩次快照後還原並比對，無須 Docker。後續指令假設已在 root shell。若不使用預設路徑，修改安裝目的地、後續指令及 timer 參數即可。

## 2. 只讀盤點與審核

```bash
./backup.py discover > /etc/dm-backup/candidate.json
# 第一次才建立 config，避免覆蓋既有策略
cp -n /etc/dm-backup/{candidate,config}.json
editor /etc/dm-backup/config.json
./backup.py plan
```

- `discover` 只呼叫本機 Docker ps / inspect，包含已停止容器。可指定 `--socket /absolute/docker.sock` 或 `DM_DOCKER_SOCKET`。輸出只有掛載與規則等資訊，無完整環境變數。檔案仍含內部路徑，請保密。
- `projects` 預填全部 Compose project，獨立容器以 @容器名稱標記。**只保留打算備份的項目**，例如排除測試環境。未選專案的 mount 規則不用刪。選定專案掛載增減、變更來源、專案消失或同一掛載有多副本歧義時會中止，其他新增專案只列出 Out of scope。重新 discover 到 candidate，審核 diff 後合併，勿直接覆蓋舊設定。
- `mounts[].mount` 依序為 project、service、容器路徑、主機來源、類型、volume 名、可寫。主機來源取自實際 Mounts.Source，可辨識管理員自訂路徑、相對路徑解析結果、唯讀資料及 named volumes。需本機可讀，使用 canonical 絕對路徑。tmpfs 不會列入。
- `platforms` 列出辨識到的管理平台，預設納入其 `files`。其他專案的 `env_candidates` 只是工作目錄推測值，不會自動納入。將需要的額外部署設定、未掛載資料或已卸載的 volume 資料目錄放進 `extra`。不要直接加入整個 /data、Docker root、資料庫實體目錄或備份根目錄。根目錄下的 symlink 不會展開，須另列實體目標。
- 核對每個 method 和 `plan` 的 files、sqlite、mounts。檢查資料碟確實掛載且內容合理，路徑相同但底層變空無法單靠 inspect 辨認。僅在同意範圍與目的地後把 `approved` 改為 true。plan 不執行資料庫匯出、不上傳、不初始化。
- 未知應用的資料類型須人工確認，尤其自行封裝的 DB 映像。沒有容器的孤立 volume、容器 writable layer、外部 DB、非本機儲存驅動及其他 Docker host 不會自動涵蓋。若新容器使用相同掛載但已改成不同資料庫引擎，請重新審核。

### discover 的範圍與升級

1. 呼叫指定本機 socket 的 `docker ps -aq --no-trunc` 及 `docker inspect --type container`，不依賴登入帳號的 UI 權限。包含同一 Engine 上與平台無關的容器。只列出掛載及設定路徑，不掃描整顆磁碟、不讀取 .env 內容、不匯出 DB。
2. 依 `defaults.json` 的 profiles，用 Compose project 或 image 名稱完整比對。可自訂名稱、必備掛載與服務、相對檔案。透過 Compose labels 的 working_dir 定位檔案，優先使用 config_files 和 environment_file，缺少時分別推定 compose.yaml 和 .env。非標準部署請核對並修改 platforms 下的 files。移除 projects 中的專案也會移除其平台檔案，extra 則固定納入。
3. 同機運行兩套平台時，請確認 platforms 內同時有 deploy-monitor 和 service-hub 兩個 profile。完全不存在容器的專案無法被發現，改過兩種識別名稱時須先調整 profiles。已辨識的平台缺少必備掛載、指定檔案或 Compose 路徑變動會使 plan/run 中止。plan 與還原 manifest 的 services 也列出沒有掛載的 Gateway 及映像 ID。
4. 舊版 config 缺少 platforms 時，請重新產生 candidate，對照原設定保留 repository、work、name、retention、extra、選定專案及自訂規則，重新 plan 和核准。不要直接沿用舊的掛載規則。預設包含金鑰、帳號及歷史資料，送至異機或雲端前核對授權。
5. /backups 指平台原生歷史備份來源。請把 Restic repository 和工作區放在這些來源之外。Periphery 的 stacks 可能含完整 checkout 和自訂檔案，檢查容量及資料庫重疊。若自訂 stack_dir 在 root 之外，另以 extra 指定，必要時改 subset。可將已存在、絕不能遺失的 optional 項目移至 include。

### 規則與不同環境

`discover --rules /etc/dm-backup/rules.json` 可替換範例規則。另可用 `--defaults /etc/dm-backup/defaults.json` 替換初始目的地、工作目錄與保留政策。依序比對，第一條命中即寫入候選清單。執行時只讀審核後的 config。match 支援 project、service、image（去 registry 路徑與版本）、source、dest、kind、volume 的完整正規式比對，dest_env 比對指定環境變數值。可直接編輯單筆 method，無須改 Python。例子如下。

```json
[
  {"match":{"project":"team-.*","dest":"/storage"},"method":"files","sqlite":["state/app.db"]},
  {"match":{"dest":"/workspace"},"method":"subset","include":["documents","config.yaml"],"optional":["archive"]},
  {"match":{"dest":"/cache"},"method":"skip"},
  {"match":{},"method":"review"}
]
```

| method | 處理方式 |
|---|---|
| files | 備份整個目錄或檔案。可填相對路徑 sqlite、optional_sqlite 或 sqlite_env 指定容器內 SQLite 路徑的變數名 |
| subset | 只取 include、optional 與指定的 SQLite，optional 缺少會警告，必要資料請用 include |
| postgres | 在執行中的 DB 容器以 os_user 經 socket 執行 pg_dumpall，含角色。優先使用 user_env，未設定時用 default_user |
| mongo | 在 DB 容器執行 mongodump --archive，user_env、password_env、auth_db 可調。密碼透過 stdin 傳送，需支援 --config 的 Database Tools |
| skip | 明確略過，請逐項核對 |
| review | 擋下執行，須指定方法。未支援的引擎可先由獨立排程可靠匯出，再以 extra 納入並檢查新鮮度 |

頂層 `sqlite` 也可填主機絕對路徑。SQLite 使用 online backup + quick_check，原始 DB 及 WAL/SHM/journal 從檔案快照排除。DB 需可讀，PostgreSQL 需本機 socket 認證可用。run 和 scheduled 會透過 docker exec 執行唯讀邏輯匯出，產生讀取負載，不停止、重啟或改動容器設定。檔案和多個 DB 之間沒有單一交易時間點，MongoDB 單機在寫入期間亦無跨集合一致性保證。嚴格一致性需另外安排維護窗口或原生快照。

### 目前平台對照（僅為規則示例）

| 來源 | 審核重點 |
|---|---|
| FileBrowser | /persist 實際 bind 來源整包，含 files、trash、config。FILEBROWSER_DATABASE_PATH 指定 SQLite 另存，若未設定請改成相對 sqlite 清單 |
| Flow | /legacy 及初始化 SQL、pg_hba 設定納入，/var/lib/postgresql 用 postgres，/var/run/postgresql socket 略過 |
| Deploy Monitor | MongoDB、keys、syncs、assistant 資料及 SQLite。Periphery root 取 managed-storage.json、release-history、port-overrides、keys、stacks（存在時）。另存 /backups、Compose、環境檔、Dockerfile.gateway 和 gateway.conf.template。略過 /data 整體轉掛、docker.sock、proc |
| Service Hub | PostgreSQL 用 postgres。預設納入 Compose、環境檔、Dockerfile、deploy/gateway.py、hub/gateway_status.py。gateway_status 僅傳遞 socket，略過。復原後 Gateway 從 Hub /internal/routes 重建 Nginx 設定，確認路由同步與實際連線 |
| 平台之外 | Git revision、不可重建映像、Cloudflare 控制台設定、主機網路與 SSH 憑證等另行保管。manifest 記錄映像 ID、容器與掛載對照，不保存映像內容 |

## 3. 目的地與首次執行

先設定 config 的 repository、work、min_free_gib 和 name。work 是受保護的本機明文暫存，需容納完整 DB 匯出，建議放加密磁碟。預設門檻 10 GiB，與 CI/CD 共碟建議至少 50 GiB 另加預估增量。只在操作前檢查，非容量保證。程式用 work/lock 防止同工作目錄重疊，正常結束自動清理 current。強制斷電後若留下 current，確認無執行中工作後人工隔離再重試。

| 位置 | repository 範例 | 其他設定 |
|---|---|---|
| 單碟 | /backup/deploy-monitor | 先建立父目錄。同碟只防誤刪，無法防磁碟故障 |
| 第二顆硬碟 | /mnt/backup/platform | mount 設 /mnt/backup，uuid 填 findmnt -n -o UUID -T /mnt/backup 的結果，掛載或 UUID 不符會停止 |
| 另一台主機 | sftp:backup@vault:/srv/backups/platform | 設定執行帳號的 SSH key、核實 known_hosts、確認非互動 SFTP 可用。mount 和 uuid 留空字串 |
| 核准的物件儲存 | s3:https://ENDPOINT/BUCKET/platform | runner.env 加 AWS_ACCESS_KEY_ID、AWS_SECRET_ACCESS_KEY 等供應商要求的變數。mount 和 uuid 留空字串 |

首次建立獨立密碼，立即另存公司密碼庫。**遺失密碼無法復原**。下列指令不覆蓋既有檔案。

```bash
cd /opt/dm-backup
umask 077
test -e /etc/dm-backup/key || openssl rand -hex 32 > /etc/dm-backup/key
export RESTIC_PASSWORD_FILE=/etc/dm-backup/key
test -e /etc/dm-backup/runner.env || printf 'RESTIC_PASSWORD_FILE=%s\n' "$RESTIC_PASSWORD_FILE" > /etc/dm-backup/runner.env
# 若有遠端憑證，請在目前 shell 及受保護的 runner.env 分別設定
./backup.py plan
./backup.py init       # 新 repository 一次即可，已有備份時跳過
./backup.py run        # 單次，不刪歷史
./backup.py check
./backup.py preview    # 預覽保留結果，不刪除
```

`-c /path/policy.json` 可分開管理不同資料集，`-r /path/repo` 可覆寫目標，但仍檢查磁碟防護。遠端不檢查剩餘容量，請另設配額告警。每個策略使用獨立 name，建議獨立 repository，避免相同主機、標籤套用錯誤保留政策。

## 4. 定期執行與過期清理

先成功完成手動備份、preview 和還原演練，再安裝 timer。每天 02:15 加最多五分鐘隨機延遲，錯過會補跑。使用主機時區。

```bash
cd /opt/dm-backup
units=$(mktemp -d)
./render_timer.py --output "$units" --when '*-*-* 02:15:00'
systemd-analyze verify "$units"/*.service "$units"/*.timer
install -m 644 "$units"/*.service "$units"/*.timer /etc/systemd/system/
systemctl daemon-reload
systemctl enable --now dm-backup.timer
systemctl list-timers dm-backup.timer
journalctl -u dm-backup.service -n 100
```

用 `--directory`、`--config`、`--env`、`--unit` 更改腳本位置、策略檔、環境檔與單元名稱。例如核心 DB 使用第二份 config，每兩小時 `--when '*-*-* 00/2:00:00'`，大檔每天一次。錯開排程。停用用 `systemctl disable --now dm-backup.timer`。也可讓既有排程工具在**來源主機**以相同環境執行 `schedule.sh -c /path/config.json --prune`。

預設 retention 取聯集，至少保留最後 3 份、最近 7d 全部、14 個有備份的日、8 週、6 月。last 至少 2，daily/weekly/monthly 可設 0。只想保留近 30 天可設 within 為 30d 並關閉日週月，仍保留 last。時間相對於最新快照。scheduled 先成功備份、正式標記並 restic check，然後依 hostname 和 dm-策略名執行 forget，--prune 才會回收未引用區塊。timer 預設開啟 prune，成本較高，可移除該參數並另排低峰維護。prune 是全 repository 級操作。失敗以非零退出，請接既有告警。未完成的 -pending 快照不參與自動清理，須人工檢查。check 預設檢查結構，定期另跑 restic check --read-data 或抽查，注意雲端讀取費用。

## 5. 複製與驗證還原

Restic 已加密。不可只複製 snapshots 中的單檔，歷史版本共用資料塊。可用 restic copy 選取快照，目的地使用不同金鑰及獨立權限。以下假設來源為本機，已備妥另一把獨立密碼及 SSH 存取。

```bash
src=/backup/deploy-monitor
dst=sftp:backup@vault:/srv/backups/platform
export RESTIC_PASSWORD_FILE=/etc/dm-backup/key
restic -r "$src" snapshots --tag dm-platform
restic -r "$dst" --password-file /etc/dm-backup/vault.key init  # 新目的地才執行
restic -r "$dst" --password-file /etc/dm-backup/vault.key copy --from-repo "$src" --from-password-file "$RESTIC_PASSWORD_FILE" SNAPSHOT_ID
restic -r "$dst" --password-file /etc/dm-backup/vault.key check
```

將 SNAPSHOT_ID 替換為 snapshots 列出的成功版本。目的地有自己的 ID 與保留政策，建議由備份機另外管理，保留至少一份來源端無權刪除的副本。若要按資料敏感度選擇上雲，建立獨立策略，只納入核准路徑，避免整份快照含有密鑰或其他部門資料。

```bash
# 不需要 Docker 或 Deploy Monitor。使用該 repository 對應的密碼
restic -r "$src" snapshots --tag dm-platform
restic -r "$src" ls SNAPSHOT_ID
target=$(mktemp -d)
restic -r "$src" restore SNAPSHOT_ID --target "$target" --verify
find "$target" -name manifest.json
```

請選空白且有足夠容量的隔離磁碟。依還原目錄下原 work/current/manifest.json 的 exports 對照 SQLite 原路徑或容器 ID，再用 mounts 對照服務。SQLite 以副本還原，不沿用舊 WAL。PostgreSQL SQL 以相容版本的隔離叢集與不同 bootstrap 管理角色測試 psql 匯入，注意既有角色衝突。MongoDB 以隔離環境 mongorestore --archive 測試。核對資料筆數、帳號權限、檔案與應用讀取後才規劃正式切換。每月至少一次演練，記錄可還原時間點與耗時。切勿直接覆寫運行中的資料目錄。
