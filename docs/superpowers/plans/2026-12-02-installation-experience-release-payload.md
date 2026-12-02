# 专项 7＋6：安装体验与发行载荷收敛 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking. 推荐沿用 Native：主代理连续实施，最后安排一次独立只读审阅；2026-12-02 负责人审阅通过，选择 Native，主代理连续实施并保留验证台账。

**Goal:** 补齐离线许可接受与第三方声明入口，修正安装模式和覆盖备份说明，并完成一次有停止条件的发行载荷体检。

**Architecture:** 只在现有 BeCoder Inno 脚本增加标准许可页与内部只读声明窗口，所有许可输入来自同次待安装 stage。沿用安装、覆盖及卸载所有权；载荷体检只生成证据，当前没有获批删除路径，也不新增生产统计框架。

**Tech Stack:** 现有 Inno Setup npm 包 6.4.1、Pascal Script、TypeScript／node:test、Python 标准库、PowerShell、npm／Gulp、Markdown。

**Spec:** [已批准设计](../specs/2026-12-02-installation-experience-release-payload-design.md)。2026-12-02 负责人回复“确认进入实施”，书面设计已获批准；实施计划随后审阅通过，负责人明确“按native进入实施”；当前执行进度见文末及本轮记录。

## Global Constraints

- 继续 `BeCoder_Perf@da059f888fa94125fbeff4d7da41ae8262aeedb3` 当前工作树及已有设计／索引修改，跟踪 `origin/BeCoder_Perf`。不新建遗漏这些文档的 checkout。
- BeCoder 的 Windows OI／ICPC 核心流程及离线工具链保持。OJ Connect、Notebook 为已验收基线；CPH 不追加测试或收敛；Beacon 采集、权限、存储与运行互斥不变。
- GPL 原文、第三方声明均绑定同次 stage。主产品为 GPL-3.0-or-later，独立组件各守其许可；根声明不冒充全部组件全文，不改变应用 Help 许可入口。
- 交互式标准许可页先于模式页，首次未接受不能继续；返回及声明窗口关闭后保留本向导选择，不持久化接受状态。静默行为和原参数不增加授权门槛。
- 默认 Native、两种模式均提权、桌面快捷方式默认勾选、ASCII／70 字符限制、目录保护、覆盖默认拒绝、`/BECODERALLOWDATALOSS=1`、实际删除／卸载范围及完成页均保持。
- 不改版本 `2.2.1`、无关版本资源、压缩参数、ASAR 布局、运行时依赖、安装集成或工具链结构。保留 GCC／clangd／必要头文件和 DLL、许可／来源／recipe、LFS 归档、共享 TypeScript 和 node-pty 符号。
- 体检限定一个干净 stage、七类互斥统计、最大 10 个实际文件、最多 3 个候选。本计划没有授权裁剪路径；新候选先报告，不顺手删除。不处理专项 4、不设降幅目标。
- 保全旧 stage／Setup 和用户数据，不清缓存、依赖、产物或真实安装。不自动 Git 提交／推送／合并 main、发标签／Release 或触发云工作流。
- 最终源码、stage、直接包验证、Setup 和负责人界面验收分别成立。完成计划内检查后交付 Setup，不启动产品作运行验收。

## Review Focus

- stage 缺少主许可或声明却仍能出包：Task 1 的编译夹具分别移除两项，要求编译失败且不生成新 Setup。
- 临时声明读取失败或中文显示异常：Task 1 检查明确失败分支和编码；Task 4 由负责人检查本地只读窗口，不以静默安装代替。
- 接受状态因打开声明或返回而重置，或双语控件遮挡：Task 4 的人工验收逐步检查首次、接受、打开／关闭和后退，自动证据不宣称覆盖这些界面操作。
- 新许可页破坏静默安装、模式或覆盖保护：Task 1 复用小夹具原生集成，Task 4 使用同次 Setup 的现有直接验证器。
- 负责人用过的 stage 被清理后当作发行样本，或 ASAR 重复计数：Task 3 保全旧目录，统计器以普通文件记录对账，链接／重解析点和不纯净候选均停止。

---

## 文件责任

| 文件 | 本轮责任 |
| --- | --- |
| `build/win32/becoder.iss` | 载荷许可绑定、标准许可页、内部只读声明、中英文说明；保留实际安装算法 |
| `build/lib/test/becoderSetup.test.ts` | 补最小 stage 许可夹具；新增缺输入的编译回归；保留现有隔离安装集成 |
| `build/lib/test/oiExtensionBoundary.test.ts` | 同步许可页顺序和模式断言，增加来源／内部展示边界，保留禁止 ShellExec 等守卫 |
| `build/lib/test/ojIcon.test.ts` | G0 暴露既有 Node 测试的全局 DOM 类型引用；仅改局部结构类型，并用 G5 核对原图标行为 |
| `docs/getting-started.md`、`docs/distribution.md` | 同步当前安装步骤、离线许可入口及完整备份语义，不改历史发布证据 |
| 新建 `docs/special-76-installation-payload-2026-12-02.md` | 有限统计、候选结论、实际验证、产物身份与负责人待验收事项 |
| 对应设计、本计划、`docs/README.md` | 按真实进度同步状态与入口 |

保持 `build/gulpfile.vscode.win32.ts`、`build/gulpfile.vscode.ts`、`build/lib/becoderToolchain.ts` 和直接验证器的现有产品逻辑。ISCC 对必需输入的编译失败即可守住边界，不再重复添加一层生产许可校验。临时核对、统计与台账放忽略目录 `tmp/special76-installation-payload-20261202/`。

## Task 1: 同次载荷的离线许可与声明

**Files:** 修改 Inno 脚本和上表两份现有测试。先读取现有 Setup 测试及快照测试的头部、导入和夹具惯例，不新增测试框架。

**Interfaces:** 输入为 `{#SourceDir}\resources\app\LICENSE`、`{#SourceDir}\resources\app\ThirdPartyNotices.txt`。保留 `InitializeWizard()`；新增 Pascal 事件 `procedure ShowThirdPartyNotices(Sender: TObject);`，按钮消费该事件。声明窗口不返回安装选择、不读安装目标；无需跨模块接口。

- [x] **Step 1: 冻结执行预检。** 重读设计和本计划，确认分支／差异及真实工具；保存修改前清单和保护输入哈希。按下表建立命令、输入、副作用、超时及失败台账。确认管理员条件；先运行拥有者 G0，不能用不存在的 TypeScript 内部路径替代。G0 的 `pretypecheck` 会生成 `build/lib/policies/policyDto.ts`，此为脚本既有副作用，不手改生成文件。
- [x] **Step 2: 添加有行为含义的回归。** 在 `becoderSetup.test.ts` 的原生安装 suite 外增加 Windows 编译测试 `Setup compilation requires the staged license and third-party notices`，分别构造缺 LICENSE、缺 ThirdPartyNotices 的小载荷。使用现有 `require.resolve('innosetup')` 派生 ISCC，每项独立输出目录；完整夹具复制仓库两份原文到 stage 对应路径。编译返回值 `result`、预期 Setup 路径 `setup` 与本项文件名 `missingInput` 使用以下断言。将 `oiExtensionBoundary.test.ts` 的旧 `wpWelcome` 断言替换为 `wpLicense`，加入同次 SourceDir 来源及禁止外部查看器断言。先运行 G1／G2，记录当前缺许可仍编译成功、尚无绑定等预期 RED；工具调用失败不算 RED。

  ```ts
  assert.ifError(result.error);
  assert.notStrictEqual(result.status, null);
  assert.notStrictEqual(result.status, 0);
  assert.ok((result.stdout + result.stderr).includes(missingInput));
  assert.ok(!fs.existsSync(setup));
  ```

- [x] **Step 3: 最小实现。** `[Setup]` 的 `LicenseFile` 指向 stage 的主 LICENSE；第三方声明以明确路径、无 `skipifsourcedoesntexist` 的 `dontcopy` 项嵌入。模式页锚点改 `wpLicense`。复用标准接受控件和后退行为，不自行写接受状态机或磁盘记录。在许可页提供双语短说明与声明按钮，为文字保留足够空间，不遮盖标准接受选项。
- [x] **Step 4: 内部只读展示。** `ShowThirdPartyNotices` 通过 `ExtractTemporaryFile` 使用安装器临时目录，再以内部只读文本控件显示全文、滚动和关闭按钮；不 ShellExec、不取网络。按真实文本编码读取，不重写原文。读取／提取失败给本地化错误且不展示成功空窗；窗体在关闭或异常后释放，临时文件由安装器管理。复用当前安装依赖的官方帮助核对 Pascal API，ISCC 编译验证实际可用性，不引入依赖或通用窗口框架。
- [x] **Step 5: GREEN 与静默保护。** 更新完整安装夹具，重跑 G0／G1／G2；通过后运行 G3，确认原生唯一登记、Portable 独立、静默覆盖授权及卸载保护保持。G3 只把 `BECODER_SETUP_INTEGRATION=1` 传入子进程，伪 EXE 永不执行。需要修复时仅重跑失效检查，所有失败保留。

双语说明必须同时表达：主产品 GPL-3.0-or-later、独立组件各自许可、当前显示英文原文、根第三方声明为入口、安装后可查 `resources/app/licenses/README.md` 及索引所列本地组件文本。中文标准“我同意此协议”满足设计“我接受”的语义，不改全局 Inno 译文。

## Task 2: 模式、覆盖提醒与当前说明

**Files:** 继续修改同一 Inno 脚本、两份当前使用说明及受影响的已有断言；创建本轮记录，先写已确认范围与真实“尚未统计／构建／验收”状态。

**Interfaces:** 沿用 `NativeModeRadio`、`PortableModeRadio`、`ReplaceWarning`、`SilentReplaceBlocked` 和 `/BECODERPORTABLE=1`；只增加解释控件／文字，不改模式判定与目录处理函数。

- [x] **Step 1: 修正模式说明。** Native 说明 Windows 卸载入口与公共开始菜单；Portable 说明无上述两项、目录可移动。两者均管理员权限，均可选桌面快捷方式；保持默认勾选和可移动介质提醒。替换原“no system integration／不写入系统集成”的过宽标签，新增文字均有英文和简体中文。
- [x] **Step 2: 明确覆盖后果。** `ReplaceWarning`／`SilentReplaceBlocked` 点明删除整个旧目录，包括 `data`、`coding`、设置／扩展／历史及自行存放的源码和学习资料；建议备份整个目录，配置导出不能代替完整备份。静默提示继续给出现有明确授权参数。保留 `MB_DEFBUTTON2` 及实际 `DelTree`、所有权、删除失败分支。
- [x] **Step 3: 同步当前文档并核对。** 指南按“阅读／接受许可 → 模式 → 目标目录 → 桌面快捷方式 → 安装”说明；交代安装前根声明与安装后许可索引的区别。发行说明补全相同语义，不重写历史。创建本轮记录并准确标明待执行状态，确保 D2 的六个输入均存在。逐项双语审读、检查新增控件可容纳文字；不为每句文案增加镜像测试。重跑受影响的 G1 和 D1–D3；本任务完成后保留一次最终静默集成结果即可。

## Task 3: 一次干净候选的有限载荷体检

**Files:** 仅在忽略目录创建 `measure_payload.py`、JSON 清单与台账；本轮结论写入新记录。没有生产过滤修改或删除文件步骤。

**Interfaces:** `measure_payload.py --stage <绝对目录> --output <证据目录>`，输入只读，输出为文件记录、七类合计、Top 10 和摘要 JSON。每个记录为 `path`（相对路径）、`bytes`、`category`；Setup 字节／SHA-256 单列。

- [x] **Step 1: 保全旧产物。** 最终审阅后、B3 前只读确认固定 stage 未被使用，解析其绝对路径与证据目录。用原生 PowerShell `Move-Item -LiteralPath` 将既有 sibling stage 完整保留到本轮 `stage-before`，既有 Setup 输出目录保留到 `setup-before`；目标不得已存在或位于真实安装路径。不覆盖专项 1＋3 的既有备份，不删除旧用户数据。若占用或无法安全保全，停止该构建并报告；构建失败保留失败候选并恢复原目录，不回填旧 data 到新 stage。
- [x] **Step 2: 按最终验证顺序生成候选。** 先完成 Task 4 的源码检查／独立审阅，再依次 B1 → B2 → B3 → P1；成功后新 stage 才可用于本次统计。不运行产品。记录基线提交、工作树差异 SHA-256、版本、stage 路径及许可／声明哈希，使未提交源码候选身份可追溯。
- [x] **Step 3: 实现并自检一次性统计器。** 不跟随符号链接／重解析点；遇到异常立即停止。包含隐藏普通文件，按下表首次命中归类。先用证据目录内的小夹具证明重叠规则优先、ASAR 仅一次、总量对账及链接拒绝；不做永久统计产品或性能测试。然后只读枚举同一 stage 一次，记录普通文件逻辑长度之和与文件数，七类合计必须相等；不声称这是 NTFS 分配空间。
- [x] **Step 4: 有限结论后停止。** 从同份清单取最大 10 个实际文件，按字节降序、路径升序稳定排序。最多跟进 3 个候选，记录路径、字节、打包来源、消费者／保留依据、风险及验证成本。ASAR 仅有具体候选时查看内部清单作解释，不计入总字节。没有合适项则记录“本轮未发现合适裁剪项，保留现状”；若有可行候选只提交证据和具体路径供确认，当前 Setup 继续保留它们，不为体积承诺反复构建。

| 优先级 | 分类 | stage 相对路径 |
| --- | --- | --- |
| 1 | GCC | `data/toolchains/ucrt64/**` |
| 2 | clangd | `data/toolchains/clangd/**` |
| 3 | 内置扩展 | `resources/app/extensions/**` |
| 4 | 应用生产依赖 | `resources/app/node_modules.asar`、`resources/app/node_modules.asar.unpacked/**`、`resources/app/node_modules/**` |
| 5 | 应用代码 | `resources/app/out/**` |
| 6 | Electron 运行时 | `locales/**` 及 `becoderPackage.ts` 根白名单内的 Electron EXE／DLL／pak／dat／bin、Chromium 许可、SwiftShader JSON；不含 `BeCoder.VisualElementsManifest.xml` |
| 7 | 其余发行资源 | 全部剩余普通文件，含 manifests、主许可／声明、licenses、静态资源、来源／recipe、初始 coding、标记及 bin／tools |

分类内许可／来源只作归属注记，不再单独加入合计。若执行时启用版本化 app 路径、发现工具链路径与表不符，先修订统计预检，不静默漏算。源 ZIP 不作为 stage 收益；共享 TypeScript／node-pty 符号不作为默认候选。

## Task 4: 最终审阅、完整验证与 Setup 交付

**Files:** 读最终差异与证据；写本轮记录、设计／计划状态和文档入口，不改原历史证据。

**Interfaces:** 同次 `C:/Users/Bc/Desktop/BeCoder/VSCode-win32-x64` → 直接包验证 → `.build/win32-x64/becoder-setup/BeCoderSetup-x64-2.2.1.exe` → 直接 Setup 验证 → 负责人界面验收。

- [x] **Step 1: 最终源码与所有权审阅。** 主代理按设计逐项复核，重新读取文件系统安全审查；安排独立只读审阅覆盖许可来源、UI 生命周期、失败提示、静默／安装保护、文档和本轮测试。修具体发现并重验受影响项。核对安装目录外工作区、`.beaconWork`／`.notebook`、真实安装、系统 VS Code 及全部保护模块没有改动。
- [x] **Step 2: 完成必要拥有者检查。** G0–G4、L1、D1–D3 对应最终文件通过；已通过且未失效的本轮结果不重复。未改 CSS 或核心 imports，不加 stylelint／核心分层检查，不跑 CPH 或全站实交。源码修复后重新核对失效清单，任一必要检查仍红不得继续打包。
- [ ] **Step 3: 完成同次产物验证。** 按 Task 3 保全旧产物，依次 B1 → B2 → B3 → P1；完成一次统计后 S1 → S2，分别保留原始输出。Setup 阶段使用现有隔离验证器，会真实安装／卸载测试目录并检查登记、快捷方式及外部资产保护，不启动 BeCoder。执行前确认管理员和验证器所有预期目标；不能满足时报告，不放宽验证或借真实安装试验。
- [x] **Step 4: 记录并交付。** 在本轮记录写入确切命令、失败／修复／重跑、候选身份、七类与 Top 10、最多 3 个结论、Setup 字节和 SHA-256、备份位置及未覆盖界面项。同步当前状态，只把真实通过项勾选，对最终文档重跑 D1–D3。交付 Setup 与下方清单后停止，不把自动验证写为负责人已验收，不自动 Git 或发布。

## 验证命令与执行预检

以下均从仓库根执行。已只读核实脚本入口、Inno npm 包 6.4.1 和 `node_modules/innosetup/bin/ISCC.exe`；实施时重新核实 Node/npm/TS shim、配置、测试、Gulp 入口、编译器及所有资源普通文件。预期后生成的 fixture／stage／Setup 先核对产生入口，再在对应命令执行前确认实际输入。外部超时由台账执行器实施，工具返回 session 不代表完成。

| ID | 精确命令 | 作用与副作用 | 外部上限 |
| --- | --- | --- | --- |
| G0 | `npm --prefix build run typecheck` | build 拥有者类型；含既有 copy-policy-dto 生成 | 120 秒 |
| G1 | `node --test --test-name-pattern="owns the Stage 4.7 Explorer, startup, toolchain, and branding boundary" build/lib/test/oiExtensionBoundary.test.ts` | 安装及既有静态所有权守卫，核对确有选中测试 | 60 秒 |
| G2 | `node --test --test-name-pattern="Setup compilation requires the staged license and third-party notices" build/lib/test/becoderSetup.test.ts` | 小夹具的必需输入编译失败，Windows，不安装 | 180 秒 |
| G3 | `node --test build/lib/test/becoderSetup.test.ts` | 子进程环境设置 `BECODER_SETUP_INTEGRATION=1`；小夹具真实隔离安装／卸载，不运行伪 EXE | 300 秒 |
| G4 | `node --test build/lib/test/becoderSetupSnapshots.test.ts build/lib/test/becoderPackage.test.ts` | 现有快照／纯净包／ASAR 守卫；预检所用 OJ dist 语法与字体资源及 asar 依赖 | 60 秒 |
| G5 | `node --test build/lib/test/ojIcon.test.ts` | 实际图标几何行为；覆盖 G0 阻塞修正，执行时修订入口并记录台账 | 60 秒 |
| L1 | `.\node_modules\.bin\eslint.cmd --max-warnings 0 build/lib/test/becoderSetup.test.ts build/lib/test/oiExtensionBoundary.test.ts build/lib/test/ojIcon.test.ts` | 仅修改的 TS 普通文件 | 120 秒 |
| D1 | `git diff --check` | 已跟踪差异空白 | 10 秒 |
| D2 | `python tmp/special76-installation-payload-20261202/check_docs.py` | 明确列举指南、发行说明、本轮记录、设计、计划与 docs 索引六个普通文件，检查格式／链接／占位内容 | 30 秒 |
| D3 | `pwsh -NoProfile -File .agents/skills/develop-becoder/scripts/validate-project-docs.ps1 -RepositoryRoot C:/Users/Bc/Desktop/BeCoder/BeCoder_maintenance` | 文档结构 | 30 秒 |
| B1 | `npm run typecheck-client` | 最终 client 类型 | 120 秒 |
| B2 | `npm run compile-oi-extensions` | 随包 OI 生产编译，包含 CPH 编译但不运行 CPH 测试 | 120 秒 |
| B3 | `npm run gulp vscode-win32-x64-min` | 固定 sibling stage，执行前保全旧目录 | 300 秒 |
| P1 | 见下方 PowerShell 块 | 同次候选直接包检查，包含工具链 | 300 秒 |
| M1 | `python tmp/special76-installation-payload-20261202/measure_payload.py --stage C:/Users/Bc/Desktop/BeCoder/VSCode-win32-x64 --output tmp/special76-installation-payload-20261202` | 一次有限物理文件快照 | 120 秒 |
| S1 | `npm run gulp -- vscode-win32-x64-becoder-setup` | 固定 Setup 输出，执行前保全旧目录 | 300 秒 |
| S2 | 见下方 PowerShell 块 | 同次 Setup 的管理员隔离自动验证 | 600 秒 |

```powershell
# P1：在 PowerShell 内传布尔参数，不能从原生命令行把字符串当作 $true。
& .\build\azure-pipelines\win32\verify-becoder-package.ps1 -PackagePath 'C:\Users\Bc\Desktop\BeCoder\VSCode-win32-x64' -IncludeCompiler $true

# S2：版本执行前从 package.json 复核；本轮保持 2.2.1。
& .\build\azure-pipelines\win32\verify-becoder-setup.ps1 -SetupPath 'C:\Users\Bc\Desktop\BeCoder\BeCoder_maintenance\.build\win32-x64\becoder-setup\BeCoderSetup-x64-2.2.1.exe' -StagedPackagePath 'C:\Users\Bc\Desktop\BeCoder\VSCode-win32-x64'
```

G0 必须在 TS 测试前通过；G2 的负向编译非零是断言输入，测试进程本身须退出 0。G3 环境只存在于执行器的 child env，不持久改变用户环境。G4 若缺 dist，先完成其拥有者编译并在台账明确记录，不能拿旧缺资源结果当源码结论。脚本／Shell／依赖／输入错误记 orchestration，正式非零和超时保留真实层级、原输出、影响及必要重跑；修正命令须先更新预检／冻结表。长检查异步轮询、每次等待不超过 60 秒并持续报告进展。

## 负责人安装体验验收

1. 中英文分别检查许可全文、简短说明及声明入口；初次未接受时下一步禁用，接受后可继续，不接受／取消不安装。
2. 打开只读第三方声明，全文可读可滚动，关闭后选择仍在；从模式页后退也保持选择，重新启动向导不继承同意。断网仍可查看。
3. 检查模式文字、管理员说明、默认 Native、两种模式的可选默认桌面快捷方式与排版，无遮挡；许可页位于模式页前。
4. 如需体验覆盖，仅使用专用可丢弃安装副本；警告明确整个目录及源码／资料、完整备份和配置导出的区别，默认拒绝。不要用真实学习目录试验删除。
5. 确认正常安装体验符合预期后记录负责人验收；产品运行基线不由本轮静默验证替代。Git 与正式发布另按后续明确授权执行。

## 初始实施状态（历史）

2026-12-02：负责人批准后按 Native 实施。Task 1／2／3 完成；Task 4 的源码审阅、检查与产物构建完成，完整 S2 因本机已有真实原生安装和快捷方式而在安装前停止，保留失败及环境归因，不放宽保护或改动真实安装。载荷体检未发现合适裁剪项，保留现状。待干净隔离 Windows 环境补跑 S2，再结合负责人界面验收收敛；详见[本轮记录](../../special-76-installation-payload-2026-12-02.md)。

## 最终结项状态

2026-12-03：完成负责人追加的 `2.3.0` 改号、安装语言继承、启动配置 P1 修复、协议正文重排、BeCoder 品牌资源及模式页重复说明移除。负责人明确不进行裁剪，并已人工验收最终安装包；`555e1dab` 已正式提交并推送 `BeCoder_Perf`，随后授权同步 `main`，作为下一轮优化基线，发布记录保留负责人主作者及 Codex 共同署名。各轮源码／产物／隔离安装与人工验收分别成立；未完成的最终全矩阵自动验证不改记为通过，早期失败保留历史。当前状态和最终产物身份以[结项记录](../../special-76-installation-payload-2026-12-02.md)为准，不包含标签／Release 或云端重建授权。
