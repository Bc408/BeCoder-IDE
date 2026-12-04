# C/C++ 编辑、导航与 Notebook 语言服务 Implementation Plan

> 结项状态（2026-12-04）：包括 CodeSnap 与追加审查修正在内的最终 staged 已构建成功并获负责人验收，现已授权正式提交和对应分支推送。下文过程状态按各节时点阅读；最终结果见[专项 D 结项记录](../../special-d-closeout-2026-12-04.md)，不沿用旧构建或改写历史失败。

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans for the owner's selected Native execution, task by task. Steps use checkbox (`- [ ]`) syntax for tracking. Do not redispatch implementation task by task.

**Goal:** 以微软 C/C++ 扩展为常用交互基准，服务当前独立源码／当前 Notebook 程序块，补齐当前程序语义、仅当前文档的引用与安全编辑，并提供原生单元行号。

**Architecture:** 扩展既有 clangd 客户端，复用原生语言功能／编辑／撤销和 Notebook UI；BeCoder IDE 持有唯一编译配置，GCC 持有唯一可见错误来源。共享实例真实门槛已失败并保留证据；负责人已批准每个当前程序重建单个服务，实际退役旧进程后才启动新进程，接入共同配置、当前文档范围保护和单元映射。不建设工作区语义发现、跨域系统或预设实例池；最小路线失败则按具体能力比较必要隔离，先审阅受影响调整。

**Tech Stack:** 现有 TypeScript、VS Code extension API／语言客户端、随包 clangd 22.1.6／GCC、Node 内置测试、Mocha、esbuild、原生 Notebook、Gulp；不新增依赖或二进制。

**Spec:** [竞赛范围修订设计](../specs/2026-12-04-c-cpp-editing-navigation-design.md)。日期：2026-12-04。状态：负责人已批准竞赛范围、单个当前程序生命周期及 Native 实施。上一轮源码检查与 Windows staged 构建成功（`d-fix-final-stage` 退出 0），负责人已明确验收通过。本轮追加 CodeSnap 默认内边距 `2em` 和专项 D 代码审查修正；新增修正的检查与构建单列，沿用原能力边界，不沿用旧构建作为新代码证据。原 Task 1 的共享实例失败继续保留。

## 当前执行状态（2026-12-04 收尾）

自动化证据与负责人界面验收分别记录。上一轮交付已获负责人验收；下文未单独记录的穷尽交互项不据此宣称逐项完成。本轮新增修正仍需新的 staged 交付。

| 任务 | 当前实施与证据 | 尚待边界 |
| --- | --- | --- |
| Task 1 | V01N 共享实例 104/28 失败、关闭旧文档仍 14/5 失败；批准的每当前程序生命周期 canonical 门槛 164/164 | 不把旧失败转写为通过；最终生产检查单列 |
| Tasks 2–3 | 共享配置与消费者已接入；Node 18/18、Runner 248/248、Setup 38/38、GCC 27/27；真实 GCC 与原生 C/C++ 参数顺序、标准、空 flags、配置纠正已通过；进程退役错误与文件替换身份回归已补齐 | 最终 OI／staged 结果见台账 |
| Tasks 4–6 | 当前程序提供器、头文件导航、完整编辑检查已接入；实际 hover、重载、活动参数、成员、头路径、定义、引用、rename、格式化、SwapBinaryOperands 与原生 undo 通过；迟到转换期间的二次编辑整项拒绝 | 上一轮交付已验收；新增普通文件语言切换与进程退出竞态修正见追加审查记录 |
| Tasks 7–8 | 只读单元端口、registry 映射与 GCC 真实单元诊断已接入；本轮 Notebook 68/68；原生 1→2→1 与仅容器选中切换、undo、兄弟不变及多笔记诊断保留通过 | 当前程序块语义；原生结构条目保留，不承诺后台单元完整语义大纲 |
| Task 9 | 类型默认、设置优先级及菜单选项已接入；行号 browser 5、真实配置服务 160、符号 4、大纲 10 通过，整本关闭值显式保存 | 上一轮 staged 构建成功且负责人已验收；本轮不改变行号行为 |
| Task 10 | 中英文用户说明及许可记录已更新，上一轮正式交付已验收 | 追加审查和新构建单列；Git/Setup/包验证/清理未授权 |

证据目录：`.superpowers/sdd/2026-12-04-c-cpp-editing-navigation/`，当前摘要见 `progress.md` 的 Native closeout continuation。每次失败原始输出均保留。

### 本轮追加审查（2026-12-04）

CodeSnap manifest 和 Webview 回退内边距统一为 `2em`，已有显式用户值继续生效。对本次专项 D 的未提交源码开展两路只读审查及主代理修正后复查，修正普通文件切换语言未刷新服务、Notebook 提前读取吞掉失效通知、正常退出被误判为退役失败三项 P2；删除快照重复全文及零生产调用的 `forget()`。保留必要的文档／文件身份、内容版本、配置／服务／Notebook 代次和完整编辑检查，不新增抽象或扩大能力范围。

本轮真实服务及原生编辑验证 `d-followup-native-final` 退出 0；Notebook 68、Node 18、clangd Mocha 12 通过。最终 client→OI→staged 的新代码结果分别以 `d-followup-final-client`、`d-followup-final-oi`、`d-followup-final-stage` 报告为准。审查细节、失败原始证据及局限见证据目录的 `followup-review.md`。

## 本次修订与任务处置

| 原任务／建议 | 当前处置 |
| --- | --- |
| Task 1 完整工程隔离门槛 | 旧失败及分离实例对照完整保留；不要求旧门槛变绿。新建当前程序真实协议门槛，报告与命令分开，不重复整套旧路线 |
| Tasks 2–3 配置一致性 | 保留四键／默认／application 范围和执行快照；去掉刷新工作区索引的责任，仅保留当前文档配置与代次 |
| Task 4 文件内能力 | 保留；以新门槛和当前文档身份为前提 |
| Task 5 工作区发现／索引／汇总／层级 | 删除 `WorkspaceSources` 及其任务、测试和接口；编号改用于当前程序定义／声明／类型导航与当前文档引用，不保留隐性扫描任务 |
| Task 6 自动包含／跨文件编辑 | 撤回补全自动包含及跨文档编辑任务；保留可见符号／头路径／snippet、仅当前文档的 rename／动作、最终完整范围拒绝和原格式化默认 |
| Tasks 7–8 Notebook | 保留只读身份、目录、当前单元语言服务／GCC／原生撤销／生命周期；删除跨单元查询、共享声明关系识别和自动包含探测 |
| Task 9 行号 | 原需求及设置优先级全部保留 |
| Task 10 交付 | 保留；旧失败、新协议、原生编辑、源码／构建与负责人验收分开记载 |
| 最多两个 clangd 实例池、跨域声明查询与目录汇总建议 | 已撤回，不是待实现接口；只有新最小门槛失败后才比较有证据必要的隔离方式 |

本次是明确产品决定，不是删除失败断言来宣称旧路线成功。原生文件／文本搜索、Code - OSS 通用框架和其他语言能力保留。

## Global Constraints

- 基线为 `BeCoder_Perf@97203e8d6a40466c0f8fb430a61c9fff04a75190`；保护既有 `ansiStream.ts`／`model.test.ts` ANSI 修正，不将其先前检查作为新增语言能力的证据。
- 四个 `becoder.runner.*` 编译键继续由 BeCoder IDE 登记，作用域为 `application`；只取用户值／注册默认值，工作区、文件夹和语言覆盖不参与。
- C 标准默认 `c17`，范围 `c11/c17/c23`；C++ 默认 `c++20`，范围 `c++11/c++14/c++17/c++20/c++23`；两种 flags 默认均为 `["-O2", "-Wall", "-DDEBUG"]`。
- 显式 `[]`、参数顺序和重复项原样保留；`-DDEBUG` 后的 `-UDEBUG` 生效。沿用受控参数类别，不开放 shell、输出路径或任意编译器参数。
- Runner／CPH／Notebook／PCH 保留实际编译 API 和执行模型；共享配置不激活 Runner，不持有运行占用或进程，不引入用户运行队列和编辑重放。
- GCC 仅发布 error／fatal error；clangd 内部诊断可用于动作，不能成为第二套可见诊断。保留预包含、debugger 适配和 GCC 专用诊断头隔离。
- 不恢复 `.clangd`、`compile_commands.json`、外部工具链／服务器路径和启动参数入口；clang-tidy 关闭，内联提示、输入时／保存时自动格式化默认关闭。
- 服务当前独立源码／当前真实单元；不语义扫描工作区或发现未打开题解，不做工作区符号／跨域汇总、调用／类型层级、跨题解联动编辑、其他 `.cpp` 实现搜索或共享声明查询系统。
- 当前程序的真实 include 链继续分析，可导航标准库／本地头文件中的可见声明、内联和模板定义；共同 include 不构成程序关联。主动打开头文件后，它是新的当前文档，不授予其他文档编辑权限。
- 引用仅呈现当前文档；rename／代码操作／命令的完整编辑须全部属于当前文件或当前真实单元，超范围整项拒绝并说明，不能裁剪后执行。范围限制与同名语义正确性分别证明。
- 自动包含继续关闭：保留 `--header-insertion=never` 和补全附加编辑限制，覆盖 resolve；仅已可见符号、手动 include 路径和原生 snippet，不新增依赖工作区索引的候选。
- Notebook 仅覆盖已打开的 BeCoder 类型 C/C++ 单元，不扫描未打开 `.bcnb`；Markdown、input、输出及整本 JSON 不送给解析器，不拼接单元。
- 笔记运行、input、Stop、输出、备份、源码关联和 Beacon 权限／采集保持；无目录的未保存笔记不弹框、不猜选根，先提供单元内及标准库能力。
- 保留原生入口、主题、设置和菜单；新文案中英文同步。Notebook 行号仅改变 BeCoder 类型默认，显式单元／用户设置优先，不新增设置键。
- 仅清理能证明由本实例创建的私有映射／缓存，不能向用户题解写入语言服务工程配置。修改映射和缓存前、最终 review 前阅读 [文件系统安全要求](../../../.agents/skills/develop-becoder/references/filesystem-safety-review.md)。
- 保留第三方原版权／许可；抽取 GPL 派生校验代码不改标 MIT，涉及的清单、NOTICE、组件和对应源码记录同步更新。
- 本计划的源码检查、真实服务器／隔离测试宿主、staged 构建和负责人验收分别记录；不授权 Git、Setup、包验证、依赖清理、环境变量持久修改或启动日常安装实例。

## Review Focus

1. 多份已打开题解和单元的 `main/solve/global` 同名但类型／重载／值不同，含独有符号并共同 include 本地头：候选、签名、导航及当前文档修改不串题，真实头文件仍可查看；任务 1、4–6、8 负责。
2. 查询或动作 resolve 期间快速输入、改配置、文件删除／改名和服务重启：迟到结果、未带版本编辑和旧命令不能回写；任务 3、5、6、8 的代次与事务回归负责。
3. 未保存多根笔记、同名／复制单元、移动后删除再重建和另存为：目录不猜、身份不复用、结果落到真实单元；任务 1、7、8 的映射及原生撤销回归负责。
4. 用户清空 flags、先定义再取消宏、多个优化等级和无效值后修复：实际编译、GCC、clangd 观察一致，错误指出具体键；任务 2、3 的配置／真实工具链回归负责。
5. 补全初始／resolve 与延迟命令试图增加 include 或编辑头文件／另一单元；行号遇到显式 off／relative 和其他 Notebook：补全不自动包含、越界完整拒绝，行号与菜单一致；任务 6、8、9 负责。

---

## 文件与共享接口

以下路径相对于仓库根；实施前重查状态，每次新增文件前阅读所属目录至少两份邻近文件。以下接口为本计划内部边界，不新增公共产品 API。

| 所有者 | 新增文件／主要修改 | 职责 |
| --- | --- | --- |
| 共享配置 | 新增 `extensions/becoder.shared/node/compilerConfiguration.ts`、`node/NOTICE` | 个人配置读取、校验、分类和只读快照；保留抽取代码许可 |
| Runner／Setup | Runner `src/compiler.ts`、`src/compilation.ts`、现有测试；Setup `src/gchGeneration.ts`、`test/pchCache.test.ts`、四键 NLS | 消费同一配置，保留实际编译和 PCH 接口，解释新消费者 |
| clangd | 新增 `src/compilerConfiguration.ts`、`managedDocuments.ts`、`documentSymbols.ts`、`workspaceEdits.ts`、`currentDocumentEdits.ts`、`currentProgram.ts`；修改既有 context／formatting／toolchain | 配置、身份／版本、当前程序语义、仅当前文档安全编辑、单元映射；不新增 workspaceSources 或跨域组件 |
| clangd 验证 | 保留 `test/protocol/{client,run}.cts` 旧探测；新增 `test/protocol/currentDocument.cts`、`test/build.mts`、`test/node/*.test.ts`、`test/native.ts`、`test/currentEdits.ts`、`test/runEditorIntegration.cts` | 新范围真实 LSP 单独入口与报告、Node 逻辑、隔离原生编辑宿主；不下载其他 VS Code |
| GCC | 新增 `src/compilerConfiguration.ts`、`src/notebookTargets.ts`、`build.mts`、对应 `test/*.test.ts`；修改 `extension.ts`、`compilerRunner.ts`、`latestCoordinator.ts` | 同一配置、版本／代次、单元目标和错误归属 |
| Notebook | 新增 `src/languageDocuments.ts`；修改 `extension.ts`／`editApi.ts` 和既有 `test/execution.test.ts`／mock | 只读单元身份／目录端口，不拥有解析器或第二套运行路径 |
| 原生 Notebook | 新增 `browser/notebookLineNumbers.ts`、`test/browser/cellEditorOptions.test.ts`；修改现有行号、上下文及五处构造点 | 类型默认、继承、原生渲染和菜单状态一致 |
| 边界与文档 | `build/lib/test/oiExtensionBoundary.test.ts`、当前 README／许可记录 | 将旧过滤边界改成新批准边界，保持排除项和实现事实 |

共享配置模块冻结以下类型和函数，`CompilerSettings` 与现有 `RunnerSettings` 四字段兼容：

```ts
type CompilerLanguage = 'c' | 'cpp';
type CompilerConsumer = 'compile' | 'diagnostics' | 'clangd';
type CompilerSettingKey = 'becoder.runner.cStandard' | 'becoder.runner.cppStandard'
	| 'becoder.runner.cFlags' | 'becoder.runner.cppFlags';
interface CompilerSettings {
	readonly cStandard: string; readonly cppStandard: string;
	readonly cFlags: readonly string[]; readonly cppFlags: readonly string[];
}
type InspectCompilerSetting = (key: CompilerSettingKey) =>
	{ readonly globalValue?: unknown; readonly defaultValue?: unknown } | undefined;
class CompilerConfigurationError extends Error {
	readonly key: CompilerSettingKey; readonly reason: string;
	constructor(key: CompilerSettingKey, reason: string);
}
function readCompilerSettings(inspect: InspectCompilerSetting): CompilerSettings;
function compilerArguments(settings: CompilerSettings, language: CompilerLanguage,
	consumer: CompilerConsumer): readonly string[];
```

`readCompilerSettings` 检查四键值类型、复制／冻结数组；`compilerArguments` 校验所选语言的标准和既有 flags 语法，返回保持顺序的相关 flags 与唯一 `-std=...`。compile 保留所有受控 flags；diagnostics 保留编译语义所需 flags；clangd 不传输出／链接／进程参数，保留宏、标准、优化、警告、pedantic、pthread 等解析相关选项。各消费者继续追加自己的路径、预包含和输出策略。无效配置抛带键与原因的错误，不隐式恢复默认。

clangd 的 `managedDocuments.ts` 冻结 `ManagedDocumentSnapshot`：`sourceUri: string`、`fileIdentity?: string`（真实文件 dev/ino/birthtime）、`version: number`、`language: CompilerLanguage`、`text: string`、`baseDirectory?: string`、`configurationGeneration: number`、`serverGeneration: number`，单元另有可选 `notebookInstance: string`／`cellId: string`／`notebookContextGeneration: number`。`ManagedDocumentRegistry.capture(document: vscode.TextDocument): ManagedDocumentSnapshot | undefined`、`isCurrent(snapshot: ManagedDocumentSnapshot): boolean`、`forget(sourceUri: string): void` 统一提供请求身份；路由与协议 URI 由注册表维护，不将内部路径当编辑目标。后续任务消费这一身份，不另建只按 URI／cell index 的有效性判断。

## Task 1：新范围的最小真实服务端门槛（已运行，未通过）

**Files:** 保留 `test/protocol/{client,run}.cts`；新增 `test/protocol/currentDocument.cts`，修改 manifest 新增 `test:current-document` 为 `node test/protocol/currentDocument.cts`。本任务只改测试，不接入生产新能力。

**Interfaces:** 复用实际 `startClangd(options)` 的 request／notify／stop 及已有通知同步接口；新脚本接收 `--clangd <exe> --compiler <g++.exe> --gcc <gcc.exe>`，加载生产托管参数／命令构造函数，在测试中追加 `--background-index=false`、`--all-scopes-completion=false`。保留 `--header-insertion=never`、禁 clang-tidy／外部配置。单独输出 `current-document-report.json`、每次 transcript 和日志，不覆盖旧 `isolation-*.json`。候选参数由随包 `--help-hidden` 预检确认；这两个开关不作为动态索引已关闭或隔离已成立的断言。

- [x] **1.0 保留旧结论。** 原 V01 共享实例同名污染复现，V01b 分离实例对照；均保留原 exit 1 和原始响应。旧完整工程目标不再要求通过；未完成项明确标为因产品范围调整撤回或转入新任务，不能勾为已验证。
- [x] **1.1 建立新范围夹具。** 一个实例同时打开 `a.cpp/b.cpp` 和两个独立单元镜像，均有 `solve/main/global`；至少一组保留相同参数签名 `solve(int)`，用不同返回类型、全局变量类型／值、文档注释及独有标识符区分归属，不能仅用不同参数绕开同 USR 碰撞。另加 C++ 重载、同名局部变量遮蔽和同名类型的不同成员。覆盖 C 与 C++：C 程序共同 include 合法的 `shared-c.h`（结构体／成员／inline），C++ 程序共同 include `shared.h`（另含模板），各自使用适用标准头；不添加 `impl.cpp` 搜索任务，不运行学生程序。分别改变打开顺序、保留多个文档已打开、关闭后重开，避免仅服务单一文档的假阳性。
- [x] **1.2 先固定真实结果断言。** `sameNamedOpenProgramsKeepOwnCompletionSignatureAndSymbols` 核对候选、hover／签名／重载及符号的具体类型／值／range；`navigationTargetsCurrentProgramOrIncludedHeader` 核对定义／声明／类型导航 URI 和 token，另一题解独有符号不得出现。`includedHeadersRemainReadableWithoutJoiningPrograms` 检查标准库与本地头声明／内联／模板，并主动打开头文件验证它作为当前文档。不能只断言结果 URI 已被客户端过滤。
- [ ] **1.3 检查引用与完整编辑。** `currentDocumentReferencesAreSemanticallyAccurate` 校验真实 references 原始响应及当前文档的准确 token ranges，其他程序使用点不能成为当前文档引用。`renameOwnSymbolOrRejectWholeEdit` 保存完整 WorkspaceEdit：纯本地符号须成功；带其他文档／头文件／资源操作的响应整体拒绝，报告具体原因。跨文档原始响应即使可按范围拒绝，也需单独判定是否暴露同名污染，不能当作语义通过。补全初始与 resolve 都不添加 include。
- [ ] **1.4 跑 V01N 并验证失效。** `dirtyContentAndConfigurationWin`、`closeRenameDeleteAndRestartInvalidateOldResults` 覆盖内容／语言／配置变更、关闭／改名／删除与重启。用真实响应／服务通知同步，不靠 sleep。逐项保存请求、原始结果、期望 URI／range／类型、范围拒绝和未验证项；测试超时或非零均按真实层记录，结束只清理自建夹具与进程。
- [x] **1.5 判定最小路线。** 新协议门槛通过后才将相同参数接入生产任务 3，并继续 Tasks 4–8。若失败，给出具体错误响应及受影响能力，比较受支持的更严格索引限制与仅当前程序所需的最小服务隔离及资源／切换代价；不预设两个实例或恢复跨域汇总。涉及架构调整则先获负责人确认。原生真实单元／撤销在任务 6、8 的 V02 单列验证，不把镜像协议测试当作原生成功。

## Task 2：共享个人编译配置与现有执行一致

**Files:** 新增共享配置／NOTICE、clangd `test/build.mts`、`test/node/compilerConfiguration.test.ts`；修改 Runner `src/{compiler,compilation}.ts`、`test/{compilerApi,compilationSnapshot}.test.ts`、clangd scripts／tsconfig；修改受影响许可记录。

**Interfaces:** Produces 上文全部共享配置接口。Runner `runnerSettings(): RunnerSettings` 和三个 `build*Arguments` 公共签名保留；CPH／Notebook／Setup 的运行调用继续消费既有 API。

- [x] **2.1 写配置与参数回归。** `personalValuesBeatResourceOverrides`、`explicitEmptyFlagsStayEmpty`、`flagOrderAndDuplicatesArePreserved`、`invalidSelectedOptionNamesItsKey`；`assert.deepStrictEqual(readCompilerSettings(inspectEmpty).cppFlags, [])`。断言默认 C／C++ 均为 `-O2/-Wall/-DDEBUG`，`['-DDEBUG', '-UDEBUG', '-O0', '-O2']` 顺序不变，拒绝 `-o`、`-std=`、`-I`、`@file`、shell 文本和非字符串项。已有未受影响语言的标准校验继续在其使用处执行。
- [x] **2.2 固定测试和类型检查入口。** `test/build.mts` 使用已安装 esbuild：node 模式将 `test/node/*.test.ts` bundle 到 `out-test/node/*.test.cjs`；editor 模式将现有 `test/*.ts` 分别 bundle 到原 `out/test/*.js`，保留 `test/index.ts` 的 glob 与入口。bare packages／vscode 保持 external，不打包其他 VS Code。新增 `test:node` 为 `npm run check-ts && node test/build.mts node && node --test out-test/node/*.test.cjs`；更新 `test-compile` 为 noEmit 类型检查、editor 构建与现有 compile。tsconfig 的 rootDir 覆盖共享源码，显式排除输出；node 测试不被 Mocha glob 重复收集。
- [x] **2.3 运行红灯再抽取配置。** V03 的新断言先失败于缺失配置／旧行为，再实现纯模块；只抽取当前校验职责，保留原 MIT／GPL 头及对应源码路径。Runner 换为共享读取与参数生成，环境、预包含、编译产物和请求快照仍由 Runner 管。
- [ ] **2.4 验证执行与 PCH。** V03、V04、V05 通过；新增 `activeRequestKeepsCapturedFlags` 和 `pchUsesSameOrderedOptions`，断言运行中改配置不改已捕获数组，后续编译／缓存 key 使用新值。保持显式空 flags，不在下游补回默认。
- [x] **2.5 同步许可与设置说明。** clangd bundle 若含抽取的 GPL 代码，manifest 更新为 `MIT AND GPL-3.0-or-later`，新增 `NOTICE` 指向原文件及根 GPL 全文；同步 `licenses/README.md`、根 `ThirdPartyNotices.txt`、`resources/oi-defaults/BUNDLED-COMPONENTS.json` 和许可断言。共享目录现有 MIT 资产不改许可；四键说明加入诊断／语言服务消费者，不改键或默认值。

## Task 3：GCC／clangd 跟随同一配置和代次

**Files:** 新增双方 `src/compilerConfiguration.ts`、clangd `src/managedDocuments.ts`／`test/node/managedDocuments.test.ts`、GCC `build.mts` 及 `test/compilerConfiguration.test.ts`；修改 clangd `src/{becoder-toolchain,clangd-context}.ts`、GCC `src/{compilerRunner,latestCoordinator,extension}.ts`、`test/realCompiler.cjs`、tsconfig／scripts 和所属测试。

**Interfaces:** Consumes 任务 2 的共享配置。双方模块导出 `compilerSettings(language: CompilerLanguage): CompilerSettings`，从 vscode inspect 读取并校验所选语言；调用方分别持有配置代次。GCC `DiagnosticTarget` 增加 `configurationGeneration: number`、`configuration: CompilerSettings`；clangd 使用上文 managed registry 接口和同一代次。

- [x] **3.1 先写失败回归。** `staleConfigurationCannotPublish`、`invalidConfigurationRecoversAfterCorrection`、`consumerArgumentsRetainMacroAndOptimizationSemantics`；模拟旧请求晚于新配置完成，`assert.deepStrictEqual(publishedGenerations, [newGeneration])`，改回合法值后自动重新检查。错误信息包含键和原因；不重置用户配置、不重复弹通知。
- [x] **3.2 修正 GCC 构建入口。** 改为 `tsc6 --noEmit` 加新 `build.mts` esbuild bundle，生产输出仍为 `out/extension.js`；测试输出仍归 `out-test/test/`，脚本运行实际生成的 `.test.js`。`build.mts test` 另保留 `out-test/src/{compilerRunner,diagnosticModel,diagnosticStore}.js` 的具名导出供既有 `realCompiler.cjs` 使用，并更新该夹具的配置快照字段。两份 tsconfig 的 rootDir 覆盖共享文件，保留 vscode d.ts 与现有测试，不修改生产 main 或依靠跨目录 tsc 输出猜测入口。
- [x] **3.3 接入参数与失效。** GCC 移除固定标准／`-O2/-DDEBUG` 的重复权威，诊断请求固定配置快照，发布检查内容版本及配置代次；保留 SARIF、UTF-8、超时、字节限制、私有环境与错误级别。clangd 仅采用任务 1 通过的受限路线并传共享参数，先配置后 didOpen；变化时刷新当前文档／当前程序上下文，旧代次不返回。不创建工作区扫描、编译命令发现或实例池。
- [ ] **3.4 跑真实工具链对照。** `configuredMacrosMatchAcrossConsumers` 用 C／C++ 的 DEBUG、`-UDEBUG`、`__OPTIMIZE__` 和标准特性分别验证真实编译参数、GCC syntax-only、clangd hover／非活动区；`diagnosticDebuggerStubDoesNotLeakIntoClangd` 验证专用头隔离。不执行学生程序。先运行 V03／V06，记录旧参数／代次断言失败；实现后 V03、V06、V01N 的配置组通过，类型检查通过。

## Task 4：符号信息与原生文件内能力

**Files:** 新增 clangd `src/documentSymbols.ts`、`test/node/documentSymbols.test.ts`、`test/native.ts`、`test/currentEdits.ts`、`test/runEditorIntegration.cts`；修改 `src/managedDocuments.ts`、`test/node/managedDocuments.test.ts`、`clangd-context.ts`、`test/visual-features.test.ts`、`test/becoder-toolchain.test.ts`、`build/lib/test/oiExtensionBoundary.test.ts`。

**Interfaces:** Consumes 任务 3 的 `ManagedDocumentSnapshot`／`ManagedDocumentRegistry`；Produces `documentSymbols.ts` 的 `labelDocumentSymbols<T extends SymbolNode>(symbols: readonly T[]): T[]`（在协议结果转换前适配）。返回新标签但不改变 kind、层级、range、selectionRange 或语义标识符。

- [x] **4.1 写标签和身份红灯。** `overloadLabelsContainParametersWithoutMovingRanges` 覆盖 C 函数、重载、模板、构造、运算符及嵌套类型；`assert.strictEqual(result[0].name, 'solve(int n)')`、`assert.deepStrictEqual(result[0].selectionRange, original.selectionRange)`。`lateResultCannotReplaceNewDocumentState` 覆盖未保存更改、语言变化、关闭重开和服务重启。标签使用服务器 name/detail，不写正则 C++ 解析器；已有完整标签不重复拼接。先运行 V03，记录旧标签／缺失提供器的失败。
- [x] **4.2 开放精确能力。** 集中接入 documentSymbol、documentHighlight、foldingRange、selectionRange；保留 hover、signatureHelp、semanticTokens、inactive regions 和 off-by-default inlay。只开放实际拥有适配的请求，不整体删除白名单；每条异步结果经过 capture/isCurrent。
- [ ] **4.3 建立隔离宿主并验证原生消费。** 先建立 V02 runner／editorIntegration，预检真实本地 BeCoder stage、开发扩展路径和一次性用户数据／夹具，不下载或调用日常安装。V03／V07 通过后跑 `symbolsDriveBreadcrumbsQuickPickAndOutline`：原生 document symbol provider 的层级／标签正确，`@` 可区分重载，选择后落在真实标识符；hover／重载签名／折叠／选区在脏文档和不完整代码中正常。现有 callable semantic tokens 与内联提示默认断言通过。后续任务只扩充这个宿主，不另起测试路线。

## Task 5：当前程序导航与仅当前文档引用（替代原扫描任务）

**Files:** 修改 clangd `src/{clangd-context,managedDocuments}.ts`、manifest 的现有中英文描述、`test/node/managedDocuments.test.ts`、`test/visual-features.test.ts`、边界测试及 V02 宿主；不新增 `workspaceSources.ts` 或其他扫描器。

**Interfaces:** Consumes 任务 3 注册表和任务 1 语义门槛；definition／declaration／typeDefinition 返回当前程序及真实 include 的位置，references 仅呈现捕获 `sourceUri` 对应的文档位置。所有结果均须 `isCurrent(snapshot)`，单元映射在任务 8 共用；不产生工作区聚合接口。

- [ ] **5.1 写边界回归并确认红灯。** `currentDocumentReferencesRespectShadowing` 断言当前文件内准确声明／调用 token ranges；`sameNamedProgramsNeverRedirectNavigation` 对比真实 V01N 原始响应；`includedDeclarationAndTemplateNavigationRemainAvailable` 验证标准库／本地头；`projectProvidersStayUnavailableWithoutRemovingGenericFramework` 断言 BeCoder 不注册 workspaceSymbol、implementation、callHierarchy、typeHierarchy 和 source/header 搜索，但原生文本／文件搜索和其他语言注册不受影响。先运行 V03／所属边界组。
- [x] **5.2 接通必要提供器。** 精确开放 declaration／typeDefinition，保持 definition；当前文档 references 使用原生入口和真实身份，不创建另一套搜索。中英文扩展能力说明明确引用／重命名仅当前文档；不在通用框架改全局菜单或全局能力。不得用客户端隐藏错误导航来替代 Task 1 的语义正确性门槛。
- [ ] **5.3 验证生产归属与失效。** V01N、V03、V02 当前文档组核对未保存内容、关闭／重开、删除／改名、配置和服务重启。同名程序共存时准确显示当前签名及跳转，头文件可打开查看；头文件作为当前文档操作时也保持本文件限制。只读导航不授予头文件自动修改权限。

## Task 6：可见符号补全、仅当前文档安全操作与格式化

**Files:** 新增 clangd `src/workspaceEdits.ts`、`test/node/workspaceEdits.test.ts`；修改 `clangd-context.ts`、`formatting.ts`、`becoder-toolchain.ts`、任务 4 的原生测试宿主、相关中英文消息与现有测试。文件名沿用协议 WorkspaceEdit，不表示开放工作区编辑。

**Interfaces:** `workspaceEdits.ts` 导出 `validateWorkspaceEdit(edit, snapshot, registry): EditRejection | undefined`，reason 为 `stale/outOfScope/resourceOperation`。调用方先校验完整响应，再转换原生 WorkspaceEdit；rename／动作／延迟命令在 `currentDocumentEdits.ts` 复用同一校验。没有可映射归属的私有 URI按越界拒绝。任何非当前真实文档修改整体拒绝，不裁剪。

- [x] **6.1 写完整编辑红灯。** `rejectsWholeEditIfAnyDocumentIsOutsideScope` 覆盖 changes／documentChanges、别名映射、真实头文件／另一题解／另一单元及 create／rename／delete 资源操作；断言任何越界时没有一项本地编辑落地。`staleResolvedActionAndVersionlessEditAreRejected` 覆盖内容、配置、服务代次和无协议版本；`localRenamePreservesShadowedNamesAndUndo` 校验局部及当前文件符号 token，不能仅核对 URI。先跑 V03，记录缺失范围保护的真实失败。
- [x] **6.2 保持补全限制并验证接受路径。** `completionAndResolveNeverAutoInclude`、`visibleMembersHeaderPathsAndSnippetsRemainAvailable` 核对初始／resolve 均清除非允许附加编辑、保持 header-insertion=never；完成当前可见符号或头路径不改 include 区域。保留原生参数占位／签名帮助，取消不编辑、接受后原生 undo 恢复；不启用工作区候选来源。
- [x] **6.3 接入当前文档动作与最终命令校验。** 内部 clangd diagnostics 带版本供 action／resolve，外部继续清空。rename、直接 edit、resolved edit 和服务端最终 applyEdit 统一过上述函数。命令默认拒绝；仅允许已用真实随包 clangd 证明可绑定原请求上下文、能在任何修改前验证完整最终编辑的现有动作。无法关联／可能分批先落地再越界的命令不执行，不将服务器 applyEdit 交给默认无边界处理。测试 `delayedCommandCannotEditHeaderOrNewContext`、`unsolicitedApplyEditIsRejected`，完整拒绝并说明；不另写重构引擎或跨域查询系统。
- [x] **6.4 保留格式化默认和受控规则。** 在 `formatting.ts` 复用现有受控解析，保留文档／选区并按原设计补齐 on-type；所有路径带身份校验。Google、工作区内真实 `.clang-format`、拒绝外部／`_clang-format`／父配置继承的测试保留；输入时／保存时自动格式化默认 false，不创建新入口。
- [ ] **6.5 验证真实动作、原生编辑与撤销。** 复用任务 4 的 V02 隔离宿主并重查本地 stage／开发扩展，不用现有 npm test 的下载路径；执行实际适用的 clangd 单文档修复／提取／展开／switch 等操作，GCC syntax-only 复核，原生 undo 恢复原文。分别测试跨文档动作完整拒绝、延迟命令、补全无自动包含。V03／V07／V01N 通过；未能安全开放的服务端命令／动作明确记录差异，不伪称完整复制微软重构。

## Task 7：Notebook 只读身份和目录端口

**Files:** 新增 Notebook `src/languageDocuments.ts`；修改 `src/extension.ts`、`src/editApi.ts` 及现有执行测试／mock。复用已有 bundle 入口，不新增 ambient 模块或独立测试入口。

**Interfaces:** `languageDocuments.ts` 导出 `NotebookLanguageDocument` 与 `NotebookLanguageDocumentApi`（`describe(document)`／`onDidChange`），包含真实 document、notebookInstance、cellId、baseDirectory 和 contextGeneration。现有 `NotebookEditApi` 增加只读 `languageDocuments` 属性，activate 继续返回原对象、保留原型与 dispose。消费者仅类型引用原模块，不新增运行时依赖或 ambient typing。

- [x] **7.1 写身份与目录红灯。** `cellMoveKeepsIdentityButCopyDoesNot`、`closeReopenDoesNotReuseInstance`、`untitledNotebookDoesNotGuessOrPromptForDirectory`、`saveAsAndSelectedRuntimeRootInvalidateContext`。`assert.strictEqual(afterMove.cellId, before.cellId)`、`assert.notStrictEqual(copy.cellId, before.cellId)`；删除再建和语言切换旧描述失效。描述读取不触发 save／run／目录选择。先运行 V08 新组，确认失败于缺失只读端口。
- [x] **7.2 实现端口。** 对打开且有效的 BeCoder C/C++ 单元，结合现有稳定 metadata ID 与 NotebookDocument 实例身份给出描述。保存笔记取父目录；未保存取已有 creationRoots；未明确时 undefined。选定执行目录、首次保存、另存为和单元生命周期触发 onDidChange，事件及实例资源立即注册 dispose。
- [x] **7.3 接入现有 activate 和测试构建。** 只增加属性，不能将 `NotebookEdits` 展开成丢原型方法的普通对象；保持全局 deactivate 所依赖对象。身份回归加入既有 execution suite，沿用现有 bundle／vscode mock，先 build 再 test。V08 通过；既有程序块、input、Stop、输出和 Beacon 编辑 API 回归保持通过。

## Task 8：单元语言服务、导航编辑映射与 GCC 错误

**Files:** clangd 使用既有 `managedDocuments.ts`／`currentProgram.ts` 和对应 Node／原生测试；新增 GCC `src/notebookTargets.ts`、`test/notebookTargets.test.ts`；修改双方 extension／context、managed registry、格式化、GCC 调度／store、相关 tsconfig／原生集成测试。

**Interfaces:** Consumes 任务 7 的 `NotebookLanguageDocumentApi`。clangd registry 的 select/capture/toSourceUri/toProtocolUri 与同一当前程序服务共同映射，不另建 notebookDocuments 组件。GCC `notebookDiagnosticTarget(source, configuration: CompilerSettings, configurationGeneration: number, fallbackDirectory: string): DiagnosticTarget` 复用身份字段；fallbackDirectory 必须为当前实例拥有的私有目录，不能指向任意工作区根。

- [x] **8.1 写映射与时序红灯。** `onlyCodeCellsReachServers`、`sameNameCellsRemainIndependent`、`mappedLocationsNeverExposePrivatePaths`、`staleCellEditsAndErrorsAreDiscarded`、`unknownDirectoryRetainsStandardLibrarySupport`；`assert.strictEqual(definition.uri.toString(), targetCell.document.uri.toString())`，另一单元文本不变。覆盖 C/C++ 切换、快速输入、移动／复制／删除、另存为、关闭重开和服务器重启。先运行 V03／V06 和 V02 单元组，确认生产提供器目前不覆盖单元的失败。
- [x] **8.2 托管各单元。** 使用任务 1 验证的隔离路线；映射位于扩展私有目录，编译命令显式设置语言与必要相对 include 上下文。无目录时不借用其他根，已知目录后更新解析与受控格式配置。不把单元拼接，也不向用户笔记目录写临时 `.cpp`／工程配置。
- [x] **8.3 集中还原保留能力的结果。** URI／位置、LocationLink、文档符号、当前单元引用、补全范围、代码动作／命令和 WorkspaceEdit 经同一映射。导航指向当前真实 cell URI 或实际 include 的头文件，原生 reveal 展开单元；引用和全部自动编辑仅当前真实单元。补全初始／resolve 的自动包含仍关闭。无法归属私有路径或涉及其他文档编辑时完整拒绝并说明，不能写内部源码替代；不适配已撤回的层级／跨域结果。
- [x] **8.4 接入 GCC 单元诊断。** 复制单元源码到每次请求拥有的镜像，使用单元语言、同一设置与目录；SARIF 归属映射到真实 cell URI，只发布当前版本的 error／fatal error。取消／关闭撤销检查和清空该单元诊断，不触发运行、input、输出、保存或 Beacon 写入。
- [ ] **8.5 验证真实单元、完整拒绝和原生撤销。** V02 用实际 Notebook fixture 经生产提供器获取补全／签名／符号／导航／引用／格式化／rename／动作；`nativeCellEditUndoesWithoutChangingSibling`、`cellActionCannotModifyHeaderOrSibling`、`cellCompletionNeverAutoIncludes` 核对真实 cell 获焦、一次 undo、另一单元不变、无私有编辑器，GCC error 只属于正确单元。头文件查看与全局同名并存分别验证；无目录保留标准库、不开关闭笔记。原生单元／内容版本／配置／服务过期分别拒绝；V01N、V03、V06、V08、V07 通过。

## Task 9：BeCoder Notebook 原生行号与菜单一致

**Files:** 在 `src/vs/workbench/contrib/notebook/` 新增 `browser/notebookLineNumbers.ts`、`test/browser/cellEditorOptions.test.ts`；修改 `browser/view/cellParts/cellEditorOptions.ts`、`common/notebookContextKeys.ts`、`browser/view/cellParts/cellContextKeys.ts`、`browser/viewParts/notebookEditorWidgetContextKeys.ts`；五个构造点为 `browser/view/{cellParts/codeCell.ts,cellParts/markupCell.ts,renderers/cellRenderer.ts,notebookCellEditorPool.ts}` 及 `browser/contrib/multicursor/notebookMulticursor.ts`。

**Interfaces:** `notebookLineNumbers.ts` 导出 `resolveNotebookLineNumbers(configurationService: IConfigurationService, resource: URI, viewType: string): 'on' | 'off'`，返回显式原生配置值，否则只为 BeCoder viewType 返回 on。CellEditorOptions 增加由 notebookEditor 提供的 `resource/viewType` 上下文；新增 `notebookEffectiveLineNumbers` context key 供整本和单元菜单共用，不注册用户设置。

- [x] **9.1 写默认／覆盖红灯。** `becoderTypeDefaultsOnOtherTypesRemainOff`、`explicitNotebookSettingAndCellOverrideWin`、`relativeStyleAndMenuStateFollowEffectiveValue`。`assert.strictEqual(resolveNotebookLineNumbers(defaults, uri, beCoderNotebookType), 'on')`，其他类型默认 off。涵盖 untitled、`.bcnb`、同类型备份，单元重新从 1 计数，Markdown 预览／输出无行号；显式 off、cell inherit/on/off、relative 和设置改变均有断言。先执行 V09 的 test emit 和新 suite，确认缺失类型默认的失败。
- [x] **9.2 实现同一解析。** 用 inspect 区分显式配置与默认 off；保持原生各配置层的既有优先级。五处构造点为 code／markup／renderer／editor pool／multicursor 同步传入上下文；每次切换笔记和设置变化更新 context key。整本 toggle、单元 toggle、勾选条件使用同一有效值，不直接再读全局默认。
- [x] **9.3 验证原生路径。** V09 类型检查与 test emit 后运行新 browser suite 和 V09b 既有 Notebook 符号／大纲 suite；在当前 core 的测试模型中切换整本／单元菜单、显式用户设置及其他 Notebook 类型，断言渲染选项／菜单状态一致。V02 的旧 stage 核心不作为本任务证据；真实界面由负责人使用 V13 最终产物验收。

## Task 10：实现说明、最终 review 与 staged 交付

**Files:** 修改 `extensions/llvm-vs-code-extensions.vscode-clangd/{README.md,DEVELOPING.md}`、`extensions/becoder.notebook/README.md`、根 `README.md/README.en.md` 及实际受影响的当前使用说明／NLS／许可；更新本计划检查框与证据链接。

**Interfaces:** Produces 已实施／有差异／未验证的能力对照、验证台账和负责人验收清单；不新增产品接口。本修订保留的行为均有测试／使用验收入口；已撤回目标以负责人范围决定说明，不能因实现困难继续暗中删减保留项。

- [x] **10.1 对照设计逐条 review。** 以设计 §4–8 五组和 §9 门槛检查生产调用链；分别记录真实服务端、原生消费、编辑／undo 和未验证部分。修复具体问题，重跑受影响检查；不将旧 Stage 4.1 过滤断言整段删除，改成精确允许／禁止能力与原边界保护。
- [x] **10.2 同步用户事实。** 文档解释个人编译设置、普通源码与已打开单元覆盖、相对路径和行号；能力对照写清 clangd 与微软扩展的实际差异、动作适用条件及关闭笔记范围。中英文入口一致，不承诺完整复制微软重构引擎或尚未成立的行为。
- [x] **10.3 冻结最终命令并检查源码。** 按下表和实际新增脚本重新预检，记录完整命令、输入、退出码、失败类别及重跑。V01N、V02–V10 中适用的最终组全绿；旧 V01／V01b 保持历史失败，不重跑要求变绿。新改动使旧证据失效时先补所属检查，再进行最终 client／OI 检查。
- [x] **10.4 最终只读 review 后构建。** 检查需求、逻辑、竞态、所有权、测试、许可和实际运行证据；上一轮 V11→V12→V13 通过，`d-fix-final-stage` 退出 0。本轮追加审查的新代码检查与 staged 构建另记，不以旧构建证明。后续失败按失败层诊断、修复并重跑受影响序列，不自动追加 Setup／包验证。
- [x] **10.5 交付负责人。** 上一轮 staged 产物已交付且负责人明确验收通过。旧失败、新范围协议、原生编辑、源码检查／构建与负责人验收分别列状态；本轮追加修正等待新构建交付，不擅自延用验收。未获专项 D 的 Git 授权前不提交、不推送。

## 验证命令与执行纪律

本节是实施的命令契约，实际退出码另记台账。`test:protocol`／client／run 保留旧路线探测；`test:current-document` 已建立并运行，`test:node` 和原生 harness 已建立并通过；每次运行仍预检实际路径与依赖，不能把缺失入口当作源码失败。所有命令从仓库根执行，二进制从当前 staged 的真实文件预检确认；独立宿主只使用一次性用户数据／扩展目录和自身夹具，不启动日常安装。

| ID | 精确入口／输入 | 预期与时限 |
| --- | --- | --- |
| V01／V01b（历史） | `npm --prefix extensions/llvm-vs-code-extensions.vscode-clangd run test:protocol -- --clangd ../VSCode-win32-x64/data/toolchains/clangd/clangd_22.1.6/bin/clangd.exe --compiler ../VSCode-win32-x64/data/toolchains/ucrt64/bin/g++.exe --gcc ../VSCode-win32-x64/data/toolchains/ucrt64/bin/gcc.exe`；V01b 追加 `--partition-control` | 保留原失败／对照证据；不是新范围必过检查，不重复完整旧路线 |
| V01N（新门槛） | `npm --prefix extensions/llvm-vs-code-extensions.vscode-clangd run test:current-document -- --clangd ../VSCode-win32-x64/data/toolchains/clangd/clangd_22.1.6/bin/clangd.exe --compiler ../VSCode-win32-x64/data/toolchains/ucrt64/bin/g++.exe --gcc ../VSCode-win32-x64/data/toolchains/ucrt64/bin/gcc.exe` | 任务 1 新入口建立后预检；一个实例、多个已打开同名源码／镜像，保留真实 include；语义归属与完整编辑范围分别报告；120s |
| V02 | `node extensions/llvm-vs-code-extensions.vscode-clangd/test/runEditorIntegration.cts --stage ../VSCode-win32-x64` | 预检 stage executable／版本，显式指定生产扩展开发目录；隔离宿主报告原生提供器、单元映射和 undo，禁止 fallback 下载；180s |
| V03 | `npm --prefix extensions/llvm-vs-code-extensions.vscode-clangd run test:node` | 纯配置／身份／适配测试；全部通过；120s |
| V04 | `npm --prefix extensions/danielpinto8zz6.c-cpp-compile-run test` | 实际现有 Runner 测试入口，全部通过；120s |
| V05 | `npm --prefix extensions/becoder.setup test` | PCH／设置／源码准备既有测试通过；120s |
| V06 | `npm --prefix extensions/becoder.gcc-diagnostics test` | 新 bundle 入口包含现有和新增 GCC 测试，全部通过；120s |
| V07 | `npm --prefix extensions/llvm-vs-code-extensions.vscode-clangd run check-ts` | 含共享源码与 Notebook 类型引用的 noEmit 检查；120s |
| V08 | `npm --prefix extensions/becoder.notebook run typecheck`，随后 `npm --prefix extensions/becoder.notebook run build`、`npm --prefix extensions/becoder.notebook test` | 现有和新增身份／执行／ANSI 测试通过；各 120s |
| V09 | `npm run typecheck-client`，随后 `npm run transpile-client`；`npm run test-browser-no-install -- --browser chromium --runGlob vs/workbench/contrib/notebook/test/browser/cellEditorOptions.test.js` | 类型检查与用于测试的 transpile 分开；新原生行号 suite 通过，既有符号 suite 以各自真实 --runGlob 路径追加冻结；各 120s |
| V09b | `npm run test-browser-no-install -- --browser chromium --runGlob vs/workbench/contrib/notebook/test/browser/contrib/notebookSymbols.test.js`；`npm run test-browser-no-install -- --browser chromium --runGlob vs/workbench/contrib/notebook/test/browser/contrib/notebookOutlineViewProviders.test.js` | 原生 Notebook 符号／大纲消费者回归通过；各 120s |
| V09c | `node --test build/lib/test/oiExtensionBoundary.test.ts build/lib/test/settingsLocalization.test.ts` | 当前 build 测试使用 Node 直接运行 TS；新允许能力、仍禁止能力、设置／许可断言通过；120s |
| V10 | `npm run eslint`、`npm run valid-layers-check`、`git diff --check` | lint／层级及工作区空白检查无新增问题；内容检查另含未跟踪普通文件。若未改 CSS 不额外跑 stylelint |
| V11 | `npm run typecheck-client` | 最终代码 client noEmit，通过；120s |
| V12 | `npm run compile-oi-extensions` | 最终所有 OI production bundles，通过；120s |
| V13 | `npm run gulp vscode-win32-x64-min` | 最终 Windows staged 构建，通过；300s |

V09c 入口来自当前 `build/package.json` 的 Node test 脚本，预检 Node 的 TS 支持及两个现有普通文件。V02 在开发宿主运行时记录各扩展真实 development path 和被测代码快照；最终候选的 owner 验收使用 V13 产物，旧 stage 测试不冒充最终构建验收。

每次正式验证在本计划专属 `.superpowers/sdd/2026-12-04-c-cpp-editing-navigation/` 的台账记录：命令、cwd、输入、预检、退出码、原始输出、失败类别、失效检查和重跑。原 `2026-12-04-d-understanding` 仅保留规划证据。外部进程超时必须终止自己的进程树；工具调用按短轮询返回以保持进展沟通，不将 shell 的等待时限误当源代码结果。

## 计划自审与执行衔接

- 设计 §4 对应任务 2–3；§5 对应任务 4；§6 对应任务 1／5／6；§7 对应任务 6；§8 对应任务 7–9；§9 新门槛对应任务 1 和生产路径复验；§10–11 对应任务 10 与全局约束。
- Review Focus 五类均有具名的配置、真实语义、完整事务、单元身份和行号测试；下游沿用同一注册表／配置／真实单元身份，不建设被撤回的跨域接口。
- 单实例受限索引尚未证明隔离，协议镜像尚不证明真实单元／undo；任务 1 失败后只比较当前业务确有必要的隔离，不直接恢复原实例池与工程目标。
- Native 已由负责人选择，本修订亦已审阅通过；按新任务 1 实施并记录实际失败与最小生命周期对照。旧 `task-1-brief.md` 保留原任务快照，本轮使用 `task-1-current-document-brief.md`。必要架构调整按设计 §9 单独审阅，不重新征询执行方式或恢复旧工程目标。

## 原任务 1 实施验证记录（历史证据，2026-12-04）

以下为真实随包 clangd 22.1.6 的协议结果，未接入生产提供器。测试使用自建临时文件和生产托管参数／编译命令构造函数；未运行题解程序。Notebook 场景为带不同原始单元身份的独立镜像，不是原生编辑器／撤销验收。

| 场景 | 实际结果 |
| --- | --- |
| 独立 a.cpp／b.cpp | 查询 a.cpp 的 solve，引用和重命名同时包含两份题解及两份单元镜像。每份文件都有声明 `[1:4,1:9)` 和调用 `[2:20,2:25)` 的改名编辑；坐标为 LSP 从 0 开始、右端不包含。 |
| 独立单元镜像 | 即使目录、basename 和原始单元 URI 都不同，重命名仍编辑上述四份文件；调用层级还会指向另一文件的 main。 |
| 符号身份与搜索 | 四份 solve 的 USR 均为 `c:@F@solve#I#`，id 均为 `D9EB8D402ED1B236`；main／global 也有相同身份。workspace/symbol 只保留一个 solve 位置，不能完整发现同名独立程序。 |
| 真正共享头文件 | shared.h／impl.cpp／use.cpp 的定义、引用及重命名关系正常，改名范围准确包含这三份文件。 |
| 分离实例比较实验 | 四个独立编译单元分别进入新实例时，定义／引用／改名／调用方归属与各自符号搜索均正确；显式共享声明对照组也通过。合并四个独立搜索结果可保留四份位置。此实验不构成生产分区／共享关系识别已验证。 |

V01 两次运行均退出 1，复现隔离失败；V01b（同命令追加 `--partition-control`）最终比较实验中五个对照组通过，但主门槛仍退出 1，不能作为整体通过。对照组首次运行缺少未打开头文件的声明引用，已记录原始失败；最终显式打开该头文件后核对完整范围。`includeDeclaration:false` 实际排除定义及声明，测试改为 true 核对三文件、false 仅核对调用方，没有放宽独立文件隔离断言。

原始响应、每次日志及台账保留在 `.superpowers/sdd/2026-12-04-c-cpp-editing-navigation/`：`isolation-report-original.json`、`isolation-report.json`、`isolation-partition-control-first-report.json`、`isolation-partition-control-report.json` 和相应 transcript。生命周期、C 单元和原生 Notebook 编辑／undo 尚未验证；未打开题解发现也未验证，现已因产品范围调整撤回。原 Task 1 未达到旧门槛，Tasks 2–10 未开始，没有新增语言能力的 staged 构建结果。

原失败后曾提出以下方案：独立语义域最多两个实例池、工作区各域符号目录汇总、按共享声明位置跨域查询。负责人本次决定已撤回这些预设，不再是待确认或待建设的方案。分离实例对照只支持隔离方向，不证明池上限、生产生命周期、跨域关系、规模或内存表现成立。

## 范围修订时的交付快照（历史，当前状态见文首）

| 证据／决策 | 当前状态 |
| --- | --- |
| 旧共享索引隔离门槛 | 真实失败，原始记录保留；不转写为通过 |
| 负责人收缩业务范围 | 已明确决定；删除工程目标，保留当前程序能力和当前文档编辑 |
| 本版设计／实施计划审阅 | 已审阅通过并授权实施；Native 保持 |
| V01N 新范围真实服务端门槛 | 已运行，退出 1；最终 104 项通过、28 项语义归属失败；不接入共享实例生产新能力 |
| 最小当前程序生命周期比较 | 同进程关闭 A 后打开 B：14 项通过、5 项串题；每当前程序顺序重建单个进程：120 项通过、0 项失败；仅协议方向验证 |
| 必要架构调整 | 下节单进程生命周期方案已获负责人认可；生产接入及原生适配待实施 |
| V02 真实单元／原生编辑／撤销 | 未建立宿主、未运行 |
| 新增语言能力生产实施与最终源码检查／staged 构建 | 未开始／未运行；旧 ANSI 构建不能作为证据 |
| 负责人使用验收 | 待最终候选交付，不以设计批准或自动化结果替代 |

本轮增加并运行新协议测试、所属扩展类型检查与必要的生命周期对照。没有改生产语言能力，没有重跑旧完整实验；没有执行最终 client／OI／staged 构建、Git、缓存清理、Setup 或日常实例启动。

## 新门槛结果与最小调整（负责人已认可，2026-12-04）

新增 `test:current-document` 使用生产托管命令构造函数，追加两个随包支持的限制：`--background-index=false`、`--all-scopes-completion=false`，保留自动包含关闭和原工具链边界。一个实例同时打开四份 C++、两份 C 程序及其独立单元镜像；所有程序保留同参数签名、不同类型／值／注释与成员。只运行语言服务器，不编译运行学生程序。

最终 V01N（`v01n-current-document-3`）退出 1，13.82 秒，104 项通过、28 项失败，没有超时或传输失败。该次从 a.cpp 查询 solve 声明，真实返回 cell-a.cpp 的 LSP token `[6:7,6:12)`，a.cpp 正确 token 为 `[6:4,6:9)`；前一次则返回 b.cpp `[6:5,6:10)`，表明目标还随实例运行变化。同名 main 也串题。六份程序的 solve 引用／重命名混入其他题解，global 引用还会混入另一种语言的程序。当前文档过滤后的引用 token、局部遮蔽／改名、补全、签名、文档符号、定义／类型、本地／标准头查看与手动 include 路径检查分别通过；它们不能抵消错误的声明导航和原始编辑归属。

本轮还捕获了真实 `SwapBinaryOperands` 服务端命令的最终 `workspace/applyEdit`，核对它只将对应源码内的 `n + global` 改为 `global + n`；测试始终回复 `applied:false`，只在内存中核对完整结果，不冒充原生编辑或撤销成功。随包服务声明 `completionProvider.resolveProvider:false`，本探测未调用不存在的 resolve 路径；客户端未来仍须保护 resolve／最终编辑入口。资源操作／生产版本与代次／迟到命令拒绝由后续任务继续验证。

严格索引选项的只读核对：真实 `--help-hidden` 把 `--index` 标为 `Obsolete flag, ignored`；同版本 [ClangdMain.cpp](https://github.com/llvm/llvm-project/blob/fc4aad7b5db3fff421df9a9637605b9ca5667881/clang-tools-extra/clangd/tool/ClangdMain.cpp)明确设置 `Opts.BuildDynamicSymbolIndex = true`。结合[上游索引设计](https://clangd.llvm.org/design/indexing)，不能把背景索引关闭当作已打开文件索引的隔离。没有发现可通过现有受支持命令行关闭该动态索引的入口，不继续猜参数或修改随包二进制。

同一新夹具的最小对照（追加 `--active-program-control`，独立报告）退出 0，13.53 秒；这是比较实验的成功，不是把 V01N 改为通过：

| 路线 | 实际结果 | 代价与判定 |
| --- | --- | --- |
| 共享进程，同时服务多份打开程序 | 104 通过、28 失败 | 原始语义归属不成立，不接入生产 |
| 一个进程仅打开 A，关闭 A 后再打开 B | 14 通过、5 失败；B 的声明跳到已关闭的 A，引用／改名同时包含 A/B | 只发 didClose 不足以隔离，不能作为修复 |
| 当前程序切换时结束上一进程，再为新程序启动单个进程 | 六份 C/C++／单元镜像共 120 项通过、0 失败，包括完整改名、命令最终编辑和实际头文件导航 | 支持最小生命周期隔离方向；没有实现生产切换、原生 Notebook 或资源规模验证 |
| 按文档保留多个服务或实例池 | 本轮未建设、未测试资源与生产生命周期 | 可以降低返回已用文档时的冷启动代价，但增加常驻内存和管理范围，不作为默认方案 |

单进程重建对照在本机的“启动至首个文档符号响应并 idle”耗时：四份含 vector 的 C++ 夹具 942–1189 毫秒，两个 C 夹具 104–105 毫秒。这是受控夹具数据，不是大型题解、冷磁盘、Notebook UI 延迟或内存承诺；进程在对照中严格先停止再启动，不存在并行池。

建议审阅的最小生产调整如下，仅改变语言服务生命周期，已批准能力清单不再删减：

1. 继续只持有一个当前程序的服务生命周期；普通源码／真实单元身份变化时，撤销旧请求，结束旧服务，再以新程序最新内容、语言与个人配置启动。回到原程序也重建，不复用含其他程序动态索引的进程。
2. 对当前程序真实 include 的查看与导航照常进行；用户主动编辑头文件时，它成为新的当前文档。后台 UI 查询不能抢占当前程序并导致来回重启；稳定提供器、可见单元符号和主题着色的原生行为须先在 V02 验证，不能静默丢失保留能力。
3. 保留既定身份、内容版本、配置、笔记上下文和服务代次；过期结果／命令整体作废。尚未就绪的语言请求可取消／刷新，不能阻塞编辑文本或引入用户运行等待队列、编辑重放。
4. 不增加工作区扫描、跨域关系、符号汇总、池／LRU、外部设置或二进制。语义隔离仍不代替当前真实文档的完整编辑范围校验。
5. 批准后先扩充 Task 1 为连续 A→B→A、源码→单元→头文件、快速切换与取消／配置变化的真实生命周期门槛，再在 Task 3 接入最小生产实现；Tasks 4–8 的原生提供器与编辑／撤销门槛仍完整保留。原生验证若暴露不可接受的切换／着色回归，提交具体证据，再比较必要的资源策略，不暗中引入池。

需要审阅的实际取舍是：是否接受“按当前程序重建单个服务”及其切换解析等待，作为生产路线。原方案设计 §9 已明确要求架构变化先审阅；当前停止在该边界，未擅自开始生产生命周期修改。四个编译键、GCC 唯一错误来源、Notebook 行号与 ANSI、Runner／CPH／Notebook 执行和 Beacon 仍受原约束保护。

证据目录为 `.superpowers/sdd/2026-12-04-c-cpp-editing-navigation/`：`current-document-report.json` 指向 `current-document-V8hl4s/report.json`；`current-active-control-report.json` 指向 `current-active-control-UTgjqM/report.json`。每次原始请求／响应、stderr、运行命令和退出码分别保存，前两次 V01N 与旧 isolation 报告均保留。首次新探测的比较器把 range 属性插入顺序误作结果顺序，已修正并保留该次原始误报记录；最终失败只按修正后的证据判断。

## 单进程生命周期实施授权

负责人回复“认可”，批准上述当前程序切换时结束旧进程并重建单个服务的路线。继续 Native，不再等待该架构审阅。旧共享实例失败和比较实验保留；先运行 `test:current-document` 追加 `--current-lifetime` 的连续切换／取消／宏配置门槛，再接生产及原生测试。协议门槛不代替生产最新选择、迟到响应和真实单元／撤销验证。

## 2026-12-04 原生后台单元符号门槛（历史等待，已由后续决定解除）

生产当前单服务已接入，真实源码/单元的部分提供器、编辑、GCC 门槛已运行；不是全部完成。独立应用副本的 `v02-background-symbols-1` 退出 1：当前单元符号为 `Node/global/solve(int)/main()`，已打开但未选中的兄弟单元返回 `undefined`。原生整本符号大纲会查询各单元，因此当前服务方案不能证明整本语义符号覆盖。未据此断言后台单元着色失败，也未完成该 UI 验收。

按设计第 9 节，提供具体响应后先确认：①将语义符号明确限定为当前程序块（原生 Notebook 结构条目保持），或②保留整本完整语义符号目标并评审必要的最小补充策略。当前没有获批新增策略，不恢复工程扫描/汇总/实例池，也不擅自缩减目标。详细响应、调用链、独立宿主校验及选项见本计划专属执行目录 `notebook-symbols-decision.md` 与 `progress.md`。

当前普通源码及真实单元的 undo 仍有焦点相关失败待修正；行号已完成初步 browser 红绿与 client 类型检查，菜单/上下文门槛仍待补齐。最终源码矩阵、Windows staged 构建和负责人验收均未完成；历史状态记录仅代表其当时快照。

## 2026-12-04 后台符号范围决定已确认

负责人明确选择“语义符号仅服务当前程序块，保留 Notebook 原生结构条目”。普通源码/当前真实 C/C++ 单元是语义符号与服务目标；Notebook 的结构、Markdown 标题和单元条目保留，不承诺未选中程序块的完整语义符号列表。不得借此撤回当前程序块的符号/导航/着色/编辑/undo 或生命周期要求。不增加实例池、后台语义扫描或跨域汇总。

`v02-background-symbols-1` 的原始失败继续保留，代表已撤回的整本语义符号目标；不能改为通过。新当前范围单列断言：后台请求不抢占服务，当前单元符号继续有效；对应 native UI/生命周期仍继续验证。本决定解除上述范围等待，Native 实施继续。
