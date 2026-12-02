# 专项 7＋6：安装体验与发行载荷记录

日期：2026-12-02；最终收敛：2026-12-03。状态：负责人已人工验收最终 2.3.0 安装包，`555e1dab` 已正式提交并推送 `BeCoder_Perf`；随后授权正式同步 `main`，两个分支保持同一优化基线。发布记录保留 `Bc408` 为主作者，添加 Codex 共同署名。专项 7＋6 结项，不进行载荷裁剪。

[设计](superpowers/specs/2026-12-02-installation-experience-release-payload-design.md) · [实施计划](superpowers/plans/2026-12-02-installation-experience-release-payload.md) · [发行维护](distribution.md)

## 2.3.0 最终收敛与验收

负责人在初始方案后明确要求更新到 `2.3.0`、不进行裁剪，并补充安装语言、协议排版及品牌细节。最终行为如下：

- 标准许可页沿用原生接受控件；仅重排显示副本的段落换行，使用正文可用宽度，随包 GPL 原文字节不变。第三方声明仍在安装器内离线只读展示。
- 安装器标题区与结束页左侧使用 BeCoder 图标，提供七档缩放资源。中英文安装模式页均移除底部关于管理员权限和桌面快捷方式的重复说明；实际权限与快捷方式规则保持。
- Native 与 Portable 均在安装完成时将 Setup 最终选择的语言保存到本安装的 `data/argv.json`，首次界面语言跟随该选择，后续继续通过应用设置切换。
- 修复首次启动写入崩溃报告配置时截断紧凑 JSON、后续贪婪替换影响相邻字段的 P1。改用现有 JSONC 编辑能力，保留语言、其他字段、注释和换行；不增加损坏配置自动修复机制，不改变遥测策略。
- 版本同步为 `2.3.0`；载荷选择、依赖、压缩、工具链、安装／卸载所有权及 OJ Connect、Runner、CPH、Notebook、Beacon 已验收基线保持。

最终源码与产物证据位于 `tmp/installer-p1-20261203/`：client 类型检查、15 项语言／配置回归、定向 ESLint、许可输入负向编译、真实 Inno 协议重排夹具、OI 扩展编译、Windows stage、含编译器的直接包检查及最终 Setup 构建均通过。最终英文 Portable 隔离安装退出 0，初始配置为 `en`，应用代码哈希与 stage 一致，既有原生集成快照未改变。该轮未完成的代理 GUI 语言往返与中文独立安装不记为自动验证通过；2026-12-03 负责人明确反馈“我已人工验收通过”，作为最终交付的人工验收依据。

旧损坏安装目录及 `argv.json` 在本轮核对时已不存在，未写入或修复用户旧配置；此前定点修复调用的 ENOENT 保留为调用条件问题。最终英文隔离安装前，管理员向导无法由普通权限桌面工具操作，产生的交互中止与并发尝试失败也单列保留，不作为产品通过或源码失败。

最终安装包：`.build/win32-x64/becoder-setup/BeCoderSetup-x64-2.3.0.exe`，北京时间 2026-12-03 01:01:31 生成，**172,626,726 字节**，SHA-256：

```text
103437396B981AF25F83E6321B3C5966E53FD19C31C49293EE7E98002746C532
```

负责人最初授权同步 `BeCoder_Perf`，完成后补充授权正式发布到 `main`。本次以新增发布记录提交快进同步两个分支，不重写已发布历史；标签、Release 与云端重建不在本次发布范围。实际提交及远端状态以 Git 为准。初始 2.2.1 的 S2 环境阻塞及后续中间候选检查均保留各自时点，不改写为最终安装包的全矩阵自动验收。

下文记录初始 2.2.1 实施快照；其中“不改版本”“尚未验收”“未获 Git 发布授权”及剩余验证描述均属于当时时点，当前状态以上方最终记录为准。

## 初始实施范围与保护（历史）

基线 `BeCoder_Perf@da059f888fa94125fbeff4d7da41ae8262aeedb3`，版本保持 2.2.1。沿用现有 Inno Setup 6.4.1，以同次 stage 的主许可和根第三方声明补齐标准许可页、内部只读声明、模式与完整覆盖备份说明。不改变实际安装／卸载、目录所有权、静默参数或压缩。保留已验收核心模块；不追加 CPH 测试，不处理专项 4，不自行删除载荷文件或执行 Git 发布。

## 已实施行为

- 安装模式页前增加标准 GPL 许可页，原文和第三方声明均来自同次 stage；首次未接受不能继续，不持久化接受状态。未重建标准接受控件或静默授权规则。
- 新增安装器内部的离线只读第三方声明窗口；按 UTF-8 解码，支持滚动与关闭，读取失败给出对应双语错误，窗体由 `finally` 释放。
- Native／Portable 双语说明明确卸载入口、公共开始菜单、管理员权限和可选桌面快捷方式；覆盖警告明确删除整个旧目录及源码／资料，要求完整备份，配置导出不能代替备份。
- 实际安装／删除／卸载算法、版本资源和压缩规则保持。当前安装指南、发行说明与文档入口同步；许可与来源文本未修改。

## 验证与证据

原始命令、日志及精确台账保存在忽略目录 `tmp/special76-installation-payload-20261202/`。源码、stage、包检查、Setup 自动验证和负责人界面验收分别记录。

### 检查结果

以下精确命令均由仓库根运行；完整绝对入口、时间、原始输出、退出码、失败影响与重跑记录保存在 `validation.jsonl`。G3 只在子进程设置 `BECODER_SETUP_INTEGRATION=1` 并以管理员运行，S2 同样使用管理员会话。外部上限沿用实施计划。

| ID | 实际命令 | 本轮最终结果 |
| --- | --- | --- |
| G0 | `npm --prefix build run typecheck` | 退出 0，2.37 秒；见下方初次失败修正 |
| G1 | `node --test --test-name-pattern="owns the Stage 4.7 Explorer, startup, toolchain, and branding boundary" build/lib/test/oiExtensionBoundary.test.ts` | 1 项通过；安装器最后修正后重跑 |
| G2 | `node --test --test-name-pattern="Setup compilation requires the staged license and third-party notices" build/lib/test/becoderSetup.test.ts` | 3 项通过；实际 ISCC 分别拒绝缺 LICENSE 与缺声明夹具，不生成 Setup |
| G3 | `node --test build/lib/test/becoderSetup.test.ts` | 管理员小夹具隔离安装／卸载，4 项通过、0 跳过，5.24 秒 |
| G4 | `node --test build/lib/test/becoderSetupSnapshots.test.ts build/lib/test/becoderPackage.test.ts` | 3 项通过，含快照、纯净载荷及真实 ASAR 根查找 |
| G5 | `node --test build/lib/test/ojIcon.test.ts` | 1 项通过；验证下方局部测试类型修正不改变图标行为 |
| L1 | `.\node_modules\.bin\eslint.cmd --max-warnings 0 build/lib/test/becoderSetup.test.ts build/lib/test/oiExtensionBoundary.test.ts build/lib/test/ojIcon.test.ts` | 退出 0；仅三个修改的 TS 普通文件 |
| D1–D3 | `git diff --check`、`python tmp/special76-installation-payload-20261202/check_docs.py`、`pwsh -NoProfile -File .agents/skills/develop-becoder/scripts/validate-project-docs.ps1 -RepositoryRoot C:/Users/Bc/Desktop/BeCoder/BeCoder_maintenance` | 均退出 0；六份文档、98 个相对链接及项目文档结构通过 |
| B1 | `npm run typecheck-client` | 退出 0，11.77 秒 |
| B2 | `npm run compile-oi-extensions` | 退出 0，57.82 秒；正常编译包含 CPH，不运行 CPH 测试 |
| B3 | `npm run gulp vscode-win32-x64-min` | 退出 0，185.62 秒，低于 300 秒上限 |
| P1 | `& './build/azure-pipelines/win32/verify-becoder-package.ps1' -PackagePath 'C:/Users/Bc/Desktop/BeCoder/VSCode-win32-x64' -IncludeCompiler $true` | 退出 0，8.00 秒；含工具链、纯净载荷、OJ 资源、7zip 和简体中文边界 |
| M1 | `python tmp/special76-installation-payload-20261202/measure_payload.py --stage C:/Users/Bc/Desktop/BeCoder/VSCode-win32-x64 --output tmp/special76-installation-payload-20261202` | 退出 0，1.12 秒；自检通过，同一 stage 只统计一次 |
| S1 | `npm run gulp -- vscode-win32-x64-becoder-setup` | 退出 0，232.51 秒，低于 300 秒上限 |
| S2 | `& './build/azure-pipelines/win32/verify-becoder-setup.ps1' -SetupPath 'C:/Users/Bc/Desktop/BeCoder/BeCoder_maintenance/.build/win32-x64/becoder-setup/BeCoderSetup-x64-2.2.1.exe' -StagedPackagePath 'C:/Users/Bc/Desktop/BeCoder/VSCode-win32-x64'` | 退出 1，56.15 秒；现有安装触发隔离前置条件，尚未执行安装，不算通过 |

### 失败、审阅与范围决定

1. 首次 G0 非零：既有 `ojIcon.test.ts` 在不含 DOM 的 Node 检查环境引用全局 `Document`。仅改为测试所消费的局部结构类型，保留测试行为；G0、G5 和 L1 重跑通过，不给整个 build 配置增加 DOM 类型库，也不改变 OJ 生产逻辑。
2. G1／G2 先出现预期 RED：源码缺许可绑定，且缺主许可或声明仍可编译出包。补齐必需 Inno 输入后 GREEN；这是回归测试观察到的源码问题，原始输出保留。
3. 一次独立只读审阅发现唯一 Important：modern 向导放大时，新声明按钮默认锚定左上，可能与随底边移动的许可正文重叠。先增加守卫并观察 RED，再加 `[akLeft, akBottom]`，G1 GREEN；G0／G2／L1 和管理员 G3 重跑通过。主代理另作只读复核；实际排版与接受交互仍留负责人验收，无额外审阅轮次。
4. B3 内 Electron 下载两次 `ECONNRESET`，构建工具重试后成功；该次命令最终退出 0。S1 保留既有管理员权限与 per-user 目录警告，不为消除警告改变已批准安装策略。
5. S2 在 `verify-becoder-setup.ps1:294` 停止：本机已有 `D:\mythings\BeCoder\` 原生登记、桌面和公共开始菜单快捷方式，时间为 2026-12-01 11:32:59。验证器明确拒绝备份或覆盖这些真实入口；本轮未卸载、移动或改写它们，也未放宽验证器。执行器原始结果默认标为 package，台账追加更正为 external：这是隔离环境前置条件不满足，不能推断完整 Setup 安装通过或源码失败。未进行明知相同条件下仍会失败的重跑；须换干净隔离 Windows 环境后重跑 S2。
6. 保持批准的现有专项分支和证据目录，不额外建立 checkout、提交或清理；检查限定批准矩阵，不追加 CPH／广泛运行测试。临时 Python 格式化命令曾因 PowerShell 引号失败，未启动验证器；改用直接 PowerShell JSON 格式化，不影响任何正式检查。

G0／G1／G2、锚点回归的 RED 和修复后 GREEN 均保留。B1／B2 后的修正只涉及 Inno、测试和文档，不影响其 client／extension 输入，因此沿用本轮已通过结果。G3 小夹具实际执行隔离安装，不能代替被环境阻塞的完整 S2。

## 同次干净 stage 的载荷快照

stage：`C:/Users/Bc/Desktop/BeCoder/VSCode-win32-x64`。北京时间 2026-12-02 21:56:47 取得快照。只读枚举普通物理文件的逻辑长度，包含隐藏文件，不是 NTFS 分配空间；ASAR 容器只计一次，不将内部逻辑条目重复相加。

总计 **859,031,953 字节（819.24 MiB），7,843 个文件**。七类互斥，字节及文件数合计均与同次清单对账。一次性统计器已通过分类优先级、ASAR 单次、隐藏文件、总量对账及真实 junction 拒绝的小夹具自检；不跟随链接或重解析点。

| 分类 | 字节 | MiB | 文件数 |
| --- | ---: | ---: | ---: |
| GCC | 258,753,175 | 246.77 | 3,232 |
| clangd | 66,015,667 | 62.96 | 314 |
| 内置扩展 | 123,548,484 | 117.83 | 3,993 |
| 应用生产依赖 | 47,867,947 | 45.65 | 33 |
| 应用代码 | 27,064,548 | 25.81 | 99 |
| Electron 运行时 | 329,928,927 | 314.64 | 19 |
| 其余发行资源 | 5,853,205 | 5.58 | 153 |

许可、来源及 recipe 计入所属组件，不重复累加。清单为 `payload-files.json`，摘要为 `payload-summary.json`，均位于本轮忽略证据目录。

### 最大 10 个实际文件

以下为 stage 相对路径，按字节降序排列；没有扩大到第二轮全包调查。

| 文件 | 字节 |
| --- | ---: |
| `BeCoder.exe` | 239,089,152 |
| `data/toolchains/clangd/clangd_22.1.6/bin/clangd.exe` | 50,005,504 |
| `data/toolchains/ucrt64/lib/gcc/x86_64-w64-mingw32/16.2.0/cc1plus.exe` | 42,069,303 |
| `data/toolchains/ucrt64/lib/gcc/x86_64-w64-mingw32/16.2.0/cc1.exe` | 39,364,795 |
| `resources/app/node_modules.asar` | 29,886,697 |
| `dxcompiler.dll` | 25,610,240 |
| `LICENSES.chromium.html` | 20,313,960 |
| `resources/app/out/vs/workbench/workbench.desktop.main.js` | 11,867,488 |
| `icudtl.dat` | 10,876,560 |
| `resources/app/extensions/node_modules/typescript/lib/typescript.js` | 9,144,216 |

### 三项有限候选结论

| 核对项 | 来源、消费者／保留依据 | 风险与结论 |
| --- | --- | --- |
| `cc1.exe`，39,364,795 字节 | [工具链白名单和必需项](../build/lib/becoderToolchain.ts)第 29–40、76、202–204 行；包验证器也要求存在。Runner 和 GCC 诊断对 C 源码选择 `gcc.exe`，原生驱动调用其内部编译器 | 删除破坏现有工具链闭包与包检查，并有 C 编译／诊断风险；需原生编译链验证，保留 |
| `resources/app/node_modules.asar`，29,886,697 字节 | [stage 组装](../build/gulpfile.vscode.ts)第 329–366、394 行基于生产依赖和现有过滤生成；[启动加载器](../src/bootstrap-node.ts)第 64–79、109–127 行启用并优先查找 ASAR | 是生产依赖容器，整体大小不是冗余大小；裁剪需展开依赖闭包，超出本轮，保留，不继续展开或新增内部候选 |
| `dxcompiler.dll`，25,610,240 字节 | 来自现有 Electron runtime 打包流，并在[根载荷白名单](../build/lib/becoderPackage.ts)第 16–20 行；未确认全部目标机上的具体原生消费者 | 未检索到 TypeScript 调用不能证明可删；安全删除需要图形／原生兼容性证据，成本超出本轮，保留 |

**本轮未发现合适裁剪项，保留现状。** 没有新增获批删除路径，没有修改生产过滤、依赖、ASAR、压缩或工具链结构，未做全包去重。有限核对不等于证明所有载荷均不可再优化；按已批准停止条件结束本轮调查，不宣称新增体积收益。

## 候选身份、产物与保全

本轮 HEAD 保持 `da059f888fa94125fbeff4d7da41ae8262aeedb3`，分支仍为 `BeCoder_Perf`。统计时跟踪差异存于 `candidate-tracked.diff`，SHA-256 为 `3fb7041988b410a31775ed38436b345ec60442c4a621dd71dc1c459650b43610`；三份未跟踪文档各有 SHA-256 记录。统计后仅补充收尾文档和台账，不改变已构建的生产源码输入；该快照身份对应统计时点，不冒充后续文档差异的哈希。

stage 与仓库主许可／声明哈希相同：

- `LICENSE`：`0b383d5a63da644f628d99c33976ea6487ed89aaa59f0b3257992deac1171e6b`。
- `ThirdPartyNotices.txt`：`21dfb143527d08e765d4ba28a9ee0c5f13c267bce51af85d7f15052321bb929b`。

Setup：`.build/win32-x64/becoder-setup/BeCoderSetup-x64-2.2.1.exe`；北京时间 2026-12-02 22:00:50 生成，**172,400,499 字节（164.41 MiB）**，SHA-256：

```text
BAA5C14F2D7B6C2687AB5DBC7746CD1D03B75DEE9EAFAEF6A94E6FF95C1A4369
```

此为本地候选，已构建但完整 S2 尚未通过；不作为正式发行或运行验收。未自动启动 BeCoder。

旧产物完整保留在 `tmp/special76-installation-payload-20261202/stage-before` 与 `setup-before`；未覆盖专项 1＋3 的既有备份，未删除用户数据或缓存。S2 在安装前创建的隔离失败证据保留在 `C:/BeCoderSetupVerification/rbd1213`；不将其视为已安装产品或擅自扩大清理。

保护哈希与逐字核对通过：版本、元数据范围、生产打包与直接验证器、工具链、许可原文不变；Inno 从 `function CoCreateGuid` 开始的安装／删除／卸载算法逐字不变。没有提交、推送或正式发布。

## 剩余验证与负责人验收

1. 在没有既有 BeCoder 原生登记和同名快捷方式的干净隔离 Windows 环境，用同一 stage 与 Setup 补跑 S2；保留当前失败记录，不移动或覆盖真实安装来绕过前置条件。
2. 分别检查中英文许可正文与短说明；首次未接受不能继续，接受后正常前进，不接受或取消不安装。
3. 断网打开只读第三方声明，检查全文、滚动和关闭；关闭窗口和后退后保留本向导选择，重新运行向导不继承同意。
4. 检查模式、管理员与快捷方式说明、默认选择及布局；如需查看覆盖警告，仅使用专用可丢弃安装副本，确认整个旧目录／源码／资料和完整备份语义、默认拒绝。

源码、干净 stage、直接包检查、Setup 编译、完整安装自动验证和负责人界面验收分别成立。当前停在完整 Setup 验证的环境前置条件；不将小夹具通过或构建成功写为完整安装验证／负责人验收通过。
