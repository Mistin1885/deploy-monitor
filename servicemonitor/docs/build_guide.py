#!/usr/bin/env python3
"""Build the offline Deploy Monitor guide. Screenshots are embedded when verified assets exist."""
from pathlib import Path
from html import escape
import base64
ROOT=Path(__file__).resolve().parent
chapters=[]
def add(key,title,intro,rows,steps=(),notes=''):
    chapters.append((key,title,intro,rows,steps,notes))
add('start','先讀這一頁','Deploy Monitor 是部門內的服務管理網站。把程式放到指定主機，查看是否正常，以及出問題時換回先前的程式版本，都可以從這裡操作。',[
('開啟網址','同一台主機可用 http://127.0.0.1:9120；其他電腦要改用「部署主機的 10.255.x.x:9120」。127.0.0.1 永遠代表你目前使用的那台電腦。'),
('允許來源','入口只接受 127.0.0.1、::1 與 10.255.0.0/16。這是連進來的電腦位址，不是只把網站放在內網就算完成。'),
('登入','沿用管理者給你的帳號。能看見什麼、能不能部署，由你的權限決定；內網限制不會取代登入。'),
('淺色／深色','右上角的顏色切換只改變畫面顏色，不影響服務。'),
('API','右上角 API 是這台服務自己的說明頁，不會跳到官方網站；供需要寫自動化程式的人查詢。'),
('原有名稱','使用者畫面稱為 Deployments；為了保留既有資料及工具相容性，程式介面中的 Stack、環境變數名稱及授權文字仍維持原識別名稱。'),
],notes='不要把這個入口再轉接到公開 Tunnel。透過本機代理轉進來的要求，會看起來像本機流量。內網白名單也不代表可以阻止已在內網的惡意使用者。')
add('dashboard','Dashboard：先看整體是否正常','開啟首頁後，先看 Status，再看 Historical，最後是原本的常用項目或資源表格。',[
('Status 卡片','快速查看可連線、停用及無法連線的主機，以及 CPU、記憶體、磁碟等使用狀態。沒有資料不等於使用量是零，請先確認主機已連線。'),
('主機篩選','只想比較某幾台主機時，在上方選取名稱；清空選取表示查看全部。'),
('Show／Hide Server Stats','顯示或隱藏上方 Status 與 Historical，也會同步控制主機列表中的使用量。想快速查看下方服務時可先隱藏。'),
('Historical','觀察最近一段時間的變化，例如服務變慢時，是否同時有記憶體或處理器用量上升。'),
('時間間隔','選擇每個資料點代表多長時間。短間隔用來看剛發生的問題，長間隔用來看整體趨勢。'),
('圖表下方滑桿','拖曳兩端縮小時間範圍；拖曳中間移動範圍。每張圖可以各自調整。'),
('Historical 標題／圖示','直接點 Historical 文字或左側圖示即可收起、展開圖表；鍵盤移到標題後按 Enter 或空白鍵也可以操作。沒有額外的上方控制列。'),
('最多八台比較','主機太多時線條會互相遮住，請篩選真正要比較的主機；畫面會提示只畫出前八台。'),
('Active','顯示正在執行的部署或工作，方便知道現在誰還在處理。'),
('最近使用／表格、Tag Filter、搜尋','常用項目適合快速進入；表格適合找服務。標籤可以把同一個專案或部門的項目放在一起篩選。'),
])
add('new','Deployments：建立一個服務','一個 Deployment 就是一套要一起管理的服務，例如網站加資料庫。來源、建置與版本歷史都放在同一個地方，不需要先建立獨立的 Repo 或 Build。',[
('列表展開／收合','每個部署名稱左邊有箭頭，按一下會列出這套部署內的 service，再按一次收起；名稱旁會顯示 service 數量。展開時每 10 秒更新狀態，收起後停止這一列的查詢。'),
('列表中的 service','直接查看每個 service 的狀態、image 與對外 port；點 service 名稱可進入詳細頁。沒有公開 port 時顯示 —；Unknown 表示目前無法確認狀態，不代表服務已停止。原有搜尋、排序、標籤與批次選取仍以整個部署為單位。'),
('Name','取容易辨認的名字，例如 rd2-test-website；避免使用個人密碼或機密資訊當名字。'),
('Deployment server','選擇實際執行這個服務的主機。只有一台時會先幫你選好。'),
('Git repository','適合程式放在 GitHub，且已經有 Compose 和需要的 Dockerfile。貼 owner/repository 或 GitHub 網址即可。'),
('GitHub account','公開專案可不選帳號。私有專案先到 Settings → Providers 新增可讀取該專案的帳號，再回來選取。'),
('Branch','選擇要使用哪一條開發分支，一般是 main。'),
('Compose path','填入 repo 裡的設定檔位置，例如 compose.yaml 或 deploy/compose.yaml。Dockerfile 的位置由 Compose 的 build 設定決定。'),
('Existing image','程式已經被打包好時，直接填 image 名稱與版本，例如 nginx:alpine。平台會產生一份基本 Compose。'),
('Published port','輸入「主機對外 port:程式內部 port」，例如 18080:80。瀏覽器使用部署主機 IP 加上左邊的 18080。不填代表不直接對外開放。'),
('Compose editor','適合有多個服務，或 repo 尚未準備部署檔案。直接貼入完整 Compose；相依的檔案仍需放在正確位置。'),
('Pre Build Images','預設開啟。部署前先建置，再保存完整 image 版本。只有現成 image 的服務會保存目前 image，不會憑空產生 Dockerfile。'),
('Review／Create Deployment','先檢查摘要再建立設定。建立設定不會自動啟動容器，仍需回到部署頁按 Deploy。'),
],['按 New Deployment，輸入名稱並選擇主機。','選擇來源，填入最少需要的資訊。','保留 Pre Build Images，按 Review 檢查。','按 Create Deployment，檢查 Config 後再按 Deploy。','在 Updates 查看結果，成功後回到 Services 或 History。'])
add('source','來源檔案與常見例子','平台會使用你指定的程式來源。沒有 Dockerfile 或 Compose 的 repo，不會自動變成可以部署的網站；要先補檔案，或選擇在畫面中提供 Compose。',[
('有部署檔的 repo','例如 stack-demo-ready：選 Git repository，填 repo、main 與 compose.yaml，確認它的 port 沒有人使用。'),
('沒有部署檔的 repo','例如 stack-demo-no-deploy：先在 repo 補上 Dockerfile 與 compose.yaml 再提交；若只是靜態頁面，也可自行寫 Compose 使用網站伺服器 image，但必須明確提供檔案來源。'),
('Dockerfile','說明如何把程式打包；例如安裝套件、複製網站檔案與啟動程式。'),
('Compose 的 build.context','決定建置時可以讀取哪個資料夾。Dockerfile 裡的 COPY 都是以這個範圍為準。'),
('Compose 的 ports','讓其他電腦找得到應用。網站管理平台的 9120 與你部署應用的 18080 是兩件不同的事，開放規則也要分別考慮。'),
('Info','檢查實際讀到的 repo 檔案與取得錯誤。若有寫入權限，可以依畫面功能修改檔案；對 Git 來源的寫入可能建立提交，操作前確認。'),
('Add file','Compose、Dockerfile 與其他檔案都從同一個入口新增。選 File type，再填 File path；Add draft 只建立這個瀏覽器的草稿，不會改 repo 或部署設定。已有同名檔案則顯示原卡片。'),
('Copy contents／Reset','每個檔案右上方的複製圖示會複製目前編輯的完整內容，不是路徑。Reset 放棄修改並恢復來源內容或範本。HTTP 內網也會嘗試相容的複製方式；瀏覽器不允許時提供可全選的文字框。'),
('Missing file','找不到檔案時，Compose 和 Dockerfile 都顯示範本編輯器，不再顯示紅色系統錯誤。範本是靜態網站示例，需自行準備 index.html，調整路徑與可用 port。使用現成 image 的 Compose 不一定需要 Dockerfile。'),
('Read-only Token','唯讀是正常設定。編輯草稿後複製內容，自己或請 repo 管理者補上檔案並提交，再按 Refresh files；不必提高部署服務的 Token 權限。'),
('Load from source','新增草稿後可載入來源檔案；這一步也會把路徑加入追蹤設定。被追蹤但缺少的檔案會阻止部署，請確認確實需要這個檔案。直接從平台儲存前，需先載入來源避免誤覆蓋。'),
('Save files from here','預設關閉，保留編輯與複製。需要從平台寫回 repo 才開啟；它不會修改或驗證 Token 權限，也不能繞過分支保護。開啟後每個檔案使用同一個 Review & Save 與 commit 確認流程。'),
('寫入位置','Info 顯示 Run Directory、repo、分支與實際相對位置。例如 Run Directory 為 deploy，檔名為 Dockerfile，就會寫入 repo 的 deploy/Dockerfile。'),
('Review & Save／Commit & push','先修改檔案，再按 Review & Save；確認視窗可修改內容與 commit 訊息，預設為 [Deploy Monitor] Update 加上檔案路徑。只有按 Commit & push，才會寫檔、建立提交並推送；Cancel 返回草稿，Reset 放棄草稿。'),
('Dockerfile 位置','Dockerfile 路徑必須符合 Compose 的 build.context 與 build.dockerfile。平台提供編輯入口，但不會替任意程式猜測建置方式。'),
('缺少檔案／路徑錯誤','檢查檔名大小寫、Compose path、Run Directory，以及 Dockerfile 裡 COPY 的位置。'),
],notes='此版會透過讀取設定與建置結果回報缺檔，不會代替你為任意程式猜測安全的部署設定。請勿把密碼直接寫進公開 repo。')
add('config','Config：常用設定與進階選項','大多數服務只需要設定來源、主機、環境變數與 port。其餘選項先保留預設，遇到具體需求再調整。',[
('Save／Reset','先按 Save 查看差異，再按確認視窗的 Save 才會真正儲存；Reset 用來放棄尚未儲存的修改。變更設定不等於已重新部署。'),
('Choose Mode','Git Repo 從版本庫讀取；UI Defined 把設定保存在平台；Files On Server 使用主機已經存在的檔案。'),
('Server','決定在哪台主機啟動。歷史 image 只保存在原主機，改主機後不能直接拿另一台的歷史版本來部署。'),
('Run Directory','在 repo 或設定所在位置下，先進到哪個子資料夾再執行。一般留空。'),
('File Paths','可以指定一個以上 Compose 檔，例如基礎設定加上正式環境覆蓋檔，順序會影響最後結果。'),
('Environment／Env File Path','程式需要的設定值，例如時區、資料庫位址。密碼盡量使用集中管理的機密值，不要放在畫面截圖或公開 repo。'),
('Additional Env Files','還要讀取其他環境設定檔時使用；路徑以工作目錄為準。'),
('Config Files','讓平台一起追蹤或編輯其他檔案，例如網站伺服器設定。'),
('Registry Provider／Account','image 放在需要登入的倉庫時，選擇倉庫與帳號。公開 image 通常不需要。'),
('Pre Pull Images','先取得倉庫裡的 image；已從程式建置的服務會跳過拉取，避免剛建好的結果被別的版本蓋掉。'),
('Pre Build Images','整套服務的 image 成功建置並保存後建立 History 版本，即使後續啟動容器失敗仍會保留。若關閉，仍可部署，但不會建立新的保存版本。原有服務不會強制改掉你以前選擇的值。'),
('Build Extra Args','需要不用快取等特殊建置方式時才用。這是進階選項，參數不適合時建置會失敗。'),
('Project Name','指定同一組容器使用的識別名稱。一般留空讓系統使用部署名稱；改名可能影響既有容器與歷史還原。'),
('Commit Hash','固定使用某一次程式提交，適合重現問題。留空表示使用指定分支的目前版本。'),
('Clone Path／Reclone','指定主機存放程式碼的位置；Reclone 會重新抓取程式碼，可能清除該工作目錄中的本地變更。'),
('Poll for Updates／Auto Update','前者定期檢查有沒有新版，後者允許自動重新部署。正式服務建議先確認維護時間，再決定是否開啟自動更新。'),
('Auto update services','決定有新版時只更新改變的服務，或更新整組；部分服務更新不會產生完整的 History 版本。'),
('Destroy Before Deploy','先移除舊容器再啟動新的，停機時間較長；一般不必開。持久資料應放在 volume，不能只留在容器內。'),
('Pre Deploy／Post Deploy','部署前後要額外執行的命令，例如檢查或通知。歷史版本重部署不會重跑這些自訂命令。'),
('Extra Args／Command Wrapper','自行影響底層部署命令，通常只適合維護平台的人。錯誤參數可能造成無法部署或額外停機。'),
('Send Alerts','狀態改變時是否發出通知。通知去向由 Settings 裡的 Alerters 設定。'),
('Ports & Links／主機 port','自動讀取 Compose 的 ports，列出容器 port 與使用到的環境變數。輸入主機要開放的數字，例如原本 18080:80 改成主機 18083；先儲存設定，再 Deploy 才會套用，原 Compose 不會被修改。'),
('Host port 留空','沿用 Compose 原本設定；若原本沒有固定主機 port，Docker 可能自動分配，平台不會猜連結。'),
('Link host','填可連線的 IP 或 hostname，例如 10.255.1.20；不加 http:// 或 port。預設使用開啟平台的主機。部署在其他 Server 時請自行改成那台主機。'),
('連線預覽／實際連結','Config 顯示設定預覽；標題旁連結依上次部署設定產生。TCP 預設 HTTP，容器 443 使用 HTTPS；UDP 或非網頁服務應使用對應程式連線。連結不保證程式健康。'),
('醒目的 Compose 提醒','未解析變數、多份 Compose、include、extends、network_mode、範圍或重複容器 port 等無法安全判讀時，請依提示補 Environment 或修改來源檔案。舊對應不再吻合時請移除後重設。'),
('綁定 IP 與版本還原','Port 對應不改動原 host_ip；原本綁 127.0.0.1 仍只有部署主機可連線。History 保存並還原當時的 port，不會自動改用目前草稿的 port。'),
('Links','在服務標題附近放常用網址，例如真正的網站入口或團隊文件。'),
('Skip Secret Interpolation','不要把平台機密值代入設定，只有你確定要交給程式自己處理時才啟用。'),
('Use integrated source settings','舊服務若仍連到獨立 Repo，可把來源設定帶回 Deployment，儲存後就在同一頁編輯。原 Repo 記錄不會被刪除。'),
])
add('operations','操作服務：Services、Log 與 Terminals','先確認目前操作的是哪台主機、哪個 Deployment，再進行停止、重啟或部署。',[
('Deploy','以目前已儲存的設定部署。Pre Build Images 開啟時，完整部署會先建置並保存版本。'),
('Start／Stop','啟動或停止現有容器。停止不等於刪除資料。'),
('Restart','讓現有容器重新啟動，適合需要重新啟動程式的情況，不會自動取回新程式碼。'),
('Pause／Unpause','暫停或恢復程式運作，通常只在排查時使用。暫停的程式不能正常回應使用者。'),
('Pull','取得已發布的 image，但不代表已換掉正在執行的版本。'),
('Destroy','移除這套服務的容器與相關網路。操作前先確認重要資料已放在可保存的位置。'),
('Services','查看這套部署中的每個服務、容器與狀態，可以進入個別服務的細節。'),
('Log','查看程式輸出的訊息。可以選擇服務、調整筆數、搜尋內容與時間顯示，用來找出錯誤發生的原因。'),
('Terminals','直接在容器中輸入指令；需要對應權限。只想看錯誤時先用 Log，避免不小心改到容器內容。'),
('單一服務操作','只重啟其中一個服務可以減少影響；但部分服務部署無法代表整套應用的完整版本，因此不新增 History。'),
])
add('history','History：保存五個版本與換回舊版','History 接在 Log、Terminals 後面。保存的是實際 image 與當時的設定，不只是列出五次操作紀錄。',[
('Version','第一次自動版本為 1.0.0，之後最後一位加一。可自訂例如 2.1.0，之後自動接成 2.1.1。'),
('Next build version','只對這一次 Build & Deploy 生效。格式是三段整數，不能重複使用以前已成功保存過的版本。'),
('Built','這組 image 保存完成的時間。建置失敗不會占用新的版本號。'),
('Commit','這次程式碼的提交識別碼；畫面顯示短碼，可查看完整值。直接使用 image 或 UI 設定時會顯示 No Git source。'),
('Images','顯示這組版本包含哪些服務。每個服務都對應到保存的 image，避免混到其他時間的版本。'),
('Current','最近一次成功完整部署所選的版本。這不保證程式健康，也不代表沒有人在平台外手動改過容器。'),
('Deploy version','先確認版本，再用原主機保存的 image 重部署。不會重新下載 Git、重新 build 或拉取最新 image。'),
('只保留五組','第六組成功保存後，最舊記錄與專用 image 標籤會移除；正在使用的 image 不會被強制刪除。'),
('部署失敗但版本存在','image 已成功保存、後續啟動容器卻失敗時，版本仍可保留。先看 Updates 找出啟動失敗原因。'),
('主機或名稱改變','歷史版本屬於原主機與原 Project Name。換主機後要重新建置；改 Project Name 要先恢復原名才能部署舊版。'),
('image 不見或被改動','如果有人在主機上手動清理或覆蓋保存的 image，平台會拒絕使用該版本，不會默默換成其他 image。'),
('本次實測範例','bu18-history-check 使用 stack-demo-ready 的 main，設定 DEMO_PORT=127.0.0.1:18082。實測自動 1.0.0 → 1.0.1、自訂 2.0.0，再自動增加至 2.0.3。第六版完成後只剩最近五版，並從 History 成功換回 1.0.1。後續 Port 對應實測另建立 2.0.4（18083），再還原 2.0.3（18082）；最後保留 2.0.4 至 2.0.0 五版，Current 為 2.0.3。'),
],['打開 Deployment → History。','確認版本、時間和 commit 是你要的那一組。','按 Deploy version 並確認。','等 Updates 結束後，查看 Services 與真正的網站功能。'],notes='換回舊 image 不會還原資料庫內容、使用者上傳檔案或主機掛入的檔案。若新版已改變資料格式，先確認舊版是否還能讀取。History 也不會執行現在設定的部署前後命令。')
add('legacy','既有服務如何搬進新流程','原本的 Stacks 直接出現在 Deployments。原本的單容器 Deployment 會提供一次性的轉換入口，不會直接刪掉或停止舊容器。',[
('Import existing service','在 Deployments 的提示中選擇舊服務，產生 Compose 草稿。'),
('Prepare Compose draft','帶入目前 image、常見環境值、port、volume 與重啟設定。自訂網路、標籤與特殊命令參數必須另外核對。'),
('Create reviewed deployment','確認草稿後建立新設定；不會自動啟動，不會停掉舊服務。'),
('Manage existing container','轉換期間仍可回到原容器管理頁。正式切換前先停止佔用同一個 port 的舊服務。'),
('舊 Build 設定','轉換草稿先使用目前已建好的 image。若要持續從程式碼建置，請在 repo 準備 Compose，再把新 Deployment 改用 Git 來源。'),
],notes='請先確認 volume 指向原本的資料位置。平台不會自動猜測所有 docker run 參數與 Compose 的對應，以免搬移後掛錯資料。')
add('servers','Servers：管理執行服務的主機','Server 是真正執行容器的機器；平台本身與服務主機可以是同一台，也可以分開。',[
('Name／Description／Tags','替主機命名、補充用途與分類，方便團隊辨認。'),
('Address／連線方式','設定平台如何找到主機上的管理程式。位址錯誤會顯示無法連線；主機可用不代表應用已啟動。'),
('Public key／確認連線','確認連線的主機身分，避免把陌生主機當成自己的機器。'),
('Enabled／Monitoring','是否啟用與監測這台主機；停用監測不一定會停止正在執行的應用。'),
('Stats','查看主機處理器、記憶體、磁碟與網路狀態。'),
('Resources','查看部署在這台主機上的 Deployments。'),
('Disk Usage／Images／Volumes／Networks','查看空間使用、image、資料保存區與容器網路；清理前確認是否仍被服務或 History 使用。'),
('Terminals','在主機管理環境中執行指令，實際範圍依管理程式部署方式而定，不一定等同完整主機登入。'),
('警示門檻','設定 CPU、記憶體、磁碟等使用量到什麼程度需要通知，適合避免磁碟滿了才發現。'),
('Onboarding','新增主機時使用的連線設定與驗證入口；不要把連線憑證放到公開文件。'),
])
add('containers','Containers 與 Terminals：查看執行中的程式','Containers 提供跨服務查看容器的入口；Terminals 集中列出可使用的指令視窗。',[
('主機／狀態／標籤篩選','縮小範圍，避免在相似名字中操作錯誤服務。'),
('Container details','查看實際 image、port、掛入的資料與目前狀態。'),
('Logs／搜尋','只讀程式訊息，適合先排查再決定是否需要重啟。'),
('Start／Stop／Restart／Remove','對選定容器操作；整套服務通常優先從 Deployments 管理，以維持設定一致。'),
('Terminal target','選擇要操作的主機或容器。權限不足或主機停用 terminal 時，不會開放操作。'),
('Session／重新連線／關閉','方便回到既有指令視窗；關閉頁面不應被當成停止背景工作的方法。'),
],notes='請勿把密碼或機密內容貼進聊天截圖。手動修改容器裡的檔案，在下次重新部署後可能消失。')
add('automation','Procedures、Actions 與 Schedules','要把重複工作自動化時，先用 Procedures 排列既有操作；真的需要寫程式邏輯時再用 Actions。',[
('Procedure／Stages','把工作分成幾個階段，上一階段結束才往下。適合「先部署測試版，再做檢查」。'),
('同階段的多個操作','同階段內的工作可以一起執行，適合互不依賴的服務；有先後順序就分成不同階段。'),
('Enabled／停用某個步驟','暫時跳過工作而不刪設定，方便測試。'),
('Execution／Target','選擇要做的動作與目標，例如部署某個 Deployment、重啟服務或執行 Action。已移除的獨立資源不再出現在新增選單。'),
('失敗時的處理','依畫面選項決定是否繼續後續工作。涉及相依服務時，通常應在失敗後停下來檢查。'),
('Action／Script','自行編寫工作內容；適合原本按鈕無法處理的事情。程式可能影響多個服務，先在測試環境驗證。'),
('Arguments','每次執行時提供不同輸入，例如目標名稱；避免為每一種輸入複製一份 Action。'),
('Schedule／Timezone','設定什麼時間自動執行，並核對時區；台灣使用 Asia/Taipei。'),
('Schedules 頁面','集中查看哪些 Action 或 Procedure 已排程、下一次何時執行，並進入原項目修改。'),
('Webhooks','本平台不開放外部通知來觸發執行。若需要定時工作，使用排程；若需要手動工作，使用平台按鈕。'),
])
add('alerts','Alerts 與 Updates：區分異常和操作結果','Alerts 告訴你系統出了什麼狀況；Updates 告訴你剛才執行的工作發生了什麼。',[
('Alerts','例如主機無法連線或容器不健康，適合每天巡檢。'),
('Severity／狀態','依嚴重程度先處理重要問題；解除警示不等於問題一定被修好，要回到實際服務確認。'),
('Updates','每次建置、部署、停止或修改的紀錄。建置失敗時先看這裡，不要只看容器 log。'),
('Resource／Operation／搜尋／分頁','按目標與動作找出相關紀錄，例如某個 Deployment 的最新部署。'),
('操作詳細內容','查看是哪個步驟失敗、誰執行，以及訊息。保留必要資訊排查，避免公開分享完整機密設定。'),
('Archived 舊資源','以前的 Build、Repo、Sync 等操作紀錄仍保留供查閱，但資源名稱不再連到已移除的頁面。它不代表這些功能重新開放。'),
('Alerters','到 Settings 設定通知去向；與右上角的站內 Alerts 不同。設定外部通知會主動送出訊息，請依部門規範使用。'),
])
add('settings','Settings：共用設定與使用者管理','這裡放團隊共用資訊，部分項目只有管理者可以修改。',[
('Variables','多個服務共用的值，例如環境名稱或主機位址；改動前確認有哪些服務會使用。'),
('Secrets','保護需要代入服務的機密內容；不要把一般變數當成一定會隱藏的密碼欄位。'),
('Tags','建立容易辨認的分類，例如 team-rd2、test、production，用於清單篩選。'),
('Providers／Git','新增 Git 服務與帳號，供私有 repo 讀取；使用只需要的權限。'),
('Token 旁的問號','在 Create Git Account 點 Token 旁的問號，查看英文 GitHub Fine-grained token 建立步驟、權限對照表與官方完整清單連結。'),
('GitHub Token 權限','只讀程式與部署：Contents 選 Read-only；要從 Info 寫回檔案：Contents 選 Read and write。Metadata (Required) 是必帶的 Read-only，總共兩個 repository permission 項目。Codespaces、Codespaces metadata、Commit statuses、Actions、Deployments、Webhooks 都不需要，Account／Organization 權限也不必另開；只勾選需要的 repo。組織可能需要核准，受保護分支仍可能禁止直接推送。'),
('Providers／Docker registry','設定 image 倉庫與登入帳號，供下載或建置流程使用。'),
('Users／User groups','管理誰能登入，以及把相同職責的人放入同一組。'),
('Read／Execute／Write','Read 看資料；Execute 執行部署、停止等工作；Write 修改設定。仍需搭配個別 terminal、log 等權限。'),
('Admin','可以修改全域設定與其他人的權限，僅交給需要維護平台的人。'),
('Alerters','設定通知方式、要關注的服務，以及排除哪些通知。'),
('Onboarding','管理新主機加入平台需要的設定。'),
('Profile','右上角個人選單可調整個人帳號相關設定，與團隊共用設定分開。'),
])
add('maintenance','平台管理指令與故障排查','所有管理指令都從 ServiceMonitor 目錄執行；真正的程式與部署設定在 deploy-monitor。',[
('cicd.local.sh deploy','統一部署入口：先將 Docker 建置快取控制在約 20 GiB 並保留常用項目，清除懸空映像，確認至少 40 GiB 空間，再檢查、建置、啟動與驗證。保留 volumes、應用資料及有標籤的 History image。'),
('cicd.local.sh restart-runner','更新背景接收程式。會拒絕在已有部署工作時重啟，也不會停止網站。只有從舊版 runner 升級時需要執行一次。'),
('cicd.local.sh runner','在主機開啟一次接收程式後，agent 可以提交固定的部署請求。它只在程式執行期間接收，不會開啟網路 port，也不會自動在重開機後啟動。'),
('cicd.sh request／status','request 只排入請求，不等於部署成功；status 顯示執行階段及結果，詳細紀錄在 servicemonitor/.cicd/runs。'),
('空間保護','建置時若剩不到 5 GiB，流程會嘗試中止，避免再次塞滿。首次建立新快取仍需完整編譯；後續保留常用快取加速。建置失敗不會進入服務更新步驟。'),
('manage.sh verify','檢查網站、API、Webhook 封鎖、映像來源，以及不在允許範圍的來源是否遭拒絕；不修改服務。'),
('內部連接埠衝突','啟動腳本會先檢查 Core 的本機 port；若被別的服務占用，從 19121–19220 選一個可用值並記入 .env。對外的 9120 不會跟著改。'),
('改用其他 CI','建置優化在 Dockerfile 與 Compose，無須使用本機 runner。依 servicemonitor/BUILDING.md 使用一般 Docker 指令；新 CI 仍需保留快取容量、磁碟空間及避免同時部署的檢查。'),
('manage.sh source','顯示設定中的 repo、commit 與 Compose 路徑。它不能單獨證明目前容器已更新。'),
('bootstrap.sh --source','從 fork 建置後啟動。會更新容器，但保留既有資料 volumes 與憑證。'),
('manage.sh status／logs','查看容器是否啟動，以及平台本身的錯誤訊息。'),
('manage.sh stop','只停止，保留容器與資料。'),
('manage.sh down','停止並移除容器與網路，保留 volumes、image 及憑證；不要另外加 -v。'),
('manage.sh config','檢查 Compose 格式，不會顯示密碼或啟動服務。'),
('其他電腦打不開','確認用的是主機 10.255.x.x 位址、來源也在允許網段、主機防火牆允許 port，以及 gateway 已啟動。'),
('顯示 403','入口拒絕來源 IP。不要用改寫 X-Forwarded-For 的方式繞過；請核對實際網路連線。'),
('顯示 502','入口存在，但後端還沒準備好；查看 core 與資料庫狀態。'),
('Build 失敗','查看 Updates；若是平台本身編譯失敗，查看主機終端建置輸出。失敗不代表新版已部署。'),
('History 不出現','確認執行的是整套 Deploy、Pre Build Images 開啟，而且建置與 image 保存成功。'),
('資料備份','平台資料庫、應用資料 volumes 與主機上的 release-history 都各有用途；只備份 image 不等於完整備份。'),
],notes='Linux 部署使用 host network 的 gateway 保留真實來源 IP。對外入口預設 9120；Core 的內部連接埠預設只綁 127.0.0.1:19120。若同機已有別的程式使用這些 port，先調整 .env 後再部署。')

style='''*{box-sizing:border-box}html{scroll-behavior:smooth}body{--bg:#f8f9fa;--card:#fff;--fg:#212529;--muted:#626b73;--line:#dee2e6;--accent:#1971c2;margin:0;background:var(--bg);color:var(--fg);font:16px/1.8 system-ui,"Noto Sans TC",sans-serif}body.dark{--bg:#1a1b1e;--card:#25262b;--fg:#e9ecef;--muted:#adb5bd;--line:#373a40;--accent:#74c0fc}header{position:sticky;top:0;z-index:3;background:var(--card);border-bottom:1px solid var(--line);display:flex;align-items:center;justify-content:space-between;padding:12px 28px;gap:18px}header strong{font-size:22px}button,input{font:inherit;border:1px solid var(--line);border-radius:6px;background:var(--card);color:var(--fg);padding:7px 12px}button{cursor:pointer}nav{position:fixed;left:0;top:82px;bottom:0;width:260px;overflow:auto;padding:20px;border-right:1px solid var(--line)}nav a{display:block;text-decoration:none;color:var(--muted);padding:7px 8px;border-radius:6px;font-size:14px}nav a:hover{background:var(--card);color:var(--accent)}main{max-width:1160px;margin-left:260px;padding:30px 44px 100px}section{scroll-margin-top:100px;background:var(--card);border:1px solid var(--line);border-radius:10px;padding:28px;margin-bottom:28px}h1{font-size:32px;line-height:1.4}h2{font-size:24px;margin:0 0 14px}p{margin:12px 0}.lead{color:var(--muted)}table{border-collapse:collapse;width:100%;margin-top:20px}th,td{border-bottom:1px solid var(--line);padding:13px 12px;vertical-align:top;text-align:left}th{width:25%;font-weight:600}thead th{color:var(--muted);font-size:14px}.note{border-left:4px solid #fab005;padding:10px 16px;background:var(--bg);margin-top:20px}figure{margin:22px 0}img{width:100%;border:1px solid var(--line);border-radius:8px}figcaption{color:var(--muted);font-size:13px}pre{white-space:pre-wrap;overflow-wrap:anywhere;background:var(--bg);border:1px solid var(--line);padding:18px;border-radius:8px}.status{color:var(--muted);font-size:14px}.tablewrap{overflow:auto}@media(max-width:850px){nav{display:none}main{margin:0;padding:20px}header{padding:12px}header input{width:130px}section{padding:20px}th{width:30%}}@media print{nav,header button,header input{display:none}header{position:static}main{margin:0;padding:0}section{break-inside:avoid}body{background:white;color:black}h2{break-after:avoid}}'''
parts=['<!doctype html><html lang="zh-Hant"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Deploy Monitor 使用手冊</title><style>'+style+'</style></head><body><header><strong>▤ Deploy Monitor <small>使用手冊</small></strong><div><input id="search" aria-label="搜尋手冊" placeholder="搜尋功能或選項"><button id="theme">深淺色</button><button onclick="print()">列印／PDF</button></div></header><nav>']
for k,t,*_ in chapters: parts.append(f'<a href="#{k}">{escape(t)}</a>')
parts.append('</nav><main><h1>讓服務從程式碼到上線，<br>也能清楚知道如何退回。</h1><p class="lead">繁體中文操作手冊 · Deploy Monitor · Docker／Compose 部門服務平台</p>')
status=(ROOT/'verification-status.txt').read_text() if (ROOT/'verification-status.txt').exists() else '驗證進行中：尚未完成新版部署與瀏覽器驗收。此手冊先依目前程式撰寫，畫面截圖會在實際驗證後補入。'
parts.append('<p class="status">'+escape(status)+'</p>')
for k,t,intro,rows,steps,notes in chapters:
 parts.append(f'<section id="{k}"><h2>{escape(t)}</h2><p>{escape(intro)}</p>')
 image=ROOT/'screenshots'/f'{k}.jpg'
 if not image.exists(): image=ROOT/'screenshots'/f'{k}.png'
 mime='image/jpeg' if image.suffix=='.jpg' else 'image/png'
 if image.exists(): parts.append('<figure><img alt="'+escape(t)+' 實際操作畫面" src="data:'+mime+';base64,'+base64.b64encode(image.read_bytes()).decode()+'"><figcaption>實際服務操作截圖；截圖版本請參考頁首驗證狀態，範例名稱僅供說明。</figcaption></figure>')
 for extra,caption in ({'new':[('deployments-expanded','列表直接展開 web 與 worker，查看狀態、image 與 port；文字維持正常對比'),('deployments-expanded-light','同一個服務列表的淺色模式'),('deployments-expanded-mobile','窄視窗保持表格可水平捲動，不撐開整個頁面')], 'start':[('api','本機 API 說明與版本部署參數')], 'dashboard':[('dashboard-collapsed','2026-12-02 新版：收起 Historical 後保留下方內容'),('dashboard-hidden','2026-12-02 新版：Hide Server Stats 隱藏 Status 與 Historical'),('dashboard-light','2026-12-02 新版：同一個 Dashboard 的淺色模式')], 'config':[('ports-mobile','2026-12-02 新版：窄視窗自動改成單欄，主機 port 與連結各自完整顯示'),('ports-light','2026-12-02 新版：Ports 淺色模式'),('ports','2026-12-02 新版：辨識 Compose、環境變數與主機 port 草稿'),('port-live','2026-12-02 實測：覆蓋 port 後，範例網站可從 18083 開啟')], 'source':[('source-missing','新版：缺少 Dockerfile 時使用與 Compose 相同的編輯器、範本及複製按鈕'),('source-add','新版：Compose、Dockerfile、自訂檔案共用 Add file 入口'),('source-mobile','2026-12-02 新版：Source files 在窄視窗中直向排列'),('editor-reset','2026-12-02 實測：取消提交後 Reset 還原草稿，頁面正常且未推送遠端'),('commit-confirm','2026-12-02 新版：確認檔案位置及可修改的 Commit 訊息；此範例已取消，未推送')], 'settings':[('token-alignment','2026-12-02 新版：Token 標籤、問號及輸入欄位對齊'),('token-help','2026-12-02 新版：Fine-grained token 建立與權限說明')], 'history':[('history-restore','舊版部署完成：只使用已保留的 image，不重新 build 或 pull')], 'automation':[('schedules','集中查看排程、時區換算後的下次執行時間與啟用狀態')], 'alerts':[('updates','部署成功與失敗均保留在 Updates，方便追查')]}.get(k, [])):
  extra_image=ROOT/'screenshots'/f'{extra}.jpg'
  if extra_image.exists(): parts.append('<figure><img alt="'+escape(caption)+'" src="data:image/jpeg;base64,'+base64.b64encode(extra_image.read_bytes()).decode()+'"><figcaption>'+escape(caption)+'</figcaption></figure>')
 if steps: parts.append('<ol>'+''.join('<li>'+escape(s)+'</li>' for s in steps)+'</ol>')
 parts.append('<div class="tablewrap"><table><thead><tr><th>功能／選項</th><th>什麼時候用、會發生什麼事</th></tr></thead><tbody>'+''.join('<tr><th>'+escape(a)+'</th><td>'+escape(b)+'</td></tr>' for a,b in rows)+'</tbody></table></div>')
 if notes: parts.append('<aside class="note">'+escape(notes)+'</aside>')
 if k=='maintenance': parts.append('<pre>cd /home/pega-user/Documents/ChatGPT/ServiceMonitor\nbash komodo-bootstrap/manage.sh source\nbash komodo-bootstrap/bootstrap.sh --source\nbash komodo-bootstrap/manage.sh status\nbash komodo-bootstrap/manage.sh verify\nbash komodo-bootstrap/manage.sh stop\nbash komodo-bootstrap/manage.sh down</pre>')
 parts.append('</section>')
parts.append('''</main><script>document.getElementById('theme').onclick=()=>document.body.classList.toggle('dark');document.getElementById('search').oninput=e=>{const q=e.target.value.trim().toLowerCase();document.querySelectorAll('main section').forEach(s=>s.hidden=!!q&&!s.textContent.toLowerCase().includes(q));};document.querySelectorAll('nav a').forEach(a=>a.onclick=()=>{document.getElementById('search').value='';document.querySelectorAll('section').forEach(s=>s.hidden=false);});</script></body></html>''')
(ROOT/'user-guide-zh-TW.html').write_text(''.join(parts))
print(f'Guide generated: {len(chapters)} chapters, {sum(len(c[3]) for c in chapters)} option explanations.')
