<div align="center">

<img src="src/vs/workbench/browser/media/becoder-icon.png" width="200" height="200" alt="BeCoder 标志" />

# BeCoder

面向 OI / ICPC 与日常 C/C++ 练习的 Windows 竞赛编程环境。

**简体中文** · [English](README.en.md)

[下载安装](https://github.com/Bc408/BeCoder-IDE/releases) · [使用指南](docs/getting-started.md) · [文档](docs/README.md) · [反馈问题](https://github.com/Bc408/BeCoder-IDE/issues)

</div>

BeCoder 将看题、写代码、本地样例测试、交题和查看评测结果整合在一个编辑环境中。安装后即可编写和运行 C/C++；OJ Connect 连接五个常用 OJ，可选的 AI 助手 Beacon 能讲解题目、分析代码，也能在对话中帮你整理笔记内容。

## 主要功能

| 能力 | 说明 |
| --- | --- |
| 开箱即用 | 内置 GCC 16.2.0 与 clangd，本地默认 C17 / C++20，提供当前程序的补全、签名、符号导航、格式化与 GCC 错误诊断 |
| 编译与运行 | Run / Run With Input、独立 BC 面板与原生终端；同目录 `input` 文件可作为程序输入 |
| OJ Connect | 接入洛谷、AtCoder、Codeforces、牛客 ACM 和蓝桥公开练习；围绕当前源码看题、选择本站编译器、主动提交并跟踪本次评测 |
| 题面翻译 | 新配置默认使用免密钥的微软翻译，也可选择已配置的大模型；保留原文、公式和代码，支持取消与重新翻译 |
| 本地样例测试 | 题面显式关联同一源码的 CPH 样例；也可从浏览器导入更多题源，编辑样例、批量运行并对比输出 |
| 主页与浏览器 | 从主页搜索、打开 OJ 或新建 C/C++ 文件和笔记；网站登录、题面与源码在同一工作台切换 |
| 阅读与笔记 | [离线 PDF 阅读](extensions/becoder.pdf/README.md)（缩略图、目录与全文搜索）、Markdown / Mermaid，以及可运行 C/C++ 程序块的 BeCoder Notebook |
| 代码截图 | CodeSnap 摄像头默认复制 PNG 图片到系统剪贴板，成功后通知；也可设置为选择位置保存 |
| Beacon | 接入 DeepSeek、阿里云百炼、月之暗面、Ollama 与自定义 Responses 服务，支持流式回答、公式、图片输入和可控的文件访问与联网 |
| 熟悉的编辑体验 | 简体中文 / 英文、One Monokai、Modern UI 与紧凑布局；通过 Open VSX 或本地 VSIX 安装扩展 |

Beacon 需要自行配置模型服务；模型与网络能力取决于服务商。编辑、编译和样例测试无需配置 AI。Beacon 当前能力见[扩展说明](extensions/becoder.beacon/README.md)，安装与核心编程流程见[使用指南](docs/getting-started.md)。

## 安装与首次运行

支持 **64 位 Windows 10 及以上版本**。从 [GitHub Releases](https://github.com/Bc408/BeCoder-IDE/releases) 下载 Setup，选择应用版或 Portable 版。两种模式均包含编译器与语言服务，安装时均请求管理员权限。

**升级前请备份您的配置文件。** 确认覆盖安装后，Setup 会删除该目录中的所有文件，包括 `data` 和 `coding`。

1. 选择专用安装目录：仅使用 ASCII 字符，路径不超过 70 个字符，不能直接使用磁盘根目录。
2. 首次启动后，打开随附的 `coding/helloCoder.cpp`，点击编辑器右上角的运行按钮，查看程序输出。
3. 为自己的源码打开一个独立文件夹，并在确认可信后信任该工作区。建议将源码、题目和笔记保存在安装目录之外，便于长期保存与备份。

应用版提供开始菜单入口和 Windows 卸载器；Portable 版适合保留多份独立环境或整体携带。完整安装步骤见[使用指南](docs/getting-started.md)。

## 基础用法

### Run：编译与运行

打开 C/C++ 源码，点击右上角运行按钮，或按 **F5**。BeCoder 保存当前源码，用随包 GCC 编译，并在下方 **BC** 面板运行；需要输入时，直接在面板中输入。

如果要反复使用同一份输入，在源码所在目录新建名称严格为 `input`、不带扩展名的普通文件，填入测试数据，再展开运行按钮右侧菜单，选择 **Run With Input（使用输入文件运行）**，或按 **Shift+F5**。此时文件内容作为标准输入传给程序。

![BeCoder 中文界面：在 BC 面板中输入 20 30，程序输出 50 并运行完成](resources/readme/zh-cn/run.png)

*在编辑器中编写程序，在 BC 面板中输入数据、查看编译信息与程序输出。*

BC 是专用运行面板；需要执行系统命令时，打开独立的原生终端。编译错误和程序输出都是定位问题的线索，可结合测试数据逐步检查自己的实现。

### 获取题目：让题面与源码一起打开

1. 打开并信任自己的竞赛文件夹，从首页或 OJ Connect 侧栏进入支持的 OJ，打开题目页面。
2. 点击内置浏览器工具栏的 **获取题目**。BeCoder 按站点／比赛规则新建 `.cpp`，或复用目标目录中已有的对应源码，同时打开独立题面。
3. 在源码旁阅读题目并编写解答。默认源码在左、题面在右；已有源码也可按 **Ctrl+Alt+P** 打开题面。

![BeCoder 中文界面：洛谷 P1001 题面与对应 C++ 源码并排显示](resources/readme/zh-cn/get-problem.png)

*获取题目后，源码与题面在同一窗口并排显示。*

获取题目不会自动导入 CPH 样例。题面语言栏可以选择原文或译文；新配置默认使用免密钥的微软翻译，也可在 Beacon 设置中另选已配置的模型。各站题型、登录及提交范围见 [OJ Connect 说明](extensions/becoder.oj-connect/README.md)。

### CPH：导入样例、测试与比较输出

1. 在题面点击 **CPH 图标**，把样例关联到这份源码；也可从浏览器取题按钮右侧菜单选择 **导入 CPH**。
2. 按 **Ctrl+Alt+B** 运行样例，按 **Ctrl+Alt+D** 聚焦评测器。
3. 查看各样例的结果，展开输入、期望输出和实际输出进行比较。可以编辑或添加自己的测试数据，再次运行以检查边界情形。

![BeCoder 中文界面：CPH 的 1 个样例全部通过，展开显示输入、预期输出与实际输出](resources/readme/zh-cn/cph.png)

*在 CPH 中运行样例，并对照输入、期望输出与实际输出。*

本地样例通过不等于官网评测通过。浏览器能为 CPH 导入更多题源的样例，但只有 OJ Connect 接入的五站支持直接交题。

### OJ Connect：提交与查看评测

在内置浏览器登录官网，在题面选择本站编译器。聚焦源码按 **Ctrl+Alt+S**，或点击题面的提交图标，提交当前编辑稿（含未保存的修改）。

提交后可以继续输入。评测页自动更新，不会抢走输入焦点；如果你已切换文件或页面，结果会在后台标签中更新。若无法确认官网是否收到代码，请先核对原提交，不要重复发送。

### PDF：查找题目与切换章节

打开本地 PDF，按 **Ctrl+F** 在侧栏搜索正文，点击匹配项定位原文。按 **Ctrl+G** 跳页；有书签的文档还可按 **Ctrl+Shift+O** 选择章节，或点击编辑器顶部的章节路径跳转。纯扫描图片不支持文字检索。

### Notebook：把思路、程序和实验放在一起

从首页新建 **BeCoder Notebook**，也可通过 C/C++ 编辑器右上角的关联笔记入口，为当前源码创建笔记。

1. 使用 Markdown 单元记录题意理解、推导和复盘。
2. 添加 C/C++ 程序块，在其下方添加 **input 单元**并填入测试数据。
3. 点击 input 的运行按钮，运行它上方最近的 C/C++ 程序块，在笔记中查看输出，保存为 `.bcnb` 文件。

![BeCoder 中文界面：Notebook 中的说明、带行号的独立程序块、输入与运行输出](resources/readme/zh-cn/notebook.png)

*同一份笔记包含文字说明、带行号的程序块、测试输入和实际运行输出。*

每个程序块都是独立程序，不共享相邻块的变量或声明。Notebook 可以独立使用；从源码创建的关联笔记与原源码在创建后分别编辑。更多用法见 [Notebook 说明](extensions/becoder.notebook/README.md)。

### Beacon：围绕自己的尝试讨论问题

点击编辑器右上角的 **Beacon** 打开助手。使用聊天、追问或报错分析前，请在设置中配置模型服务并选择聊天模型。默认的微软翻译和在线查词无需配置聊天模型。本地编程、样例测试和 Notebook 也不依赖 AI 服务。

选中文字后，右键菜单会根据[选区位置](docs/getting-started.md#划词与整题翻译)提供以下操作。

- **询问 Beacon** 把所选片段加入主聊天草稿，供你检查、移除或补充问题后发送。可用于代码、Markdown 源文、Notebook 单元格编辑区、主聊天已完成的回答，以及引用追问标签中的引用原文和已完成的回答。
- **引用追问** 在辅助窗口新开临时标签，写好问题再发送。适用于内置浏览器网页、PDF、OJ Connect 题面、Markdown 预览、Notebook 渲染内容与输出、Beacon 已完成的回答和辅助窗口中可引用的正文。后续追问留在同一标签。
- **划词翻译** 在上述位置均可使用，点击菜单项后立即开始。短语和句子使用已选翻译服务。选择单个英文词时，BeCoder 同时查询[本地竞赛释义](docs/beacon/offline-dictionary.md)和 [UApiPro 在线通用释义](https://uapis.cn/docs/getting-started/privacy-policy)，优先展示竞赛释义。

在线查词只发送查询词，不附带上下文。未满 14 周岁请勿使用在线词典。默认使用访客额度，也可在 **Beacon → 设置 → 翻译** 保存个人 API 密钥。只有两边都明确未收录时，才自动翻译原选词。查询失败时可手动选择 **使用普通翻译**。在线释义仅供阅读，不随追问发送，也不能从词卡直接引用或再次翻译。

在可唯一定位的 BeCoder GCC 错误上悬停，点击 **Beacon 报错分析** 会将该诊断和当前文件的完整内容（含未保存修改）交给聊天模型。

翻译、引用追问和报错分析共用工作台内的辅助窗口，内容不写入主聊天历史。最小化保留任务，关闭窗口会关闭全部标签并取消请求。选择 **重新回答** 后，新回答开始输出正文时才会替换原回答及其后的对话。输入框里的草稿会保留。

在主聊天中，你可以围绕当前题目、可见源码或笔记提问。

> 我已经写出了这个解法，但有一组数据不符合预期。请先帮我检查边界条件，给我提示，暂时不要直接给出完整代码。

![BeCoder 中文界面：Beacon 读取当前 A+B 源码并解释输入、输出与边界情形](resources/readme/zh-cn/beacon.png)

*结合自己的源码讨论边界条件、输出和修改思路。*

把问题、自己的判断和已经尝试过的方法说清楚，更便于围绕具体困难展开讨论。模型回答仍需核对；代码修改后，由自己再次运行、比较输出并确认理解。当前能力和工作区／模式说明见 [Beacon 使用说明](extensions/becoder.beacon/README.md)。

## 常用设置

在 **设置 → 扩展 → BeCoder IDE 功能** 统一管理 Runner、CPH、Notebook、GCC 检查与 clangd 的个人编译设置。默认 C17／C++20，C、C++ 参数均为 `-O2`、`-Wall`、`-DDEBUG`，可以修改或清空。

“获取题目”和“导入 CPH”共用个人源码模板，默认关闭；开启后在设置 JSON 的 `becoder.template.body` 中编辑原生 snippet。仅对本次新建的文件应用模板，复用已有源码时保留代码与未保存修改。目录规则、阅读侧和模板详情见[使用指南](docs/getting-started.md)。

编辑与导航围绕当前独立源码或 Notebook 当前程序块工作，引用与自动编辑仅限当前真实文档；实际包含的头文件可以导航查看。能力范围见 [C/C++ 智能服务](extensions/llvm-vs-code-extensions.vscode-clangd/README.md)。

## 数据、更新与卸载

应用设置、扩展、缓存和工具链位于安装目录的 `data`，与系统 Visual Studio Code 独立。自己的工作区、`.beaconWork` 会话和 `.notebook` 关联笔记请分别做好备份。

确认覆盖安装后，Setup 会完整删除并替换已有安装目录。除了配置文件，还请备份目录中需要保留的源码、笔记等资料；安装目录之外的工作区不在替换范围内。新版本通过 GitHub Releases 获取，由你主动运行 Setup 安装。

- **应用版：** 从 Windows 的应用卸载入口卸载。卸载会删除程序管理的文件与整个 `data` 目录，并移除安装登记及相应快捷方式；自行添加且不在 `data` 中的文件可能保留。
- **Portable 版：** 关闭 BeCoder 后删除完整安装目录；若安装时创建过桌面快捷方式，也需手动删除。

安装目录外的源码、`.beaconWork` 与 `.notebook` 不随上述卸载删除。完整范围见[安装、数据与卸载](docs/getting-started.md)。

## 开发初衷

开发 BeCoder 的初衷，是降低算法竞赛入门时的准备成本，让写题与学习的过程更舒适。

下载编译器、配置运行环境、安装 VS Code 插件和浏览器插件，往往占用不少学习之外的时间。BeCoder 尽量做好这些准备，让初学者更容易开始，也为长期学习编程、算法与数据结构、参与算法竞赛的人提供一套方便、顺手的工具。

BeCoder 基于 Code - OSS 开发，项目中的开发与修改全部由 Codex 完成。我没有亲自阅读或编写这些代码。我希望借助 AI 开发工具，再让工具服务于学生的学习；也希望学生面对 AI 带来的变化时，仍能保有学习计算机基础的热情，找到自己的方向。在 AI 能够完成越来越多工作的今天，学习编程、理解算法与数据结构、培养独立分析和调试的能力，仍然值得认真对待。

## 文档与开发

- [使用指南](docs/getting-started.md)：安装、题目导入、运行、布局和数据管理。
- [开发指南](docs/development.md)：依赖、源码检查、构建与贡献。
- [发行与安装维护](docs/distribution.md)：安装、数据与发行规则；历次交付见[维护记录](docs/maintenance-history.md)。
- [Beacon 需求与架构](docs/beacon/README.md)：完整能力需求、现行工具合同、底层架构与实现／验证状态；后续目标不等于已交付。
- [产品方向](VISION.md)：体验目标、模块职责与长期边界。
- [文档目录](docs/README.md)：功能说明、正式需求与当前实现状态。
- [问题反馈](https://github.com/Bc408/BeCoder-IDE/issues) · [安全问题](SECURITY.md)。

BeCoder 基于 **Code - OSS 1.150.0**，桌面运行时为 **Electron 43.10.1**，应用数据与系统 Visual Studio Code 独立。

## 致谢与许可

BeCoder 的许多核心体验建立在开源作者的工作之上。特别感谢以下项目的作者与贡献者：

| 项目 | 作者 / 团队 | 对 BeCoder 的帮助 |
| --- | --- | --- |
| [Competitive Programming Helper（CPH）](https://github.com/agrawal-d/cph) | Divyanshu Agrawal 及贡献者 | 样例管理、评测交互与输出对比的基础 |
| [Competitive Companion](https://github.com/jmerle/competitive-companion) | Jasper van Merle 及贡献者 | 支持多个 OJ 的题目与样例解析器 |
| [vscode-luogu](https://github.com/yltx/vscode-luogu) | 引领天下（yltx）及贡献者 | OJ Connect 复用的题面、提交控件与评测界面，以及洛谷交互实现的基础 |
| [C/C++ Compile Run](https://github.com/danielpinto8zz6/c-cpp-compile-run) | Daniel Pinto 及贡献者 | BeCoder Runner 编译与运行流程的上游基础 |
| [CodeSnap](https://github.com/kufii/CodeSnap) | Adrien Pyke（adpyke）及贡献者 | 代码截图与分享功能 |
| [One Monokai Theme](https://github.com/azemoh/vscode-one-monokai) | Joshua Azemoh 及贡献者 | BeCoder One Monokai 配色与语法视觉主题的基础 |
| [Code - OSS PDF Preview](https://github.com/microsoft/vscode/tree/1.150.0/extensions/pdf-preview) / [PDF.js](https://github.com/mozilla/pdf.js) | Microsoft、Mozilla 及贡献者 | BeCoder PDF 阅读器的预览与离线渲染基础 |

特别感谢 [KevinHuangIsLearning](https://github.com/KevinHuangIsLearning) 及 [ShortestPath IDE](https://github.com/KevinHuangIsLearning/shortestpath-ide) 的贡献者。该项目将竞赛编程工作流整合进 Code - OSS 的探索，为 BeCoder 的产品方向与使用体验带来了启发。

同时感谢 [Code - OSS](https://github.com/microsoft/vscode)、[Electron](https://github.com/electron/electron)、[GCC](https://gcc.gnu.org/)、[clangd](https://clangd.llvm.org/) 及其他内置组件的作者与维护者。完整来源与许可证见[许可索引](licenses/README.md)和[内置组件清单](resources/oi-defaults/BUNDLED-COMPONENTS.json)。

BeCoder 主产品使用 [GPL-3.0-or-later](LICENSE)。继承的 Code - OSS 代码与内置第三方组件保留各自许可，详见 [ThirdPartyNotices.txt](ThirdPartyNotices.txt)；品牌标识不代表相关服务商对 BeCoder 的背书。
