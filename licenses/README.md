# 许可证与第三方来源

BeCoder 主产品的公开许可标识是 **GPL-3.0-or-later**，完整条款见根目录 [LICENSE](../LICENSE)。这一标识与 `product.json` 一致；独立组件、继承代码、字体、图标和工具链保留各自的许可证与版权声明，不能将整个仓库的文件一律视为同一种许可。

本页是阅读入口，不替代各组件的完整法律文本。英文法律文本保持原文。English readers can use the component links below and the retained English notices.

## 总入口

- [ThirdPartyNotices.txt](../ThirdPartyNotices.txt)：产品第三方声明、扩展入口和继承的依赖许可全文。
- [BUNDLED-COMPONENTS.json](../resources/oi-defaults/BUNDLED-COMPONENTS.json)：随包组件的版本、来源、修改说明、许可证路径和工具链归档哈希；它是主要组件清单，不是全部传递依赖的完整 SBOM。
- [MIT-VSCode.txt](MIT-VSCode.txt)：Code - OSS 的 Microsoft MIT 许可。保留源文件中的 Microsoft 版权和 MIT 声明。
- [MIT-Electron.txt](MIT-Electron.txt)：Electron 的 MIT 许可；Electron 随附的 Chromium 等依赖声明仍属于运行时发行文件。

- [MIT-Acorn.txt](MIT-Acorn.txt)：Acorn 8.16.0 的 MIT 许可；牛客、Codeforces 和蓝桥原生宿主只解析官网脚本中的静态字面量，不执行脚本。

## BeCoder 组件与扩展

| 组件 | 已声明的许可与例外 | 许可证、来源与修改记录 |
| --- | --- | --- |
| BeCoder 主产品 | GPL-3.0-or-later；继承的 Code - OSS 部分保留 MIT 声明 | [根 LICENSE](../LICENSE)、[Code - OSS MIT](MIT-VSCode.txt) |
| Runner（基于 C/C++ Compile Run） | GPL v3；扩展清单为 `GPL-3.0`，组件清单按 `GPL-3.0-only` 记录 | [LICENSE](../extensions/danielpinto8zz6.c-cpp-compile-run/LICENSE)、[上游仓库](https://github.com/danielpinto8zz6/c-cpp-compile-run) |
| BeCoder CPH | CPH 派生代码为 GPL-3.0-or-later；Competitive Companion 解析器、React 等保留 MIT；Codicons 字体为 CC-BY-4.0 | [LICENSE](../extensions/becoder.cph/LICENSE)、[UPSTREAM.md](../extensions/becoder.cph/UPSTREAM.md)、[第三方声明](../extensions/becoder.cph/ThirdPartyNotices.txt)、[解析器 MIT](../extensions/becoder.cph/companion/LICENSE) |
| OJ Connect | 自有集成为 GPL-3.0-or-later；洛谷组件、共享 Markdown 渲染器、Microsoft helper 和 OpenCode 刷新图标为 MIT；Lucide 标题锚点为 ISC；Font Awesome 纸飞机为 CC-BY-4.0；Simple Icons Codeforces 图形为 CC0-1.0；官网站点标识的来源、用途与商标说明另见 UPSTREAM，不将其套用源码许可证 | [LICENSE](../extensions/becoder.oj-connect/LICENSE)、[UPSTREAM.md](../extensions/becoder.oj-connect/UPSTREAM.md)、[第三方声明](../extensions/becoder.oj-connect/ThirdPartyNotices.txt) |
| Beacon | 自有代码为 MIT；适配的 AI Elements、Captain Who 代码和样式为 Apache-2.0；LobeHub 服务图标为 MIT；Codicons OpenAI 图标为 CC-BY-4.0，Lucide 翻译图标为 ISC；依赖与语法资源各自保留许可 | [LICENSE](../extensions/becoder.beacon/LICENSE)、[UPSTREAM.md](../extensions/becoder.beacon/UPSTREAM.md)、[AI Elements](../extensions/becoder.beacon/licenses/ai-elements.txt)、[Captain Who](../extensions/becoder.beacon/licenses/captain-who.txt)、[LobeHub](../extensions/becoder.beacon/licenses/lobe-icons.txt)、[Codicons](../extensions/becoder.beacon/licenses/codicons.txt)、[Lucide](../extensions/becoder.beacon/licenses/lucide-languages.txt) |
| BeCoder NoteBook | 自有扩展为 GPL-3.0-or-later；复用的 Microsoft Notebook ANSI 工具为 MIT | [LICENSE](../extensions/becoder.notebook/LICENSE)、[Microsoft MIT](MIT-VSCode.txt)、[ANSI 源码](../extensions/notebook-renderers/src/ansi.ts) |
| Setup 扩展 | 原有代码保留 MIT；从 OJ Connect／CPH 抽取的共同源码准备为 GPL-3.0-or-later | [MIT LICENSE](../extensions/becoder.setup/LICENSE)、[NOTICE 与对应源码](../extensions/becoder.setup/NOTICE)、[GPL 全文](../LICENSE) |
| GCC Diagnostics | 自有代码为 MIT；GCC Unicode 显示宽度数据为 GPL-3.0-or-later | [MIT LICENSE](../extensions/becoder.gcc-diagnostics/LICENSE)、[数据 NOTICE](../extensions/becoder.gcc-diagnostics/NOTICE)、[GPL 全文](../LICENSE) |
| Webview 共享内容渲染与 hover helper | 自有共享代码及移植的 Markdown 渲染器为 MIT；Lucide 标题锚点为 ISC；它是共享源码，不是独立安装的扩展 | [共享 MIT](../extensions/becoder.shared/LICENSE)、[渲染器 MIT](../extensions/becoder.shared/content/LICENSE.luogu-markdown.txt)、[Lucide ISC](../extensions/becoder.shared/content/LICENSE.lucide.txt) |
| One Monokai | MIT，保留 Joshua Azemoh 版权 | [LICENSE](../extensions/becoder.one-monokai/LICENSE) |
| vscode-clangd | MIT；共同编译参数校验为 GPL-3.0-or-later，见 [NOTICE](../extensions/llvm-vs-code-extensions.vscode-clangd/NOTICE) 和 [共享源码](../extensions/becoder.shared/node/compilerConfiguration.ts)；扩展和 clangd 二进制是两个许可入口 | [扩展 LICENSE](../extensions/llvm-vs-code-extensions.vscode-clangd/LICENSE)；二进制见下表 |
| CodeSnap | MIT，保留 Adrien Pyke 版权；BeCoder 修改默认复制及结果通知，保存模式继续可用 | [LICENSE](../extensions/aadityanarayan.code-snap/LICENSE)、[修改说明](../extensions/aadityanarayan.code-snap/CHANGELOG.md)、[本仓库源码](../extensions/aadityanarayan.code-snap) |
| [BeCoder PDF 阅读器](../extensions/becoder.pdf/README.md) | Code - OSS 1.150.0 `pdf-preview`（MIT）；BeCoder 选区与页面文本桥接、`pdfjs-dist` 6.4.299（Apache-2.0）；CMaps、ICC、标准字体和 WASM 另附许可 | [Microsoft MIT](MIT-VSCode.txt)、[Apache-2.0](../extensions/becoder.pdf/LICENSE)、[第三方声明与随包资源许可](../extensions/becoder.pdf/ThirdPartyNotices.txt) |
| Better C++ Syntax | MIT，保留 Jeff Hykin 版权 | [语法许可](../extensions/cpp/better-cpp-syntax-license.txt) |
| Seti / Mermaid Markdown / 简体中文语言包 | Code - OSS MIT 与各扩展保留的第三方声明 | [Seti 声明](../extensions/theme-seti/ThirdPartyNotices.txt)、[Mermaid 声明](../extensions/mermaid-markdown-features/ThirdPartyNotices.txt)、[语言包 LICENSE](../extensions/MS-CEINTL.vscode-language-pack-zh-hans/LICENSE.md)、[语言包声明](../extensions/MS-CEINTL.vscode-language-pack-zh-hans/ThirdPartyNotices.txt) |

### BeCoder Dictionary（本地词库）

**仅在 BeCoder 有权授权的范围内，词典自编内容、改编、选编及适用的数据库权利采用 [CC BY-SA 4.0](https://creativecommons.org/licenses/by-sa/4.0/legalcode.en)。** 这不改变编辑器、Beacon 扩展或查词引擎的源码许可。Open English Wordnet 团队的 CC BY 4.0 声明、Princeton University 的 WordNet 3.1 原许可与免责条款、英文 Wiktionary 贡献者的署名和相应条款均单独保留。

- **在应用目录中查阅：** 从应用目录打开 `resources/app/extensions/becoder.beacon/dist/ThirdPartyNotices.txt`，搜索 `BeCoder Dictionary:`。此处列出版本、清单摘要、来源、修订和贡献历史链接、修改说明与四份原文。产品的 `resources/app/ThirdPartyNotices.txt` 仅作索引。
- **在源码中核对：** [来源与修改记录](../extensions/becoder.beacon/dictionary-src/sources.json)按 `licenseFiles` 引用[许可原文](../extensions/becoder.beacon/dictionary-src/licenses.json)。[批次记录](../extensions/becoder.beacon/dictionary-src/review.json)将入库决定与分发范围分开；`D9.2-r3` 已分别获准随 BeCoder 2.5.0、2.5.1、2.5.2、2.5.3 和 2.5.4 分发，不单独发布词库。[UApiPro 在线查询](../docs/beacon/review/2026-12-27-uapipro-dictionary-authorization.md)的返回内容不随包提供，也不适用本地数据许可。英文 Wikipedia 的数学条件义已补署名；`consecutive` 与 `transition` 的英美音标及其来源已从正式数据移除。详见[逐页台账](../docs/beacon/review/offline-dictionary-revisions.json)及[署名与分发条件](../docs/beacon/review/offline-dictionary-attribution.md)。

### 扩展声明的生成

Beacon 的 [build.mjs](../extensions/becoder.beacon/build.mjs) 根据实际捆绑依赖生成 `dist/ThirdPartyNotices.txt`；NoteBook 的 [build.mjs](../extensions/becoder.notebook/build.mjs) 生成 `dist/THIRD_PARTY_NOTICES.txt`。这些文件随构建生成，不应直接修改。OJ Connect 的完整依赖声明保留于其源码中的 [ThirdPartyNotices.txt](../extensions/becoder.oj-connect/ThirdPartyNotices.txt)，构建另生成真实依赖版本清单。使用共享 hover helper 的扩展还会随包提供 `dist/HoverLicense.txt`。

## 工具链与源码记录

| 内容 | 许可和来源入口 |
| --- | --- |
| clangd Windows 归档 | Apache-2.0 WITH LLVM-exception；版本、上游发行页、SHA-256 和归档内 `LICENSE.TXT` 位置见 [组件清单](../resources/oi-defaults/BUNDLED-COMPONENTS.json) |
| MSYS2 UCRT64 GCC 工具链 | 各包分别许可，包含 GPL、LGPL、GCC Runtime Library Exception、MIT、BSD、Zlib 等；精确表达式与包版本见 [ucrt64-packages.json](../resources/oi-defaults/toolchains/ucrt64-packages.json)，完整文本见 [ucrt64-licenses](../resources/oi-defaults/toolchains/ucrt64-licenses) |
| MSYS2 构建配方 | [ucrt64-sources/recipes](../resources/oi-defaults/toolchains/ucrt64-sources/recipes) 保留固定提交的 PKGBUILD、补丁和辅助文件；提交与摘要在 [包清单](../resources/oi-defaults/toolchains/ucrt64-packages.json) 的 `recipes` 中 |
| BeCoder 工具链装配 | [assemble-becoder-ucrt64.ps1](../build/win32/assemble-becoder-ucrt64.ps1) 与 [becoder-debugger.h](../resources/oi-defaults/toolchains/becoder-debugger.h) 记录本地装配和附加头文件；PCH 与 DLL 复制项见包清单的 `unownedArchiveEntries` |

包清单的 `licenseFieldSemantics` 说明许可字段保留 MSYS2 原始元数据，不应为了形式统一改写。工具链归档是 Git LFS 管理的发布资源，许可索引不会替代、解压或重建它们。

`recipes` 保留的是构建配方，不是全部上游源码归档的镜像。查找相应源码时，以包清单固定的 recipe 提交及其中的 `source`、校验值和补丁为依据；BeCoder 修改的扩展源码在本仓库对应 `extensions/` 路径中。发布具体二进制时，还需要将发布版本/提交与这些源码记录对应；本文档清理本身不构成新的发布或源码可获取性验证。

## 保留与更新原则

新增或更新实际随包组件时，同步记录版本、固定来源、修改情况、版权、完整许可证和必要的源码入口。保留原始版权、NOTICE、许可证全文及相应源码记录；不能用本页摘要替换它们。仅作设计参考而未复制代码或资产的项目，应在来源记录中说明参考性质，不能误报为随包依赖。
