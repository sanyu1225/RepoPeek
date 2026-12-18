<p align="center">
  <img src="apps/web/public/repopeek-icon.svg" width="76" height="76" alt="RepoPeek">
</p>
<h1 align="center">RepoPeek</h1>
<p align="center">
  <strong>先扫描，再决定是否克隆仓库。</strong><br>
  在陌生项目中查找可疑代码、已知恶意 npm 版本和隐藏的启动命令。
</p>
<p align="center">
  <a href="README.md">English</a> · <a href="README.zh-TW.md">繁體中文</a> · <strong>简体中文</strong>
</p>
<p align="center">
  <a href="LICENSE"><img src="https://img.shields.io/badge/license-MIT-blue.svg" alt="MIT"></a>
  <a href="https://github.com/sanyu1225/RepoPeek/actions/workflows/ci.yml"><img src="https://github.com/sanyu1225/RepoPeek/actions/workflows/ci.yml/badge.svg" alt="CI"></a>
  <a href="packages/scanner"><img src="https://img.shields.io/badge/TypeScript-3178C6?logo=typescript&amp;logoColor=white" alt="TypeScript"></a>
  <a href="https://chromewebstore.google.com/detail/repopeek/phkajpfondahpgkbfiionffonpdgopji"><img src="https://img.shields.io/badge/Chrome_Web_Store-Add_to_Chrome-1967D2" alt="Chrome Web Store"></a>
</p>
<p align="center">
  <a href="https://repopeek.dev/zh-CN/"><strong>立即试用</strong></a> ·
  <a href="docs/scan-coverage.md">检查范围</a> ·
  <a href="docs/evaluation.md">测试结果</a> ·
  <a href="CONTRIBUTING.md">参与贡献</a> ·
  <a href="CHANGELOG.md">更新日志</a>
</p>

[![RepoPeek 示例报告演示如何查看风险项和检查明细](docs/media/demo.gif)](https://repopeek.dev/zh-CN/)

## 为什么用 RepoPeek？

你收到一份面试作业，README 让你用 VS Code 打开项目，再运行 `npm install`。在你启动应用之前，哪些命令可能已经执行了？

RepoPeek 会找出打开工作区时自动运行的任务、安装脚本，以及安全公告中列出的依赖版本。扫描时只读取文件内容，**不运行目标项目，也不安装它的依赖**。

## 试用扫描器

1. [打开 RepoPeek](https://repopeek.dev/zh-CN/)，点击「**看示例**」，或粘贴公开仓库的网址。
2. 先看「**高风险**」项。通过报告定位到对应的文件和行号。如果发现工作区任务，请确认它执行什么命令，以及何时触发。
3. 展开「**检查明细**」，区分文件不存在、无法读取、格式不支持和超出分析上限等情况。遇到意料之外的配置步骤，先向对方确认。

**未发现风险只代表已完成的检查没有命中规则。** 静态分析可能漏掉运行时才组合出的行为，也可能误报合法工具。报告无法保证项目安全或招聘人员身份属实。

## 选择扫描方式

| 方式 | 适用场景 | 数据访问 |
| --- | --- | --- |
| [网页版](https://repopeek.dev/zh-CN/) | GitHub、GitLab、Bitbucket 公开仓库，另提供 Gitee 实验性支持 | 浏览器会连接代码托管平台，也可能下载部分公开的 npm 包压缩文件 |
| [本地文件夹或 ZIP](https://repopeek.dev/zh-CN/) | 私人作业和项目快照 | 文件留在浏览器内，不从软件包注册表下载文件 |
| [CLI](#cli) | 离线扫描和自动化 | 使用内置规则和安全公告列表读取指定目录 |
| [Chrome 扩展](https://chromewebstore.google.com/detail/repopeek/phkajpfondahpgkbfiionffonpdgopji) | 浏览 GitHub 公开项目时获取提醒 | 应用部分规则，提供完整扫描入口 |
| [GitHub Action](docs/development.md#scan-a-directory-offline) | 在 CI 中检查已签出的代码 | 在隔离目录安装 RepoPeek，只输出统计数字 |

## 检查范围

| 类别 | 示例 |
| --- | --- |
| 编辑器和启动流程 | VS Code 打开文件夹时的任务、Dev Container 命令、npm 生命周期脚本、Git hooks |
| 依赖 | 已知恶意 npm 版本、锁文件、嵌套项目的依赖声明、部分软件包压缩文件 |
| 源代码 | JS/TS 数据流、Python 反序列化、解码后传给执行函数的内容、部分流向网络请求的凭据 |
| 项目文件 | Shell 和工作流命令、Python 打包配置、MCP 配置、AI 指令、二进制文件头 |
| 社会工程 | 安装说明、剪贴板覆盖、历史事件中的网络指标 |

扫描公开仓库时，RepoPeek 会先确定要读取的版本。即使分支后续更新，证据链接仍指向扫描时的提交。分享导出的报告前，请检查路径和标签是否包含私人信息。详见[检查范围和限制](docs/scan-coverage.md)。

## 公开事件复现

| 无害测试数据 | 实测结果 |
| --- | --- |
| SlowMist 面试诈骗调查中提到的两条依赖声明 | 两个版本均标记为高风险 |
| 将 Socket 面试攻击报告中的五个历史主机名存为纯文本 | 五条待复核记录，后缀相似的对照组未命中 |

这些案例用于验证已知指标，无法预测对新攻击的检出率。[查看来源、测试数据和八个对照项目的结果](docs/evaluation.md)。八组样本都有未完成的检查。

## 在本地运行

建议使用 Node.js 24 和 npm 开发。CI 会测试 Node.js 24（最低 24.24.0）和 26（最低 26.15.1）。如果使用 nvm，请在 RepoPeek 目录中先运行 `nvm install`，再运行 `npm ci`。只在可信的 RepoPeek 项目目录中安装 RepoPeek 自身的依赖。请将待检查的作业单独存放在其他目录。

```sh
git clone https://github.com/sanyu1225/RepoPeek.git
cd RepoPeek
npm ci
npm run dev
```

打开 [localhost:3000](http://localhost:3000)。生产构建会导出静态网站。

### CLI

在 RepoPeek 目录下运行以下命令，离线扫描同级的 `assignment` 目录。

```sh
npm run build:cli
node apps/cli/dist/repopeek.cjs ../assignment --json --fail-on high
```

退出码 `1` 表示达到风险阈值。若未达到阈值，出现错误或在 `--strict` 模式下有无法完成的检查时会返回 `2`。即使返回 `0`，也请查看 `incomplete` 和 `checks`。

### GitHub Actions

使用 Linux 和 Node.js 24 或 26。签出待扫描的代码时，请关闭凭据持久化，并使用可信的完整提交 SHA 指定 [RepoPeek Action](action.yml) 的版本。[配置扫描路径、风险阈值和严格模式](docs/development.md#scan-a-directory-offline)。

## 参与贡献

- **分享检测思路**。提供[无害的 JSON 示例](examples/README.md)和一个相似但应通过的对照案例，运行 `npm run test:examples`，或直接[反馈漏报或误报](https://github.com/sanyu1225/RepoPeek/issues/new?template=detection.yml)。
- [反馈问题](https://github.com/sanyu1225/RepoPeek/issues/new?template=bug.yml)、[建议新功能](https://github.com/sanyu1225/RepoPeek/issues/new?template=feature.yml)，或帮助翻译[网页界面](apps/web/src/i18n)。
- **提交变更**。Fork 项目后创建分支，完成以下检查，再向 `main` [发起 Pull Request](https://github.com/sanyu1225/RepoPeek/compare)。

```sh
npm test
npm run typecheck
npm run build
```

请参阅[贡献指南](CONTRIBUTING.md)、[社区行为准则](CODE_OF_CONDUCT.md)和[开发指南](docs/development.md)。

## 安全报告

请勿在公开的 Issue 或 Pull Request 中发布私人代码、机密信息、可直接访问的恶意网址或可执行样本。如发现 RepoPeek 本身的漏洞，请[私下报告](SECURITY.md)。

## 许可

采用 [MIT 许可证](LICENSE)。第三方软件包保留各自的许可条款，发行包附有[第三方许可声明](docs/development.md#release-candidates)。
