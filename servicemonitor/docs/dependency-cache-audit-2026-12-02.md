# Deploy Monitor 快取與套件體積評估

評估日期：2026-12-02（台灣）。範圍：目前 fork、Dockerfile、建置紀錄及本地前端產物。本文件保留評估基準。後續依使用者授權，已實作 AWS SDK 移除、有限容量快取與 Dockerfile 分層；主機建置／部署結果另記於 verification.md。Monaco 按需載入與乾淨 runtime base 仍是後續提案。

## 結論

可以降低空間使用並保留有效快取。目前最大的問題是多輪建置產物累積，以及原始碼變更讓昂貴的建置層失效。套件也有精簡空間，但不是每個大型套件都應移除。

評估時的版本不是嚴格的最小用途部署：Core 無條件編入 AWS EC2 雲端建置功能，前端在啟動時即開始載入 Monaco 編輯器，執行映像也沿用完整上游映像再覆蓋 fork 產物。這三點值得改善；保留的 Actions、Terminals、歷史圖表與資料庫則各有實際用途。

## 空間數字要分開看

| 項目 | 本次可取得的數字 | 如何解讀 |
|---|---:|---|
| 原主機 Build Cache | 73.57 GB，可回收 67.82 GB | 使用者提供的整個 Docker daemon 統計；可回收約 92%，不能把全部都歸因於本專案 |
| 原主機 Images | 6.685 GB，19 個、18 個 active | 所有專案的 image 合計，不是 Deploy Monitor 單一映像大小 |
| 原主機 Containers | 66.37 MB | 容器可寫層；不能代表全部服務占用 |
| 原主機 Volumes | 418.1 MB | 含應用資料，不應當作快取任意清除 |
| 本地 ui/node_modules | 約 425 MiB | 開發／建置時安裝的完整套件，不會全部送給瀏覽器 |
| 本地 ui/dist | 約 21 MiB | 前端打包後所有靜態檔合計，不等於首頁一次下載量 |
| 本地 client/core/ts/node_modules | 約 31 MiB | TypeScript client 建置依賴 |

GB 與 MiB 為原工具或實測使用的單位，未混作精確加總。成功 CI run 開始時 Build Cache 為 6.346 GB，清理後為 3.21 GB；這是該次建置前數值，不是建置完成後的最終占用。

後續 run `20261202T072754Z-c7ce8a25` 的建置前紀錄補足了前一輪建置後的觀察：總 Build Cache 10.62 GB、可回收 7.136 GB，包含才使用約 11 分鐘的 3.927 GB 與 1.651 GB 大項目。這支持先以 20 GB 作為保留目標試行，但尚未完成多輪長期量測。

**「可回收」不代表「下一次用不到」。** 當下沒有建置程序使用的快取，也可能正是下一輪能省下時間的內容。每輪全部刪除，就連剛建立的有效編譯快取也一起失去。

另外從正式服務的 Servers → Docker → Images 讀到：Core 約 1.2 GiB、Periphery 647.7 MiB、gateway 96.6 MiB、MongoDB 約 1.2 GiB。Core 的 Details 卻顯示 310.7 MiB，表示目前兩個畫面的統計口徑有差異，尚未核對 Docker 的壓縮內容、解開後快照及共享層各占多少；不能將這些數字相加當作本專案獨占磁碟量。

## 為何會長到幾十 GB

1. `servicemonitor/Dockerfile` 將 Rust 原始碼全部 COPY 後才跑測試與 release build。Cargo registry 與 `/builder/target` 存在一般建置層，沒有獨立 cache mount。每次來源變動可能留下另一組大型編譯產物。
2. Rust 測試與正式編譯的目標及功能組合不同，部分依賴需要不同產物。這不是最終執行檔有幾十 GB。
3. Node 階段先 COPY client 和整個 UI，再安裝 client、編譯、link、安裝 UI。只改 UI 也會讓後面的 client 安裝／建置層失效。
4. 原先持續累積；目前 CI 改為每次 `docker builder prune --all --force`，可以釋放未使用快取，但犧牲後續重建速度。這是磁碟滿時的止血策略，不適合作為長期平衡方案。
5. Build Cache、image 的共享層與檔案系統實際配置不可直接重複相加；要用同一時間點的 `docker system df -v`、builder 用量與主機 `df` 比較。

成功 run 的紀錄共有約 505 種不同名稱的 Rust crate、766 次 `Compiling` 訊息。這是測試加正式建置的紀錄，並不表示 766 個無用套件，也不直接代表最終 binary 大小。

## 套件是否「裝很大卻用很少」

| 組件 | 證據與實際用途 | 評估 |
|---|---|---|
| AWS EC2 SDK／aws-config | `bin/core/Cargo.toml` 無條件依賴；`bin/core/src/cloud/aws/ec2.rs` 用於啟動、查詢、終止 EC2 雲端 Builder | 內網 Docker 部署通常不需要。優先做可選編譯功能，LAN 版本預設不編入，保留原碼及舊資料；關閉時呼叫應清楚報錯 |
| AWS SSO／STS 依賴 | 本次 build log 包含相關 crates；現有 EC2 路徑使用設定中的 credentials | 可檢查 aws-config 預設功能是否過多，但須確認實際 credential 流程與功能旗標後再刪。`aws-lc-rs` 是 TLS 密碼學組件，不應誤當 EC2 SDK 一併移除 |
| Monaco Editor | 安裝約 100 MiB；Compose、Dockerfile、Actions 編輯器需要它 | 功能有價值；應改成真正進入編輯畫面才載入。`ui/src/main.tsx` 現在啟動時立即執行 dynamic import，分檔不等於延後到使用時 |
| Monaco 語言 workers | TS worker 約 6.59 MiB，gzip 約 1.41 MiB；另有 CSS、HTML、JSON、YAML workers | 可依產品需要裁剪語言，但 Actions 仍需要 TS，Compose 需要 YAML。worker 檔存在不等於首頁全部下載 |
| lucide-react | 安裝約 40 MiB，使用具名 icon imports | 安裝目錄大不代表整套圖示進入瀏覽器。應看正式 bundle，不建議僅憑 node_modules 大小替換圖示庫 |
| Mantine | 安裝約 28 MiB；正式獨立 chunk 約 411 KiB、gzip 約 123 KiB | 大量既有介面實際使用；移除會重做 UI，優先度低 |
| Rolldown、TypeScript、Sass | 大部分是建置工具、型別或平台執行檔 | 不應複製進最終服務映像；目前多階段建置只複製 dist，這方面合理 |
| Deno | `bin/core/src/api/execute/action.rs` 實際執行 Actions | 使用者保留 Actions，應保留。若未來拆成可選執行器再評估 |
| xterm、Recharts、MongoDB、Tokio／Axum | 分別提供終端機、歷史圖表、持久資料及後端服務 | 有直接產品用途，不是看到套件大就能刪 |

另外，`@mantine/form`、`@monaco-editor/react`、`mogh_auth_client` 即使沒有在專案直接 import，仍出現在 `mogh_ui` 的 peer dependencies，不能只靠文字搜尋判定無用。

本次主要前端產物（原始大小／gzip，KiB，約值）：`editor.api` 2592／658、`vs` 1237／306、`css.worker` 1050／238、`yaml.worker` 996／297、TypeScript parser 864／201、app index 784／237、`html.worker` 723／190、`json.worker` 420／124。這是個別檔案量測，不是頁面網路實測；載入時機、快取與伺服器壓縮會影響使用者實際下載量。

## 保留策略（已實作並通過主機驗證）

先以「建置快取目標約 20 GB、建置前主機至少 40 GiB 可用、執行中保留 5 GiB 保護線」試行，再以完整與小改版各兩次建置量測調整。清理最久沒用到的快取，而非每次清空。

CI 已改用相同參數，容量以 bytes 傳入，精確設定為 20 GiB 快取及 40 GiB 可用空間。以下為等價概念的 GB 範例：

```bash
docker buildx prune --builder default --force \
  --max-used-space 20gb --min-free-space 40gb
```

這些是清理目標，不是磁碟硬配額；正在使用或不可回收的項目可能無法刪除，建置途中仍可能增長。應保留 CI 磁碟檢查，並在建置前後檢查或配置 BuildKit GC。default builder 也可能承載其他專案，長期可隔離專用 builder，但需要配合 Compose 明確選用，不能只建立後放著。

主機 runner 已由使用者重新啟動，policy_version 為 2。新版會在閒置時重新載入 runner 程式；部署請求拒絕舊版 runner，避免仍執行全清策略。

## 改善順序與驗收

1. **先改快取管理和 Dockerfile。** Cargo registry／target 改共用 cache mount，並以 `sharing=locked` 避免並行寫入；最終 binary 複製到 `/out` 再交給 runtime stage，因為 mount 內容不會進入一般 image layer。Node 先複製套件清單與 lockfile、安裝，再複製程式碼；加 Yarn cache mount。cache mount 本身仍需要容量清理。
2. **AWS 依授權直接移除；Monaco 真正按需載入仍是後續項目。** 分開提交、分開量測，以免一口氣改太多不知道改善來源。保留 Actions、YAML 編輯、驗證與自動完成。
3. **精簡 runtime base。** 現在 FROM 完整上游 Core／Periphery 再覆蓋 binary／UI，底層舊檔案仍占 image layer 空間。可改乾淨 runtime base，只帶必要 binary、CA、Git、Docker CLI／Compose／Buildx 與 Actions 所需 Deno；須逐項驗證，不能直接改 scratch 導致功能缺失。
4. **用資料決定進一步裁剪。** 比較乾淨建置、小幅 UI 修改、Rust 修改三種情況的耗時、峰值磁碟、最終 cache、各映像大小；瀏覽器比較首頁與開啟編輯器時的傳輸量。尚未 A/B 測量前，不承諾能少幾 GB 或快幾倍。

Rust release 預設已不產生一般 debug info、也不開 incremental；不能把「關閉 debug」當作尚未實施的主要收益。先處理層重複與大型可選功能。

正式 Core 映像的 History 還顯示，上游分別 COPY 過 amd64／arm64 的 core、km，再以後續 RUN 選擇目前平台並移除原目錄。這進一步支持重做乾淨 runtime base 的方向：後續刪除或覆寫無法消除較早 layer 中的內容；尚未量出這部分的精確可節省大小。

## 本輪部署狀態

先前 build 失敗來自 `lib/git/src/commit.rs` 測試傳入 `&PathBuf` 的型別不符，已改為 `.as_path()`。CI run `20261202T070457Z-11195091` 完成，來源 `85169711e167a1ba964a60a72e0102ce950f461e-dirty`，網站/API、來源標籤、Webhook 封鎖、非允許來源及偽造 forwarding headers 檢查通過。這證明本輪部署完成，不代表上述精簡提案已套用。仍未 commit 本輪修改。

## 參考

- Docker 快取與建置層：https://docs.docker.com/build/cache/optimize/
- Buildx 容量清理參數：https://docs.docker.com/reference/cli/docker/buildx/prune/
- BuildKit GC：https://docs.docker.com/build/cache/garbage-collection/
- Cargo release 預設：https://doc.rust-lang.org/cargo/reference/profiles.html

## 使用者授權後的實作

- 移除 Core／workspace 的 aws-sdk-ec2、aws-config、aws-credential-types；Cargo.lock 移除 39 個無其他依賴路徑的套件，包含 SSO、SSOOIDC、STS、Smithy。保留 TLS 所需 aws-lc-rs／aws-lc-sys。
- 刪除 EC2 啟動／終止及專用連線程式。舊 AWS Builder 資料與警示仍可解析；建立／更新／執行 AWS Builder 明確拒絕，介面不再提供建立或編輯入口。一般 Server／URL 建置不受影響。Core 不再讀取 AWS 憑證檔案。
- Rust 共用 registry／git／target cache mounts，將最終 binaries 複製到 /out；Yarn 使用共用下載快取，安裝依賴前只 COPY package.json／yarn.lock，UI 原始碼最後 COPY。
- CI 改有限容量清理；建置中每 10 秒檢查來源，若來源變更則中止過期建置。保留原有空間、來源、權限及部署後驗證。
- 新 cache mount 第一次仍需建立；不能把首輪耗時當作快取已生效後的耗時。須再量一次相同來源 build，驗證命中率。

## 2026-12-02 最後實測與 CI 可移植性

| 情境 | 完整流程耗時 | 結果 |
| --- | --- | --- |
| 新 Cargo/Yarn mount 首次建置 | 667.46 秒（11 分 7 秒） | Rust 8 項、前端 4 項測試及建置、啟動驗證通過 |
| 相同應用程式，保留快取再次部署 | 9.58 秒 | Rust/UI 建置步驟 CACHED，無重新編譯，入口驗證通過 |

對應 run：`20261202T074622Z-3c56c04c`、`20261202T080142Z-c162e21a`。第一次增加了 Core 回歸測試且新快取為空，不能用這兩次數字宣稱 AWS 移除本身加速多少。UI-only 或 Rust 改動仍應另行量測。首次流程清理前有 10.59 GB Build Cache，實際清理 0 B，證實沒有每輪清空可重用項目。

優化直接位於 `servicemonitor/Dockerfile`、`compose.yaml`、Cargo manifests/lockfile；Compose 的 Core/Periphery 共用 context、Dockerfile、revision build args。`servicemonitor/BUILDING.md` 提供不依賴 runner 的一般 Docker 指令。AGENTS.md 已要求後續維持此分工。其他 CI 可直接沿用；磁碟保護、清理、單一部署作業與來源不變檢查須由新 CI 接手。一次性 worker 另需保存快取，不會因 Dockerfile 有 mount 就自動跨主機保留。

Runtime base 舊 layer 與 Monaco 首頁載入仍是後續精簡項目，本輪未宣稱已達最小映像或最小前端下載量。
