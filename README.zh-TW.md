<p align="center">
  <img src="apps/web/public/repopeek-icon.svg" width="76" height="76" alt="RepoPeek">
</p>
<h1 align="center">RepoPeek</h1>
<p align="center">
  <strong>先掃描，再決定是否複製儲存庫。</strong><br>
  在陌生專案中找出可疑程式碼、已知惡意 npm 版本與隱藏的啟動指令。
</p>
<p align="center">
  <a href="README.md">English</a> · <strong>繁體中文</strong> · <a href="README.zh-CN.md">简体中文</a>
</p>
<p align="center">
  <a href="LICENSE"><img src="https://img.shields.io/badge/license-MIT-blue.svg" alt="MIT"></a>
  <a href="https://github.com/sanyu1225/RepoPeek/actions/workflows/ci.yml"><img src="https://github.com/sanyu1225/RepoPeek/actions/workflows/ci.yml/badge.svg" alt="CI"></a>
  <a href="packages/scanner"><img src="https://img.shields.io/badge/TypeScript-3178C6?logo=typescript&amp;logoColor=white" alt="TypeScript"></a>
  <a href="https://chromewebstore.google.com/detail/repopeek/phkajpfondahpgkbfiionffonpdgopji"><img src="https://img.shields.io/badge/Chrome_Web_Store-Add_to_Chrome-1967D2" alt="Chrome Web Store"></a>
</p>
<p align="center">
  <a href="https://repopeek.dev/zh-TW/"><strong>立即試用</strong></a> ·
  <a href="docs/scan-coverage.md">檢查範圍</a> ·
  <a href="docs/evaluation.md">測試結果</a> ·
  <a href="CONTRIBUTING.md">參與貢獻</a> ·
  <a href="CHANGELOG.md">更新紀錄</a>
</p>

[![RepoPeek 範例報告示範如何查看風險項目和檢查明細](docs/media/demo.gif)](https://repopeek.dev/zh-TW/)

## 為什麼用 RepoPeek？

你收到一份面試作業，README 請你用 VS Code 開啟專案，再執行 `npm install`。在你啟動應用程式之前，哪些指令可能已經跑過了？

RepoPeek 會找出開啟工作區時自動執行的任務、安裝腳本，以及安全公告列出的相依套件版本。掃描時只讀取檔案內容，**不執行受掃描的專案，也不安裝它的相依套件**。

## 試掃一次

1. [開啟 RepoPeek](https://repopeek.dev/zh-TW/)，點選「**看範例**」，或貼上公開儲存庫的網址。
2. 先看「**高風險**」項目。從報告前往對應的檔案和行號。遇到工作區任務時，確認它執行什麼指令，以及何時會觸發。
3. 展開「**檢查明細**」，分辨檔案不存在、無法讀取、格式不支援或超過分析上限等情況。若有意料之外的設定步驟，先向對方確認。

**未發現風險只代表已完成的檢查沒有命中規則。** 靜態分析可能漏掉執行時才組合出的行為，也可能誤判合法工具。報告無法保證專案安全或招募者身分屬實。

## 選擇掃描方式

| 方式 | 適用情境 | 資料存取 |
| --- | --- | --- |
| [網頁版](https://repopeek.dev/zh-TW/) | GitHub、GitLab、Bitbucket 公開儲存庫，另提供 Gitee 實驗性支援 | 瀏覽器會連線至代管平台，也可能下載部分公開的 npm 套件壓縮檔 |
| [本機資料夾或 ZIP](https://repopeek.dev/zh-TW/) | 私人作業與專案快照 | 檔案留在瀏覽器內，不從套件登錄服務下載檔案 |
| [CLI](#cli) | 離線掃描與自動化 | 使用內建規則與安全公告清單讀取指定目錄 |
| [Chrome 擴充功能](https://chromewebstore.google.com/detail/repopeek/phkajpfondahpgkbfiionffonpdgopji) | 瀏覽 GitHub 公開專案時取得提醒 | 套用部分規則，提供完整掃描入口 |
| [GitHub Action](docs/development.md#scan-a-directory-offline) | 在 CI 檢查已取出的程式碼 | 在隔離目錄安裝 RepoPeek，只輸出統計數字 |

## 檢查範圍

| 類別 | 範例 |
| --- | --- |
| 編輯器與啟動流程 | VS Code 開啟資料夾時的任務、Dev Container 指令、npm 生命週期腳本、Git hooks |
| 相依套件 | 已知惡意 npm 版本、版本鎖定檔、巢狀專案的相依宣告、部分套件壓縮檔 |
| 原始碼 | JS/TS 資料流、Python 反序列化、解碼後送往執行函式的內容、部分流向網路請求的憑證 |
| 專案檔案 | Shell 與工作流程指令、Python 打包設定、MCP 設定、AI 指令、二進位檔案標頭 |
| 社交工程 | 安裝說明、剪貼簿覆寫、過往事件中的網路指標 |

掃描公開儲存庫時，RepoPeek 會先確定要讀取的版本。即使分支後續更新，證據連結仍指向掃描當時的 commit。分享匯出的報告前，請檢查路徑和標籤是否含有私人資訊。詳見[檢查範圍與限制](docs/scan-coverage.md)。

## 公開事件重現

| 無害測試資料 | 實測結果 |
| --- | --- |
| SlowMist 面試詐騙調查中提到的兩筆相依套件宣告 | 兩個版本都標示為高風險 |
| 將 Socket 面試攻擊報告中的五個歷史主機名稱存成純文字 | 五筆待檢視項目，尾碼相似的對照組未命中 |

這些案例用來驗證已知指標，無法推估對新攻擊的偵測率。[查看來源、測試資料與八個對照專案的結果](docs/evaluation.md)。八組樣本都有未完成的檢查。

## 在本機執行

建議使用 Node.js 24 和 npm 開發。CI 會測試 Node.js 24（最低 24.24.0）與 26（最低 26.15.1）。若使用 nvm，請在 RepoPeek 目錄中先執行 `nvm install`，再執行 `npm ci`。只在可信任的 RepoPeek 專案目錄中安裝 RepoPeek 自身的相依套件。請將待檢查的作業另放在其他目錄。

```sh
git clone https://github.com/sanyu1225/RepoPeek.git
cd RepoPeek
npm ci
npm run dev
```

開啟 [localhost:3000](http://localhost:3000)。正式建置會匯出靜態網站。

### CLI

在 RepoPeek 目錄下執行以下指令，離線掃描同一層的 `assignment` 目錄。

```sh
npm run build:cli
node apps/cli/dist/repopeek.cjs ../assignment --json --fail-on high
```

結束碼 `1` 表示達到風險門檻。若未達門檻，發生錯誤或在 `--strict` 模式下有無法完成的檢查時會回傳 `2`。即使回傳 `0`，也請查看 `incomplete` 和 `checks`。

### GitHub Actions

使用 Linux 與 Node.js 24 或 26。取出待掃描的程式碼時，請關閉憑證持久化，並用可信任的完整 commit SHA 指定 [RepoPeek Action](action.yml) 的版本。[設定掃描路徑、風險門檻與嚴格模式](docs/development.md#scan-a-directory-offline)。

## 參與貢獻

- **分享偵測想法**。提供[無害的 JSON 範例](examples/README.md)和一個相似但應通過的對照案例，執行 `npm run test:examples`，或直接[回報漏報或誤報](https://github.com/sanyu1225/RepoPeek/issues/new?template=detection.yml)。
- [回報問題](https://github.com/sanyu1225/RepoPeek/issues/new?template=bug.yml)、[提出功能建議](https://github.com/sanyu1225/RepoPeek/issues/new?template=feature.yml)，或協助翻譯[網頁介面](apps/web/src/i18n)。
- **提交變更**。Fork 專案後建立分支，完成以下檢查，再向 `main` [發起 Pull Request](https://github.com/sanyu1225/RepoPeek/compare)。

```sh
npm test
npm run typecheck
npm run build
```

請參閱[貢獻指南](CONTRIBUTING.md)、[社群行為準則](CODE_OF_CONDUCT.md)和[開發指南](docs/development.md)。

## 安全通報

請勿在公開的 Issue 或 Pull Request 貼出私人程式碼、機密資料、可直接連線的惡意網址或可執行樣本。若發現 RepoPeek 本身的漏洞，請[私下通報](SECURITY.md)。

## 授權

採用 [MIT 授權](LICENSE)。第三方套件保留各自的授權條款，發行檔案附有[第三方授權聲明](docs/development.md#release-candidates)。
