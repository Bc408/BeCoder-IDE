# 发行与安装维护

[文档目录](README.md) · [开发指南](development.md) · [使用指南](getting-started.md)

本文维护当前安装与载荷约束，取代已完成的安装器、gch 和包体积专项执行记录。具体实现以 [Inno Setup 脚本](../build/win32/becoder.iss)、[工具链组装](../build/lib/becoderToolchain.ts)及直接验证器为依据；本文不是一次新构建、安装或运行验收的证明。

## 2.3.0 安装体验基线

2026-12-03，负责人已人工验收最终 `2.3.0` 安装包，先将 `555e1dab` 提交并推送到 `BeCoder_Perf`，随后明确授权正式同步到 `main`。本次发布记录保留 `Bc408` 为主作者，添加 Codex 共同署名，两个分支保持同一优化基线。专项 7＋6 补齐离线许可与第三方声明，统一安装器品牌和协议正文排版；初始界面语言跟随 Setup 选择，并修复启动写入 `argv.json` 导致语言无法切换的 P1。安装模式页底部的重复说明已按负责人要求中英文移除，实际权限和快捷方式规则保持。本轮明确不进行载荷裁剪。

源码、stage、包、最终英文隔离安装与负责人验收的精确边界，以及最终 Setup 大小和 SHA-256 见[专项 7＋6 结项记录](special-76-installation-payload-2026-12-02.md)。本次云端同步指分支提交，不创建版本标签或 GitHub Release，也不触发云端重建。

## v2.2.1 Get Problem 修复

2026-12-01，负责人授权将当前修正正式提交并同步 `main`／`Beacon_Persona`，执行云端独立构建、测试及 Setup 验证，成功后重新发布 `v2.2.1`，并已删除旧标签和 Release。正式资产由 `Release BeCoder Setup` 手动工作流从精确 main 提交生成，不上传本地 stage 充当云端构建。最终发行提交、工作流与资产以 [v2.2.1 Release](https://github.com/Bc408/BeCoder-IDE/releases/tag/v2.2.1) 为准；本条授权记录不预先宣称云端检查或运行验收通过。

本轮保留版本 `2.2.1`。Get 使用原网页会话并与 CPH 测试独立；当前目录下唯一同名 `.c/.cpp/.cc/.cxx` 直接复用，不追踪移动的源码。浏览器 Import to CPH 无匹配时沿用模板新建 `.cpp`，有匹配且无 CPH 数据时直接导入，有数据时询问替换样例。会话取消持续覆盖读取、文件及布局等待；失效请求不再继续聚焦。另修复微软翻译首次激活等待、首次打开 Explorer 注册与 CodeSnap 首次内容就绪。原未保存稿、样例保护、站点登录要求与单次提交边界保持。

同日深度审查后的源码回归为 OJ 326 项、CPH 159 项、原生会话 72 项、工作台组合 141 项及构建规则 295 项通过；CPH 另有 1 项依赖用户生成 PCH 缓存的条件跳过。类型、扩展编译、ESLint 与分层检查通过。北京时间 10:39:51 完成包含上述修正的本地 stage；该结果与后续云端 Setup、真实网站及负责人运行验收分别成立。

同日较早，负责人反馈 2.2.1 仍有 P1：Get Problem 要求持久会话导致拿题失败，并告知已移除该 Release。当时按[已确认方案](superpowers/specs/2026-12-01-oj-connect-workflow-correction-design.md)只修正源码并构建 stage；上方记录后续新增的正式发布授权。下文保留上一轮修复及云流程的历史记录，不作为当前构建或使用验收证据。

2026-11-30，针对 v2.2.0 在 Windows 上点击 **获取题目（Get Problem）** 时误报“原源码已不可用”的 P1 问题发布补丁候选。浏览器导入使用 Node 文件 URL，编辑器使用 VS Code URI 编码，同一文件的盘符大小写与冒号转义不同；题面页在打开前直接比较两个字符串，导致正常源码被拒绝。

题面入口现统一 URI 表示，并将同一规范值用于源码校验、面板身份、布局和 CPH 回调。保留不同源码拒绝、关闭／替换／重命名保护、未保存修改及导入取消边界。Get 与源码快捷键重开同题复用面板，题面导入 CPH 继续使用原绑定源码。

修复先由真实导入控制器、源码存储和题面入口复现，再通过回归；覆盖 Windows 盘符编码、中文／空格／`%`／`#` 路径、平铺／比赛目录、重复打开和不同源码拒绝。291 项 OJ Connect 回归、共享内容检查、类型／lint／hygiene、内置扩展编译及含修复的本地 stage 已通过。该 stage 仍为 2.2.0 版本号加修复，不作为最终 2.2.1 安装包；未新增 GUI 或真实网站验收。

负责人已授权提交、同步和正式云端发布。v2.2.1 沿用独立 Windows runner 的源码／stage／包／Setup 验证，在正式工作流增加 OJ Connect 全套回归，验证成功后才创建新标签并上传 Setup。v2.2.0 的标签和资产保留；最终提交、运行结果与安装包以 [v2.2.1 Release](https://github.com/Bc408/BeCoder-IDE/releases/tag/v2.2.1) 为准。

正式云流程首轮 `46426831366` 在新增 OJ 全套回归中发现源码存储的第二处路径误判：Windows 临时目录使用 8.3 短名，原生真实路径展开长名后被当作越界。首轮未构建或发布安装包。源码存储改为以同一种原生表示比较目标目录与文件，返回时保留已选目录拼写及实际文件名大小写；原有链接、父目录与文件身份检查继续保留，新增路径展开回归。后续必须以包含此修复的新提交重新执行正式云流程。

## v2.2.0 构建与交付

版本变化、许可核对与各轮验证边界见 [2.2.0 发布准备快照](release-2.2.0-readiness-2026-11-30.md)。准备阶段基线 `ffd5c358f8f10d35aa0ef268f73dc183c19f6d22` 已完成云端独立构建、包及 Setup 检查，运行号为 `46379050885`，该次未发布产物或 Release。后续本地 stage 包含 CodeSnap 默认复制和结果通知，但不包含本轮文档、清单与检查修正；不能作为最终完整候选的发行证据。

负责人已授权走云端正式发布路径：最终提交同步 `main` 后，以完整提交号触发 `Release BeCoder Setup`，从干净 runner 构建、验证并在成功后发布 [v2.2.0 Release](https://github.com/Bc408/BeCoder-IDE/releases/tag/v2.2.0)。实际发行提交、安装包与发布状态以该页面和对应工作流结果为准。

以下按各轮执行时点保留历史：2026-11-30 的 [OJ Connect、翻译及 Beacon 发布前审查](release-2.2.0-review-2026-11-30.md)包含源码修复、死代码清理和本地中间产物清单；[第二轮审查](release-2.2.0-review-round2-2026-11-30.md)继续闭环跨窗口导入门禁与文件过滤问题。两轮审查自身未构建新 stage／Setup 或正式发布；后续构建见上方当前记录。

2026-11-27，负责人确认将应用源码版本更新为`2.2.0`，本轮接入已审定的Beacon上下文提示词：旧观察与新活动、共享队列及latest、Notebook输入配对、Runner／CPH编译稿来源、CPH配置路径与长文本截断取舍。提示内部版本为`2026-11-27.1`，具体接入和验证见[记录](beacon/review/2026-11-27-product-context-prompts-installed.md)。

以上产品上下文提示接入阶段只进行离线工程验证和源码提交／推送。后续Beacon_Persona分支已接入审定人格提示`2026-11-27.2`和Responses容量误判修复，负责人授权从该工作树构建全新2.2.0 Setup。客户端类型检查、OI扩展编译、stage、完整包及管理员隔离Setup验证均通过；产物、哈希和验证边界见[交付记录](beacon/implementation-status.md#2026-11-27-220-setup交付)。本轮未调用真实模型、启动产品GUI或取得相关体验验收；源码分支推送不等于GitHub Release发布。

## v2.1.1 发行范围（历史）

- `feat(oj-connect)`：新增默认关闭的 ACM 模式。开启后隐藏题目难度、标签和逐测试点评测详情，保留整体评测状态和源码入口。已打开的 OJ Connect 页面会随个人设置即时更新。完整显示规则见 [OJ Connect 使用说明](../extensions/becoder.oj-connect/README.md)。
- `fix(workbench)`：编辑器布局菜单在菜单项变化时复用已有监听器，避免刷新时反复重建菜单。
- `fix(browser)`：保留网站从空白新标签发起的后续导航，使比赛题目能够在新标签中打开并保留原比赛页。

发行资产为 Windows x64 的 `BeCoderSetup-x64-2.1.1.exe`。实际发布与资产记录见 `v2.1.1` Release。

## v2.1.0 交付状态

2026-11-20，OJ Connect 五站、内置浏览器与统一主页的维护修复已完成，源码检查、stage、完整包及管理员 Setup 验证均通过，负责人已确认本次 2.1.0 Setup 验收通过。沿用五站核心闭环及各站现有题型、C/C++ 范围；不将未逐项验证的异常或语言组合描述为已实测。确切安装包、哈希与证据见 [交付记录](oj-connect/release-2.1.0-regression.md)，修复与性能分别见[审查](oj-connect/release-2.1.0-review.md)和[测量](oj-connect/release-2.1.0-performance.md)。正式 Release 尚未发布，版本交付不自动授权 Git 或 Release 发布。

Setup 只接受未运行的发行 stage。构建前的只读纯净检查拒绝额外根文件、运行配置、浏览器会话/缓存、用户扩展及非初始源码；不替用户删除这些内容。已运行的开发 stage 应保全后重新构建，GUI 检查使用独立数据目录。OJ 的语法、字体、worker/WASM、站点标识和完整声明必须随包；最终源文件集合及字节与 stage 对账。

## v2.0.0 范围决策（历史）

负责人于 2026-10-23 确认：v2.0.0 交付当时已实现能力；已确认但尚未实现的需求作为后续版本开发事项保留，不作为该轮补功能的前置条件。当时后续版本号和排期另定，当前产品使用与发行说明见[文档目录](README.md)。

该轮范围确认不代表缺陷、数据/权限边界、源码与包/Setup 检查或实际体验验收自动通过，也不自动授权修改版本、构建、Git 发布或云端工作流；后续版本同样分别记录这些证据。

## 安装模式与数据所有权

交互式 Setup 先展示同次发行 stage 的 `resources/app/LICENSE` 完整英文原文，接受后再进入模式、目录及桌面快捷方式页面。主产品采用 GPL-3.0-or-later；独立组件保留各自许可。安装器内的只读第三方声明窗口离线读取同次载荷的 `ThirdPartyNotices.txt`；关闭或后退保留本次向导选择，不持久化许可接受状态。该声明只是入口，不包含全部许可全文；安装后另见 `resources/app/licenses/README.md` 及索引列出的组件本地文本。主许可和根声明为必需编译输入，缺失即失败。静默流程不新增许可参数。

同一 Windows x64 Setup 提供两种模式，均在启动时申请管理员权限：

| 模式 | 系统集成 | 多份安装 |
| --- | --- | --- |
| 原生应用版（默认） | 固定 AppId、机器级卸载登记、Inno 管理的公共开始菜单 `BeCoder.lnk` 及卸载器 | 每台电脑一份；更换目录前先卸载，原登记目录可明确同意后完整覆盖 |
| 完全 Portable 版 | 不登记卸载器或公共开始菜单，不写入安装状态注册表 | 可有多份独立副本；不能覆盖已登记的原生安装目录 |

两种模式均保留默认勾选、可取消的当前用户桌面快捷方式任务。开始菜单由 Inno 的 `[Icons]` 直接维护，不使用独立快捷方式 helper 或延迟提权。没有旧安装快照、旧快捷方式或用户级登记的自动迁移。

程序、设置、扩展、缓存和工具链位于安装目录及其 `data` 内；应整体移动。原生安装手动移动后，Windows 卸载登记不会自动更新。两种模式均不修改 PATH，不注册文件关联、协议、服务或开机任务。

两种模式均在安装完成时将 Setup 最终选择的语言写入本安装的 `data/argv.json`，供首次启动使用；后续语言切换沿用应用内设置。协议页只调整显示副本的段落换行，随包 `LICENSE` 保持原字节。

安装路径须为专用目录，规范化后的路径仅含 ASCII，长度最多 70 字符，不能直接使用磁盘根或经重解析点重定向的路径。非空目录必须具有有效的 BeCoder 所有权标记，不能仅凭目录名认定为可覆盖安装。

覆盖安装先要求明确的数据丢失同意，交互式确认默认拒绝，再删除整个旧安装目录，包括 `data`、`coding`、设置、扩展、历史记录及用户自行放入的源码和学习资料；继续前应备份整个目录，配置导出不能代替完整备份。只有安装目录外的工作区不受此次替换影响。静默覆盖必须显式传入 `/BECODERALLOWDATALOSS=1`，阻断提示同样说明完整删除与备份；静默 Portable 选择为 `/BECODERPORTABLE=1`。这是数据破坏授权参数，不作为日常重装建议。删除不完整时停止，不继续混装。

原生卸载删除 Setup 安装的文件、整个 `data`、所有权标记、卸载登记和所创建的快捷方式；用户自行加入且位于 `data` 外的文件可能保留。Portable 无卸载器，关闭应用后由用户删除整目录，桌面快捷方式需另行处理。安装目录外的工作区、`.beaconWork` 和 `.notebook` 不属于安装清理范围。

## 载荷约束

- GCC、clangd、必要头文件、运行库、功能资源与许可证支持离线使用。源码中的工具链归档是 Git LFS 发行资产，不能用本机解压目录替换。
- gch 属于用户可主动生成的缓存，不随包携带或在构建时生成，不参与安装健康必需项；保留原始万能头及 debugger.h。配置、生成生命周期及验证要求统一见 [Runner 编译配置](../extensions/danielpinto8zz6.c-cpp-compile-run/docs/COMPILER_SETUP.md)。
- Windows x64 只过滤已审查的 `7zip-bin` 非目标平台文件，不卸载整个包、不按构建宿主猜目标、不扩大为通用平台清理。未知文件和其他 target 保守保留；版本或清单变化需重新审查。
- 精确清单由 [sevenZip.ts](../build/lib/sevenZip.ts) 维护。保留 `index.js`、`package.json`、`LICENSE.txt`、`7x.sh`、`win/x64/7za.exe` 的原字节和 ASAR packed 布局，并校验目标可执行文件为 AMD64。
- node-pty 原生符号及共享 TypeScript 仍保留，不以当前未发现静态消费者作为删除许可。进一步裁剪共享 TypeScript 前，应在隔离环境建立 manifest/lock/实际依赖一致的基线，并验证 JSON、工作台和实际扩展入口；旧包探针不能代表新输入。
- Setup 使用 `lzma2/ultra64` 与 solid compression。不承诺固定下载体积或加速倍数；压缩调优须在同载荷下独立比较，不能与删文件收益混算。

## 构建与验证入口

完整发行任务使用以下真实入口，执行前按 [AGENTS.md](../AGENTS.md) 核对范围、依赖、输入及命令：

1. `npm run typecheck-client`、`npm run compile-oi-extensions`，再执行 `npm run gulp vscode-win32-x64-min`。
2. 对该次 staged 应用运行 [verify-becoder-package.ps1](../build/azure-pipelines/win32/verify-becoder-package.ps1)，参数包含 `-PackagePath` 和 `-IncludeCompiler $true`。
3. `npm run gulp -- vscode-win32-x64-becoder-setup` 构建 `.build/win32-x64/becoder-setup/BeCoderSetup-x64-<版本>.exe`。
4. 对该次 Setup 运行 [verify-becoder-setup.ps1](../build/azure-pipelines/win32/verify-becoder-setup.ps1)，明确传入 `-SetupPath` 与 `-StagedPackagePath`。

仅请求构建时不自动扩展到以上全部步骤。直接验证器会检查各自范围，成功不代表 GUI、真实模型、账号或项目负责人验收；最终 Setup 交由负责人接受，未授权不启动日常安装。涉及安装、删除、替换或路径规则的改动，按[文件系统安全审查](../.agents/skills/develop-becoder/references/filesystem-safety-review.md)核对所有权及越界保护。

载荷裁剪的验证需比较实际路径与内容，只允许批准项变化；7zip 应由打包 Electron 使用包内 loader 和 helper 完成压缩/解压回环，不能借系统工具或开发依赖补齐。安装器改动需覆盖新建、明确同意覆盖、外来目录、路径/重解析点保护、两种模式、快捷方式、登记及卸载的数据边界。无界面检查不替代目标机或 ARM64 x64 仿真的实际运行证据。

发布工作流 [release.yml](../.github/workflows/release.yml)仅手动触发；构建工作流 [build-windows.yml](../.github/workflows/build-windows.yml)也是手动入口。发布条件、负责人授权及稳定版本标签规则统一由 [develop-becoder](../.agents/skills/develop-becoder/SKILL.md)维护，更新 main 或创建标签不会自动授权云端重建。

两个云工作流的原生绑定补建命令从 [.npmrc](../.npmrc) 读取 Electron 目标版本，并通过 `exec.ps1` 传播各验证与原生命令的失败；当前版本为 `43.7.3`。已完成的云端独立构建只对应上述固定基线，不包含后续未提交修改，也不替代运行验收。
