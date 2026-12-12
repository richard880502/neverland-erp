# Neverland ERP

Neverland ERP 是面向品牌商品、總倉、直營與寄賣通路的輕量 ERP，涵蓋商品／庫存、銷售分析、財務與請款、經銷出貨、Google Sheets 同步，以及可透過 ChatGPT／Codex 操作的 Remote MCP。

資料以 **PostgreSQL 為正式來源**：庫存由不可變更的異動帳計算；請款金額與品項快照保存在 ERP。Google Sheets 用於同步與出貨／請款文件的線上編輯，不作為正式帳本。

> **目前程式版本：v3.5.1** · 已發布版本請見 GitHub Releases。
>
> [GitHub Releases](https://github.com/richard880502/neverland-erp/releases) · [MCP 連線說明](docs/mcp-chatgpt-codex.md) · [操作與維運參考](docs/operations-reference.md)

## v3.5.1 — Medusa 庫存同步

- Medusa 可讀取 ERP 總倉庫存，也可指定 SKU 查詢。設定 `MEDUSA_NOTIFY_URL` 與 `MEDUSA_NOTIFY_SECRET` 後，ERP 會在庫存或商品異動後通知 Medusa 更新。
- Medusa 訂單取消時可沖銷對應的 ERP 庫存異動。重送同一筆取消請求不會重複回補庫存。

相關變更：[ERP 庫存同步 PR #131](https://github.com/richard880502/neverland-erp/pull/131)。

## v3.5.0 — 手機 PWA

- **加入主畫面**：在手機上開啟已部署的 HTTPS ERP 網址。iPhone 使用 Safari 的「分享 → 加入主畫面」。Android 使用 Chrome 選單中的「安裝應用程式」或「加入主畫面」。安裝後可從圖示以獨立視窗開啟 ERP。
- **離線提示**：失去連線時會顯示通知。離線開啟頁面時也會看到提示，恢復連線後可點「再試一次」。
- **資料保護**：Service Worker 只快取公開的離線提示頁。庫存、請款及出貨仍須連線操作。

相關變更：[手機 PWA PR #127](https://github.com/richard880502/neverland-erp/pull/127)。

## v3.4.3 — 切回看過的頁面立即顯示

- **頁面快取 30 秒**：30 秒內回到剛看過的頁面（例如從「庫存異動」切回「即時庫存」），會直接顯示瀏覽器端保存的畫面，不必等伺服器重新產生。超過 30 秒或第一次開啟的頁面仍會即時讀取。
- **在網頁上修改資料後不會看到舊畫面**：儲存、送出等操作完成後會清除所有快取的頁面。這次補上原本漏掉的幾處：撤銷 API Key、撤銷 AI 助理（MCP）連線、建立 Google 請款單、啟用雙重驗證與重新產生備援碼。
- **其他來源的變更**：其他人、AI 助理（MCP）或背景 worker 造成的修改，最晚 30 秒後切換頁面就會看到；需要立刻確認時，重新整理瀏覽器即可。出貨單頁的出貨表狀態仍會自動輪詢更新。

相關變更：[頁面快取 PR #122](https://github.com/richard880502/neverland-erp/pull/122) · [完整差異](https://github.com/richard880502/neverland-erp/compare/v3.4.2...main)。

**部署**：本版沒有新的 Prisma migration；web 與 worker 都會隨 `main` 自動部署（本版只改動網頁）。

## v3.4.2 — 儀表板改由資料庫彙總、財務月報改用台北月份

- **營運儀表板不再讀取全部異動**：銷售改由資料庫依「台北日期 × 商品 × 通路」彙總後傳到畫面，只讀銷售類型（出貨、寄賣售出、買斷、銷貨退回），不再隨庫存異動歷史筆數變慢。日期、商品、通路篩選與前期比較仍即時運作；退貨、沖銷與交易筆數的計算規則不變。
- **儀表板日期改用台北時間**：與請款、財務一致，台灣時間 08:00 前的銷售會回到實際日期。通路篩選只列出有銷售或有寄賣庫存的通路。
- **修正財務月趨勢的月份歸屬**：月趨勢原本把 UTC 時間反方向換算成台北時間，日期為 1 號的交易會被算到上個月，查詢區間從 1 號開始時甚至會從趨勢圖消失。現在依台北月份分組，趨勢加總與 KPI 一致，且不受資料庫連線時區影響；MCP 財務工具一併修正。部署後歷史各月趨勢數字會因此改變，KPI 總數不變。

相關變更：[儀表板資料庫彙總 PR #119](https://github.com/richard880502/neverland-erp/pull/119) · [財務月份修正 PR #120](https://github.com/richard880502/neverland-erp/pull/120) · [完整差異](https://github.com/richard880502/neverland-erp/compare/v3.4.1...main)。

**部署**：本版沒有新的 Prisma migration；web 與 worker 都會隨 `main` 自動部署。

## v3.4.1 — 出貨表失敗原因與排隊提示

- **顯示出貨表失敗的實際原因**：背景產生出貨表失敗時，畫面與 MCP `get_shipment` 會顯示具體原因，例如公版未設定、頁籤識別資訊不符、服務帳號沒有編輯權限、找不到試算表或頁籤、Google 請求過於頻繁、逾時或無法連線；原始錯誤會寫入 worker log。
- **修改草稿不再取消排隊中的出貨表**：worker 在開始處理時才讀取出貨單，排隊中修改草稿會直接以最新內容產生，不需重按。出貨表處理中時仍會暫時擋住修改。
- **排隊過久提示**：出貨表排隊超過 2 分鐘仍未開始時，出貨單頁面會提示背景程式可能沒有在執行；`sheetJob` 新增 `requestedAt` 與 `stale` 欄位。

相關變更：[出貨表失敗原因與排隊提示 PR #115](https://github.com/richard880502/neverland-erp/pull/115) · [完整差異](https://github.com/richard880502/neverland-erp/compare/v3.4.0...main)。

**部署**：本版沒有新的 Prisma migration；web 與 worker 都會隨 `main` 自動部署。

## v3.4.0 — 出貨表背景產生、獨立 Google Sheets worker、庫存餘額投影

- **出貨表改為背景產生**：按「產生／更新出貨表」只排入佇列並立即回應（HTTP 202），畫面顯示「出貨表等待中／處理中」並自動更新狀態。Google Sheets 呼叫完全不在資料庫交易內，不再佔用連線或擋住其他出貨單；以 5 分鐘租約確保同時只有一個程序寫入，失敗時顯示原因並可再按一次重試。MCP `render_shipment_sheet` 確認後回傳 jobId，`get_shipment` 可查 `sheetJob` 狀態。
- **獨立 Google Sheets worker（可選）**：同一個 Docker image 設定 `ERP_PROCESS_ROLE=worker` 即以 worker 身分啟動，負責商品／異動同步與出貨表佇列；web 設定 `ERP_SHEET_SYNC_MODE=external` 後不再執行排程。web 與 worker 各有獨立連線池（預設 10／3，可用 `ERP_DB_POOL_MAX` 調整），並以 `application_name` 區分。未設定時維持原本內建排程。
- **庫存餘額投影 InventoryBalance**：由資料庫 trigger 隨每筆庫存異動即時維護各商品／通路／類型的加總，庫存總覽、庫存檢查與 MCP 出貨預覽改讀投影，不再加總歷史異動。異動帳仍是正式來源；如需暫時改回讀異動帳，設定 `ERP_INVENTORY_BALANCE_READS=ledger` 後重新部署。`npx tsx scripts/check-inventory-balance.ts` 可唯讀比對投影與異動帳。
- **同步流程整理**：商品佇列不再於同一次同步中重複執行；本機排程避免重疊執行。

相關變更：[出貨表背景佇列 PR #111](https://github.com/richard880502/neverland-erp/pull/111) · [獨立 worker PR #112](https://github.com/richard880502/neverland-erp/pull/112) · [庫存餘額投影 PR #113](https://github.com/richard880502/neverland-erp/pull/113) · [完整差異](https://github.com/richard880502/neverland-erp/compare/v3.3.1...main)。

**部署**：本版有兩個 Prisma migration（`202612010002_shipment_sheet_jobs`、`202612010003_inventory_balance`），由 web 啟動時自動套用。InventoryBalance migration 會在回填期間短暫鎖住 `StockMovement` 寫入（等待鎖最多 10 秒）。啟用獨立 worker 時，worker 只跑 1 個 replica、不對外開放、不設 HTTP health check，環境變數與 web 相同並加上 `ERP_PROCESS_ROLE=worker`。

## v3.3.1 — 出貨單與庫存異動不再卡住、MCP 出貨單工具

- **出貨單不再卡在「儲存中」**：同一張出貨單的儲存、確認出貨、刪除與運費修改，等待其他操作（例如更新出貨表）最多 5 秒，逾時即提示「正在處理中，請稍候再試」，不再無限等待到必須重新整理。Google Sheets 每次呼叫上限 12 秒且不自動重試，出貨表交易時限改為 75 秒；資料庫連線池等待上限 15 秒。各按鈕只顯示自己的處理中狀態。
- **庫存異動批次一次寫入**：表格式入口改為單一請求、單一交易寫入整批，失敗時整批不寫入並標示「第 N 筆」原因，不再出現前半批已寫入的情況。新增、寄賣代發與沖銷的庫存檢查改由 PostgreSQL 依類型與通路加總，不再每次讀取商品全部歷史異動。
- **前端請求一定會結束**：出貨單、庫存異動、寄賣代發與沖銷共用請求工具，逾時、Proxy 502／504 非 JSON 回應或網路中斷都會顯示訊息並解除鎖定。
- **MCP 經銷出貨單工具**：新增 `list_shipments`、`get_shipment`（`inventory:read`）及 `save_shipment_draft`、`dispatch_shipment`、`update_shipment_freight`、`delete_shipment_draft`、`render_shipment_sheet`（`inventory:write`、Staff／Admin，預覽後以 confirmationToken 確認）。草稿預覽與網頁儲存共用同一套計價規則；預覽後草稿被修改或價格變動時需重新預覽。沿用既有 Scope，已授權連線不需重新授權。
- **回歸驗證**：新增出貨鎖定、前端請求、批次異動及 MCP 出貨單的單元與 PostgreSQL 整合測試，MCP／API 對齊檢查涵蓋出貨單與運費欄位。正式 Google Sheets 出貨表與瀏覽器操作仍需於部署後驗收。

相關變更：[出貨與庫存異動卡住修正 PR #108](https://github.com/richard880502/neverland-erp/pull/108) · [MCP 出貨單工具 PR #109](https://github.com/richard880502/neverland-erp/pull/109) · [完整差異](https://github.com/richard880502/neverland-erp/compare/v3.3.0...main)。

**部署**：本版沒有新的 Prisma migration。發版仍須通過 `main` 的 CI、安全性、Docker、CodeQL 與 Coolify 檢查。

## v3.3.0 — 經銷出貨單、運費拆分請款與庫存效能改善

- **經銷出貨單**：新增草稿、品項／尺寸選擇、Google Sheets 出貨表與確認出貨流程。草稿及產生試算表均不影響庫存；確認出貨以單一資料庫交易寫入全部寄賣／買斷異動，庫存不足時整單回滾，重複確認不會重複扣庫。首批買斷預帶售價 50%，寄賣依通路結算比例，價格快照供後續請款使用。
- **運費拆分與補登**：分別記錄實際運費、Neverland 實付及向通路回收金額；同一物流群組只建立一筆實付財務支出，應收運費透過唯一請款紀錄避免重複請款。運費可待確認後補登，不自動套用通路預設；已請款的運費須先作廢請款單才能修改。
- **寄賣／買斷請款與 MCP 對齊**：寄賣通路的首批買斷可獨立結算，請款沿用出貨價格快照並帶入未回收運費；批次庫存異動支援部分分攤，MCP 異動工具同步支援 `shippingActual`、`shippingPaid`、`shippingRecoverable`，保留權限與預覽／確認機制。
- **Google Sheets 公版設定**：管理員可於「試算表公版」分別設定出貨單及請款單的工作簿與公版頁籤，支援從連結辨識頁籤 ID；兩種文件共用工作簿讀取、頁籤複製與連結組裝流程，保留各自版型與既有文件連結。新出貨頁籤採 `店家_預計出貨日` 命名（例如 `Chambers_2026-12-01`），同名加上 `-02`、`-03`，未填日期顯示「日期未定」。
- **庫存效能與導覽回饋**：由 PostgreSQL 依商品、通路與異動類型彙總庫存，同次頁面渲染共用登入驗證結果；側欄切頁顯示進度及載入提示，新增 ERP 各模組分段計時（`ERP_TIMING_LOG_ALL=true`）。PR #104 的本機 50,000 筆模擬異動測試中，庫存讀取中位數由 222 ms 降至 41 ms；正式站效能仍需實測。
- **介面與穩定性**：修正沖銷列、展開明細、補登運費的深淺色主題，以及下拉選單箭頭與欄位驗證回饋；補強 PostgreSQL 序列化衝突重試與出貨頁籤命名競爭／重試處理，修補 `cross-spawn`。
- **依賴與回歸驗證**：更新 Google APIs 至 190.0.0、Next.js 至 16.4.6、AWS SDK、Lucide、Recharts、ESLint 與 GitHub Actions token 工具。新增出貨／運費請款、庫存彙總及試算表版面測試；PR #106 回報 57 項單元測試、14 項 PostgreSQL 整合測試、TypeScript、ESLint 與正式建置通過，Google API 流程以模擬方式驗證。正式 Google Sheets 服務帳號與本版最終 CI 仍需驗收。

相關變更：[經銷出貨單 PR #103](https://github.com/richard880502/neverland-erp/pull/103) · [效能與導覽 PR #104](https://github.com/richard880502/neverland-erp/pull/104) · [工作目錄清理 PR #105](https://github.com/richard880502/neverland-erp/pull/105) · [出貨頁籤與表單修正 PR #106](https://github.com/richard880502/neverland-erp/pull/106) · [完整差異](https://github.com/richard880502/neverland-erp/compare/v3.2.1...main)。

**部署與遷移**：本版新增 `202611270001_shipping_notes`、`202612010001_shipment_sheet_setting` 兩筆 Prisma migration。正式部署前請備份 PostgreSQL，並確認 `npx prisma migrate deploy` 成功（Docker 啟動流程已包含此步驟）。使用出貨／請款公版前，請確認 Google Service Account 具有對應工作簿的編輯權限。詳見 [試算表公版](docs/shipment-sheet-template.md) 與 [運費代墊模式](docs/shipping-reimbursement.md)。發版仍須通過 `main` 的 CI、安全性、Docker、CodeQL 與 Coolify 檢查。

## v3.2.1 — Cloudflare 訪客 IP 修正與建置流程改善

- **Cloudflare 真實訪客 IP**：修正經 Cloudflare 反向代理時，登入工作階段 IP 紀錄與 OAuth／MCP 限速可能誤將 Cloudflare 邊緣節點當成使用者的問題；只有當連線上一跳屬於 Cloudflare 公告網段時，才採用 `CF-Connecting-IP`，其餘情況維持使用實際連線端 IP。
- **IP 解析回歸測試**：新增測試覆蓋 Cloudflare IPv4／IPv6、非可信代理、缺少或無效的來源 IP Header 與 IP 網段邊界。
- **可重現的 Docker 建置**：依賴安裝改用 `npm ci`，移除重複執行的 Prisma Client 產生步驟與已退役 LibreOffice 的舊 CI 檢查，保留現行測試、容器健康檢查及部署流程。
- **開發依賴更新**：將 TypeScript 從 `5.9.3` 升級至 `6.0.3`，同步保留 `package-lock.json` 一致性。

相關變更：[TypeScript 升級 PR #75](https://github.com/richard880502/neverland-erp/pull/75) · [Docker／CI 改善 PR #96](https://github.com/richard880502/neverland-erp/pull/96) · [Cloudflare 訪客 IP 修正 PR #97](https://github.com/richard880502/neverland-erp/pull/97)。

本版未新增資料庫遷移；發版前仍需通過 `main` 的 CI、安全性、Docker、CodeQL 與 Coolify 檢查。

## v3.2.0 — 深淺色模式與介面細節修補

- **深色／淺色／跟隨系統**：登入頁及側欄提供模式選擇，記住瀏覽器偏好、即時回應系統模式變更並同步分頁；頁面繪製前套用主題，避免載入時閃爍。
- **完整語意配色**：表格、表單、庫存卡片、請款、財務、同步設定與圖表使用對應模式的背景、文字、邊框及狀態色，補修舊樣式殘留的白底和低對比小字。
- **版面與手機操作**：修正儀表板篩選列水平溢出、並排卡片間距及 KPI 數值／比較文字重疊；保留手機登出入口，調整操作尺寸與登入卡片寬度。
- **日期與無障礙**：防止清空日期或超出範圍的日期造成計算錯誤；補上鍵盤焦點、跳至主要內容及減少動態效果支援。
- **版本與回歸驗證**：MCP Server 版本改為直接取用 package 版本，避免發版版本不一致；49 個測試、Lint、正式建置通過，另完成 70 組瀏覽器排版檢查與 24 組已載入畫面的文字對比檢查。

本版不需額外資料庫遷移，也沒有變更庫存、請款及財務業務規則。模式操作與維護說明見 [深淺色模式與介面修補](docs/ui-color-modes.md)。

## v3.1.0 — MCP 2026 相容性、Liveness 與依賴維護

- **MCP 2026-07-28 Stateless Protocol**：新增 `server/discover`、現代化 request `_meta` 與 HTTP Header 對應驗證（`MCP-Protocol-Version`、`Mcp-Method`、`Mcp-Name`）；保留既有 2025 handshake 相容性，並依 OAuth Scope／ERP 角色隔離工具探索結果。
- **協定安全與 CI 回歸**：針對 header/body 不一致、未授權工具、不同 OAuth Scope 與舊版相容性新增回歸測試；瀏覽器跨來源請求新增 Origin 驗證（可以 `MCP_ALLOWED_ORIGINS` 指定允許來源）。完整官方 SDK v2 與多副本正式 E2E 仍需獨立驗收。
- **根路徑 `/livez`**：新增無資料庫／S3／外部 API 依賴的 Liveness endpoint，回傳 HTTP 200／`{"status":"ok"}` 並停用快取；CI Docker Smoke Test 同步檢查 `/api/health` 與 `/livez`。
- **Dependabot 更新分組**：npm 正式與開發依賴的 Minor／Patch 更新各自分組；GitHub Actions 更新也分組，減少不必要的 PR 數量與 CI 重複執行。
- **相依套件維護**：整合多項相容性套件更新與 GitHub Actions 更新，持續由既有測試、Lint、Build、安全性分析及 Docker 驗證把關。

相關變更：[MCP 協定 PR #90](https://github.com/richard880502/neverland-erp/pull/90) · [Liveness PR #91](https://github.com/richard880502/neverland-erp/pull/91) · [Dependabot Grouping PR #92](https://github.com/richard880502/neverland-erp/pull/92) · [依賴更新 PR #93](https://github.com/richard880502/neverland-erp/pull/93)。

## v3.0.8 — MCP 與 ERP API 對齊、精簡請款匯出

- **MCP 庫存與物流對齊**：`create_inventory_movement` 支援物流方式、運費、負擔者與物流群組；預覽顯示預計物流支出，並驗證確認後是否有通路預設值變更。
- **批次庫存異動**：新增 `create_inventory_movements_batch`，同批多 SKU 以同一筆交易處理、共用物流群組，避免公司／代墊運費被逐品項重複記帳；任一品項失敗則整批回滾。
- **MCP 財務寫入**：新增 `create_finance_transaction`，透過 `finance:write` OAuth 授權、角色檢查及兩階段確認建立手動收支，避免重複建立系統自動產生的物流支出。
- **防止 API／MCP 功能落差**：CI 新增欄位／型別契約測試（`npm run test:parity`）與資料庫整合測試，檢查庫存、物流、財務的實際寫入結果與權限。
- **退役 LibreOffice**：移除低使用率的請款 PDF／XLSX 伺服器端匯出、UNO 渲染程式與相關 Docker 依賴。請款仍可透過 **Google 試算表 → 檔案 → 下載** 取得 PDF／Excel；財務 Excel 匯入所需的 Python 3 繼續保留。

相關變更：[MCP 對齊 PR #83](https://github.com/richard880502/neverland-erp/pull/83) · [CI 精簡 PR #85](https://github.com/richard880502/neverland-erp/pull/85) · [LibreOffice 退役 PR #87](https://github.com/richard880502/neverland-erp/pull/87)／[Issue #84](https://github.com/richard880502/neverland-erp/issues/84)。

## 主要功能

| 模組 | 功能 |
| --- | --- |
| **商品與庫存** | SKU、尺寸、價格、圖片；總倉／各通路庫存；進出貨、寄賣、退貨、盤點調整與沖銷；負庫存防護及稽核紀錄。 |
| **經銷出貨單** | 草稿、Google Sheets 出貨表、確認出貨後原子扣庫、價格快照、運費拆分及出貨後補登。 |
| **銷售分析** | 銷售額、銷量、通路佔比、熱銷商品與低庫存指標。 |
| **財務管理** | 收入、費用、分類、付款與對帳狀態、發票資料、Excel 匯入，以及符合條件的物流支出自動同步。 |
| **請款管理** | 寄賣／買斷請款快照、稅額與運費計算、收款／作廢紀錄；首批買斷獨立結算、未回收運費防重複請款；由 Google Sheet 公版建立請款頁籤並保留人工修改。 |
| **Google Sheets** | 商品／庫存異動同步佇列、重試與歷史紀錄；出貨／請款公版設定與頁籤產生；ERP 資料和 Sheet 文件權責分離。 |
| **Remote MCP** | 透過 OAuth 2.1 授權 Agent 查詢或異動庫存、請款與財務；高風險寫入採預覽／確認流程，沿用 ERP 權限與業務驗證。 |
| **安全與帳號** | 角色權限、雙重驗證（TOTP）、登入與連線撤銷、操作稽核。 |

### MCP 使用方式

1. 在 ERP 的「**設定 → AI 助理連線設定**」選擇 ChatGPT 或 Codex，依引導取得連線資訊。
2. MCP Endpoint 為 `https://<erp-domain>/mcp`；完成 ERP OAuth 授權後，Agent 只能使用授權範圍內的工具。
3. 庫存、請款、財務等寫入操作遵循預覽／使用者確認；`finance:write` 必須額外授權。

設定與工具清單請見 [Remote MCP 文件](docs/mcp-chatgpt-codex.md)；API／MCP 防回歸規則請見 [Parity Gate](docs/mcp-api-parity.md)。目前的契約測試涵蓋主要庫存與財務寫入流程，**不代表所有 REST API 都已有對應 MCP 工具**。

## 技術架構

| 項目 | 採用技術 |
| --- | --- |
| Web / API | Next.js 16、React 19、TypeScript、Route Handlers |
| 資料庫 / ORM | PostgreSQL 16、Prisma 7 |
| 認證 / MCP | Session、TOTP、OAuth 2.1、Streamable HTTP MCP |
| 圖片 | Sharp／WebP、私有 S3 相容 Object Storage（例如 MinIO） |
| Google 整合 | Google Sheets API、Service Account |
| 執行與部署 | Node.js 24、Docker、Coolify |
| 額外執行環境 | Python 3（財務 Excel 匯入；不包含 LibreOffice） |

## 本機啟動

先依 `.env.example` 建立環境設定，填入資料庫、物件儲存及必要的 Google 憑證。

使用 Docker Compose：

```bash
cp .env.example .env
docker compose up --build
```

或於已準備 PostgreSQL 的環境執行：

```bash
npm ci
npx prisma migrate deploy
npm run db:seed
npm run dev
```

正式部署需設定 HTTPS 公開網址（`NEXT_PUBLIC_APP_URL`），並妥善管理 MCP OAuth、Google Service Account、資料庫與物件儲存憑證。詳細操作請參考 [維運文件](docs/operations-reference.md)。

## 開發檢查與發布

```bash
npm test                    # 單元與契約相關測試
npm run test:parity         # MCP ↔ ERP API 欄位／權限對齊
npm run test:integration    # PostgreSQL 業務流程與副作用
npm run lint
npm run build
```

PR 的 GitHub Actions CI 同時執行相依性安全檢查與 Docker 建置／健康檢查；正式部署由 Coolify 工作流程追蹤。財務 Excel 匯入的 Python parser 也保留靜態檢查。

當 `main` 的 CI、安全性、Docker、CodeQL 與 Coolify 檢查通過後，在 GitHub **Actions → Publish release → Run workflow** 選擇 `main`，輸入要發布的版本（例如 `v3.5.0`）。工作流程會核對 `package.json`、`package-lock.json`、README 的版本說明及必要檢查，再建立 Git Tag 與 GitHub Release。

## 文件與歷史

- [歷史版本與完整更新紀錄 — GitHub Releases](https://github.com/richard880502/neverland-erp/releases)（v3.2.1 及之前的版本）
- [MCP / OAuth 設定與工具說明](docs/mcp-chatgpt-codex.md)
- [MCP ↔ API 對齊測試規範](docs/mcp-api-parity.md)
- [出貨單與請款單試算表公版](docs/shipment-sheet-template.md)
- [運費代墊與實付／應收拆分](docs/shipping-reimbursement.md)
- [財務模組技術文件](docs/finance/README.md)
- [ERP 詳細維運參考](docs/operations-reference.md)
