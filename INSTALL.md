# 在自己的 Google 帳號安裝成長帳本

準備一台有終端機的電腦、Node.js 22 以上和 Google 帳號。機構應使用由單位管理的帳號。整個部署建立在該 Google 帳號下。

## 1. 建立新專案

1. 到 Google Apps Script 新建「獨立」專案，命名為「Growth Ledger 成長帳本」。若要先測試，可在專案名稱加上「演練」。
2. 到 Apps Script 帳號設定啟用 Google Apps Script API。回到新專案的「專案設定」，複製指令碼 ID。 [Apps Script 帳號設定](https://script.google.com/home/usersettings)
3. 將公開版下載並解壓縮，在含有 `package.json` 的資料夾開啟終端機。

## 2. 一次同步所有檔案

1. 在該資料夾複製 `.clasp.json.example`，將副本命名為 `.clasp.json`。把其中的 `<YOUR_OWN_SCRIPT_ID>` 換成剛建立的指令碼 ID，保留 `"rootDir": "apps-script"`。
2. 執行下列指令，登入剛才建立專案的同一個帳號。登入資料由 clasp 保存在本機。專案 ID、憑證及 `.clasp.json` 請留在自己的安裝環境。

   ```sh
   npm run clasp:login
   npm run clasp -- show-authorized-user
   npm run clasp:status
   npm run clasp:push
   ```

   推送前核對目前登入帳號及新專案 ID。檔案清單應包含 `appsscript.json`、`Index.html` 及各個 `.gs` 檔。推送後回到新專案並重新整理編輯器。

## 3. 設定並部署

1. 在新專案的「專案設定 → 指令碼屬性」新增兩項。

   | 屬性 | 值 |
   | --- | --- |
   | `M0_OWNER_EMAIL` | 建立並部署新專案的 Google 帳號 email |
   | `PRODUCTION_MODE` | `true` |

   在第一次開頁前完成設定。新安裝由程式建立專用工作簿，`M4_SPREADSHEET_ID` 先留空。演練也使用這個空白帳本流程，再由成人建立虛構孩子。

2. 選「部署 → 新增部署作業」，類型選「網頁應用程式」。執行身分選「我」，存取權選「僅自己」。
3. 用同一個帳號開啟部署網址，完成 Google 授權。Web App 的 manifest 使用 email 與 Google 試算表兩項權限。首次開啟會建立一份空白「Growth Ledger 家庭正式」工作簿，成人總覽應能載入並顯示「建立孩子」。

## 4. 用虛構資料驗收

1. 在演練專案新增一位虛構孩子，核對三錢包與點數從零開始。
2. 開啟孩子模式提出一筆申請，結束模式後從成人總覽核准，再核對金額。
3. 用另一個 Google 帳號開啟同一部署網址，應被拒絕。驗證孩子模式結束時會清除畫面與未送出的欄位。
4. 用 Google Drive 為演練試算表建立副本，確認能由擁有者開啟並比對紀錄。日後如需使用正式資料，請另建乾淨的專案與工作簿。
5. 若開頁顯示 `DENIED`，請核對網址、目前登入帳號與 `M0_OWNER_EMAIL`。若顯示 `CONFIGURATION`，請確認是新建專案、兩項指令碼屬性正確，並檢查擁有者已同意試算表權限。

## 更新、回復與退出

- 更新前用 Google Drive 為工作簿建立副本，確認內容與原簿一致，維持原有共用限制。
- 更新本機公開版後，核對原專案 ID，再推送。在 Apps Script 選「部署 → 管理部署作業 → 編輯現有部署 → 新版本 → 部署」。原網址可繼續使用。
- 需要回復程式版本時，可在同一部署選回先前版本。若要回復資料，保留現有工作簿和備份，先在獨立環境比對資料與相容性。
- 停止使用時可先封存部署。工作簿及備份依使用單位的資料保存流程處理。問題回報請使用虛構資料，公開紀錄只附錯誤代碼及操作步驟。
