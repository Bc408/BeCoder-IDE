# Runner／CPH 控制协议收敛 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans（建议主代理连续实施）或 superpowers:subagent-driven-development，按负责人选定方式逐任务执行。Steps use checkbox (`- [x]`) syntax for tracking.

**Goal:** 将 `runner-input.exe` 的控制协议收敛到 Runner 的唯一实现，修正直接相关的握手、取消、计时与清理边界，保留各运行入口职责。

**Architecture:** Runner 提供已监听的请求私有控制会话，通过现有扩展 API 暴露给 CPH。CPH 使用独立学生程序执行模块拥有 spawn／stop、输出与样例计时；编译和 Python checker 继续使用现有通用执行器。

**Tech Stack:** TypeScript、Node net／child_process、现有 Windows helper、node:test、React／JSDOM、Runner webpack、CPH 现有构建与 Gulp。

**Spec:** [已确认书面设计](../specs/2026-12-01-runner-cph-control-protocol-design.md)。源码、所属检查、回归和复核已完成，最终 client／OI 与 Windows stage 已通过；负责人已验收通过，并于 2026-12-01 授权本地提交及推送 `BeCoder_Perf`。

验收更新（2026-12-01）：stage 首次失败及本地 Electron 归档重跑成功的记录均保留。下文执行快照和原阶段约束用于追溯，验收与 Git 授权以本段及负责人最新指令为准；负责人整体验收不代表逐项异常均已人工复现。

## Global Constraints

- 继续当前 `BeCoder_Perf@87fc77e2e548df670c4f0d408bdd8625c6cf5ef7`，保留设计文档；不提交、推送、建 PR 或发布。
- 保持 2.2.1；不新增依赖，不修改原生 helper 线协议，不新增 `resumed`。
- `started` 只表示暂停进程就绪；写 `G` 只表示请求恢复，不宣称已证明 `ResumeThread` 成功。
- BC 提示保持在放行前；`beforeProgramStart` 保持在创建 ConPTY 之前，不能移到 `started` 回调。
- CPH 保留先保存源码、每流 16 MiB 输出限额、cwd／env、独立 stdout／stderr、checker 和既有裁决优先级。
- Notebook 保留预置写入能力、合并输出、程序组编译复用与各输入独立进程；不引入 CPH 的学生裁决锁或 exit 后收尾策略。
- 协议启动期限唯一且为 15 秒；控制通道排空最多 1 秒；CPH 收到 exit 后 helper 收尾期限另为 1 秒，不计入学生运行上限。
- 正常完成优先使用 helper `runMs`；缺失则使用明确标记来源的单调观测值，非法值必须失败；放行前停止不编造 0ms。
- 非用户取消不能触发批次 AbortSignal；helper 进程退出码不得冒充学生程序退出码。
- preflight、验证台账与失败分类遵循 AGENTS.md；最终 client／OI／stage 外部时限分别为 120／120／300 秒。
- 不安装依赖、不改用户环境变量、不启动产品 GUI、不做 package／Setup 验证。构建成功后交负责人运行验收。

## Review Focus

- `beforeResume` 同步取消、抛错或误传 async：禁止 `G`，不得产生未处理拒绝；Task 1 验证实际管道字节。
- exit 先到、输出与 close 晚到：立即停止学生计时，继续收集并约束输出；Task 2 验证不误超时和晚输出超限。
- 学生退出后取消待启动／正在运行的 checker：学生事实保留，checker 与样例仍可取消；Task 2 覆盖两种顺序。
- `dispose` 拒绝与旧会话晚回调：错误可见，不能通过或污染新运行；Task 1／2 分别验证会话和执行器边界。
- 缺少运行耗时：扩展到 webview 全链不转成 0ms，真实 0ms 仍显示；Task 2 加渲染断言。

## 共同接口

以下类型由 Runner 的 `src/runnerInputControl.ts` 定义；CPH 的 `src/toolchain.ts` 声明相同的窄结构，不跨扩展 import 源文件。保留现有所有业务 API 字段，不全面重写 evidence 类型。

```ts
interface RunnerInputRequest {
	readonly executable: string;
	readonly inputPath?: string; // 缺省使用 --interactive
	readonly mergeOutput?: boolean;
}
interface RunnerProgramResult { readonly exitCode: number; readonly runMs?: number }
interface RunnerInputFailure {
	readonly kind: 'listen' | 'startup-timeout' | 'protocol' | 'connection' |
		'helper' | 'callback' | 'spawn' | 'drain';
	readonly message: string;
	readonly stage?: string;
	readonly code?: number;
}
interface RunnerInputCallbacks {
	readonly beforeResume?: (pid: number) => void;
	readonly canResume: () => boolean;
	readonly onResumeRequested?: () => void;
	readonly onProgramExit?: (result: RunnerProgramResult) => void;
	readonly onFailure: (failure: RunnerInputFailure) => void;
}
interface RunnerInputOutcome {
	readonly program?: RunnerProgramResult;
	readonly failure?: RunnerInputFailure;
	readonly stopped: boolean;
}
interface RunnerInputSession {
	readonly launch: { readonly file: string; readonly args: readonly string[] };
	armStartupTimeout(): void;
	stop(): void;
	fail(error: Error): void; // 调用者的 spawn 失败；不修改用户 signal
	result(): Promise<RunnerInputOutcome>;
	dispose(): Promise<void>;
}
type CreateInputSession = (request: RunnerInputRequest,
	callbacks: RunnerInputCallbacks) => Promise<RunnerInputSession>;
```

内部工厂签名为 `createRunnerInputSession(helperPath: string, request: RunnerInputRequest, callbacks: RunnerInputCallbacks): Promise<RunnerInputSession>`。工厂返回前完成监听；监听失败时自行释放尚未返回的资源。公开 `RunnerCompilerApi.createInputSession` 由 Runner 激活函数绑定自身的 `dist/runner-input.exe`，调用者只消费 `launch`，不访问管道或原始网络对象。

## Task 1: 唯一控制会话与 Runner／Notebook 接入

**Files（相对 Runner 扩展目录 `extensions/danielpinto8zz6.c-cpp-compile-run/`）：**
- Modify: `src/runnerInputControl.ts`、`src/extension.ts`、`src/runnerProcess.ts`、`src/notebookProcess.ts`。
- Test: `test/runnerInputControl.test.ts`、`test/runnerProcess.test.ts`、`test/notebookProcess.test.ts`；按需更新同目录现有消费替身。

**Interfaces:** 产出共同接口及内部工厂；Runner／Notebook 的公开业务请求和结果签名保持。CPH 的 Task 2 直接消费已确定工厂。

- [x] 添加共享协议 RED：分片 started、多个各自不超过 4096 的合法消息合并超过 4096、单条完整／残余超限、null／数组、unsafe pid、uint32 边界、空 stage、非法 runMs、重复／未知／乱序、额外字段与旧 exit 缺少 runMs。
- [x] 添加握手 RED：`beforeResume` 内停止／取消／抛错／返回 thenable，实际 `G` 字节数均为 0；正常路径恰好一次 `G`，通知顺序为准备 → 写请求 → 请求放行通知。写返回 false 不误作失败；回调拒绝被接住。
- [x] 添加生命周期 RED：提前关闭、缺少 exit、残余未结束、第二连接、启动超时、重复 arm 只产生一次期限、exit 同步通知先于排空、exit 后失败保留 program、重复释放共享结果、释放后无业务回调。
- [x] 编译所属测试后运行新增用例，记录真实失败；不能将入口、依赖或与目标行为无关的编译错误当作期望 RED。
- [x] 实现唯一解析状态与共同接口：按每条消息检查长度；严格字段／顺序校验；准备返回后同步复核 `canResume`、停止／失败／释放与连接状态再写 `G`。运行时拒绝 thenable 并接住其拒绝，弥补 TypeScript `() => void` 可接收 async 函数的限制。
- [x] 将停止与失败分开，保存首次协议失败且最多通知一次；`onFailure` 自身抛错也不能逃逸或递归。合法 exit 先保存 program 再同步通知；结果读取缓存排空 Promise，释放缓存清理 Promise，预期关闭不新增错误。
- [x] Runner 激活 API 绑定 helper 路径；`runPty` 使用同一内部工厂。取消覆盖本次控制会话；失败只停止闭包中本次 PTY，清理 active 引用时检查身份。保留 ConPTY 前横幅与非 PTY、源码捕获、发布行为。
- [x] Notebook 接入同一工厂；`beforeResume` 保留 phase 通知，放行请求后开始自身计时；同步 phase 回调取消时不得放行。独立保存协议失败，内部 abort 仅用于停止传输；按原优先级得到业务结果，清理错误用现有 `cleanupError`。不套用 CPH 的 exit 后终止策略。
- [x] 新增 BC／Notebook 回归：提示在放行前、准备回调取消无 G、协议失败不伪装用户取消、合并输出与程序组复用。运行 Task 1 定向及 Runner 全套测试，记录 GREEN 和真实资源测试／skip 数量。

## Task 2: CPH 学生执行适配、计时与最小展示修正

**Files（相对 `extensions/becoder.cph/`）：**
- Create: `src/inputExecution.ts`、`test/inputExecution.test.ts`、`test/executionBoundaries.test.ts`；新增前阅读同目录至少两个现有文件的头部、import 和测试惯例。
- Modify: `src/toolchain.ts`、`src/execution.ts`、`src/judgeView.ts`、`webview/types.ts`、`webview/CaseView.tsx`。
- Test: `test/execution.test.ts`、`test/ojWorkflow.test.ts`、`test/extension.test.ts`、`test/focus.test.ts`、`test/webview.test.ts`；用搜索核对所有 `inputHelper` 构造及 Runner API 替身。
- Localization: `l10n/bundle.l10n.zh-cn.json`，仅同步新增依赖不可用错误；无布局或无关文案调整。

**Interfaces:**
- `CphExecutionOptions.inputHelper` 替换为 `createInputSession: CreateInputSession`。
- 新模块导出 `CphInputRequest`：`createInputSession`、`executable`、`inputPath`、`cwd`、`env`、`timeoutMs`、`signal`、`onStarted: () => void`、可选 `onOutput: (stream: 'stdout' | 'stderr', bytes: Buffer) => void`。
- 导出 `runCphInput(request: CphInputRequest): Promise<CphInputExecution>`；`CphInputExecution extends SampleExecution`，增加 `started: boolean` 和可选字段 `durationSource: 'helper' | 'observed'`、`programResult: RunnerProgramResult`、`executionError: RunnerInputFailure`、`cleanupError: string`、`terminationUnconfirmed: boolean`，保留不完整结果。最后一个字段明确停止后未收到 close，不能声称操作系统已终止进程。
- `JudgeRun.samples[].result` 使用 `CphInputExecution`；compile／checker 继续使用 `SampleExecution`。可选 `JudgeRun.error` 保留请求级清理诊断，在 UI 摘要中清洗并限长展示，不丢弃已经完成的样例。`started` 兼容字段仅表示已请求放行，不声称真实恢复成功；`judgeSample` 不改既有优先级。
- `UiResult.time` 与 webview `Case.result.time` 改为可选数值，直接传 `durationMs`。缺失值显示 `—`，有数值的 0 显示 `0ms`，超时沿用现有文案。

- [x] 使用现有 EventEmitter／PassThrough／真实共享会话配假 helper 增加 RED；Task 1 编译产物只供测试 require，产品不跨扩展导入。验证就绪前／准备内取消无 G、请求放行后取消恰一次 G；`onStarted` 与 `sample-started` 均在请求放行后发出。
- [x] 添加定时 RED：helper `runMs: 12.5` 原样采用且来源 helper；缺值为 observed；非法值失败；放行前停止无耗时；停止后晚 exit 不覆盖停止时观测耗时。exit 后延迟 close 超过学生上限但小于 1 秒，不误超时。
- [x] 添加竞态 RED：取消／运行超时先于 exit 不可通过；exit 先于取消，学生结果不追加取消；exit 后额外输出仍计入每流 16 MiB 上限。helper code 为 0 但没有合法程序 exit，仍为基础设施错误；启动超时不是样例 time-limit。
- [x] 添加清理 RED：exit 后 helper 不结束，1 秒收尾触发明确错误；通道错误与 dispose 拒绝可见且不通过；连续运行期间旧回调不污染新结果。错误与取消保持独立，正常 exit 事实不因清理异常丢失。
- [x] 添加 checker RED：学生完成后、checker 启动前取消，以及 `onCheckerStarted` 内取消，学生 exitCode／耗时／来源不变，checker 与样例 cancelled，下一样例不启动；保留原 Python 环境与限额。
- [x] 添加 UI RED：缺失 time 显示 `—` 而非 `0ms`；实际 0ms 与普通耗时仍显示；新增 API 缺失走本地化错误，不拼 helper 路径兜底。
- [x] 所属编译后运行新增用例并记录 RED，再实现 `runCphInput`：只通过共享会话处理协议，自行持有 helper 子进程、输出、同步学生执行状态和单调计时；共享失败走独立停止通道。
- [x] 学生状态同步锁定 exited 或 stopping；请求放行通知开始唯一运行期限，exit／停止／失败立即清表；正常 exit 后移除或屏蔽学生取消监听，保持批次 signal 可继续取消 checker。output-limit／基础设施失败仍能阻止通过。
- [x] 完整正常结果用 helper 耗时；兼容缺值时观测截至 exit；不完整执行观测截至首次停止／失败。晚到 helper 结果仅补 `programResult`，不覆盖最终停止原因与观测耗时；`launchError` 映射可见错误并使原判题函数拒绝通过，原始原因与 cleanupError 分别保留。
- [x] 从 `execution.ts` 删除原 `runWithInput` 的 net／UUID／JSON 和重复启动期限；删除通用 `runProcess` 仅供 helper 使用的 `clockReady` 参数，调整编译调用，保留编译器／checker 的原进程树停止与运行期限。
- [x] `judgeView` 通过激活 API 注入工厂且检查存在；删除同级扩展路径拼装。更新全部构造和替身、耗时传输及本地化；不改变 evidence 发布不阻塞清理的既有包装。
- [x] 运行新模块、执行／checker／webview 定向回归，再跑 CPH 全套测试与生产构建，记录 GREEN；保留真实 EOF、stderr、退出 125、cwd、源码快照、session 清理、多次运行与 checker 环境回归。

## Task 3: 集成验证、只读审查与 Windows stage

**Files:** 必要时仅更新受影响的当前说明；本计划记录执行状态，详细台账和日志放 `tmp/runner-cph-control-protocol-20261201/`，不新建历史阶段体系。

- [x] 完成下方命令 preflight，逐项记录 cwd、入口、配置、模块、输入、预期输出与时限。测试会生成 out-test、webpack／webview 输出；不手改、清空依赖或生成目录。
- [x] 使用已存在的 GCC 编译当前 helper 到本轮生成目录；测试环境仅作用于子进程，不修改用户／系统环境。不得用安装中的旧 helper 冒充本次源码结果。
- [x] 按 Task 1 → Task 2 顺序完成 RED／GREEN；两个扩展输出目录可独立使用，但 CPH 测试必须消费本轮 Runner 编译产物，不并发改写同一输出目录。
- [x] 最终 owning 类型检查、两扩展测试与生产构建、变更普通文件定向 lint、`git diff --check`；发现失败记录原始命令、退出码和类别，修复后重跑最小失效检查，再补齐最终矩阵。
- [x] 主代理作只读完整复核；新代理独立检查设计覆盖、逻辑、竞态、资源、普通路径回归、证据真实性与许可证边界。修复具体阻断项并重跑受影响检查；所有审查在最终 stage 前完成。
- [ ] 确认 stage 目标与待保留数据，使用仓库正常构建，不删除或搬移用户资产。顺序执行 client 类型检查、OI 扩展编译、Windows staged build，外部时限 120／120／300 秒。
- [ ] stage 成功后停止后续动作，交付 stage 路径和精确检查结果。负责人验收 BC 输入／提示／取消、CPH 正常／超时／取消／checker、多次运行和 Notebook 合并输出／程序组；尚未进行的 GUI 验收明确标注。

## 验证命令与资源前置

以下入口已完成只读 preflight，源码检查与真实资源探针的结果见下方执行快照；最终 client／OI 已顺序通过，stage 首次失败后按已验证的本地归档路径重跑。所有命令 cwd 为仓库根，除 stage 外单条源码检查上限 120 秒，stage 为 300 秒。`exec_command.yield_time_ms` 仅控制返回时间，不能当作总时限；`tmp/runner-cph-control-protocol-20261201/validate.cjs` 按墙钟截止停止本次进程树并保留超时与输出记录。Windows 上所有 npm 请求固定使用 `npm.cmd`，避免误用扩展名为空的 POSIX shim。

当前不存在默认 `../VSCode-win32-x64`。真实 GCC 已确认位于 `C:/Users/Bc/Desktop/BeCoder/Check221-1201/data/toolchains/ucrt64/bin/`。只读使用该编译器，不改其安装；执行仓库现有命令编译当前 helper：

```powershell
node build/win32/build-runner-input-helper.mjs "C:\Users\Bc\Desktop\BeCoder\Check221-1201\data\toolchains\ucrt64\bin\g++.exe" ".build/runner-cph-control-protocol/runner-input.exe"
```

该命令只生成本轮 helper，内部编译期限 120 秒。给测试子进程传以下环境，均不写入用户／系统环境；`BECODER_RUNNER_TEST_ROOT` 保持 root cwd 对应的默认本轮输出路径：

```text
BECODER_TEST_TOOLCHAIN_ROOT=C:\Users\Bc\Desktop\BeCoder\Check221-1201\data\toolchains\ucrt64
BECODER_NOTEBOOK_COMPILER=C:\Users\Bc\Desktop\BeCoder\Check221-1201\data\toolchains\ucrt64\bin\g++.exe
BECODER_NOTEBOOK_HELPER=C:\Users\Bc\Desktop\BeCoder\BeCoder_maintenance\.build\runner-cph-control-protocol\runner-input.exe
```

| 顺序／用途 | 精确命令 | 输入与输出 |
| --- | --- | --- |
| Runner 类型 | `node node_modules/typescript/bin/tsc6 -p extensions/danielpinto8zz6.c-cpp-compile-run/tsconfig.json --noEmit` | Runner 类型，无输出 |
| Runner 测试编译 | `node node_modules/typescript/bin/tsc6 -p extensions/danielpinto8zz6.c-cpp-compile-run/tsconfig.test.json` | 生成该扩展 out-test，供两扩展测试使用 |
| Task 1 定向 | `node --test extensions/danielpinto8zz6.c-cpp-compile-run/out-test/extensions/danielpinto8zz6.c-cpp-compile-run/test/runnerInputControl.test.js extensions/danielpinto8zz6.c-cpp-compile-run/out-test/extensions/danielpinto8zz6.c-cpp-compile-run/test/runnerProcess.test.js extensions/danielpinto8zz6.c-cpp-compile-run/out-test/extensions/danielpinto8zz6.c-cpp-compile-run/test/notebookProcess.test.js` | 使用上述测试进程环境 |
| Runner 全测试 | `node --test "extensions/danielpinto8zz6.c-cpp-compile-run/out-test/extensions/danielpinto8zz6.c-cpp-compile-run/test/*.test.js"` | 不调用会先删除 out-test 的 npm test |
| Runner 生产包 | `npm.cmd --prefix extensions/danielpinto8zz6.c-cpp-compile-run run vscode:prepublish` | webpack；生成 dist |
| CPH host 类型 | `node node_modules/typescript/bin/tsc6 -p extensions/becoder.cph/tsconfig.json --noEmit` | host 类型，无输出 |
| CPH UI 类型 | `node node_modules/typescript/bin/tsc6 -p extensions/becoder.cph/tsconfig.webview.json` | 配置已有 noEmit |
| CPH 生产输出 | `npm.cmd --prefix extensions/becoder.cph run vscode:prepublish` | host、parser 和 webview；webview 测试前必须完成 |
| 跨扩展测试前置 | `node node_modules/typescript/bin/tsc6 -p extensions/becoder.oj-connect/tsconfig.test.json` | 仅生成 CPH 现有测试消费的 OJ out-test |
| CPH 测试编译 | `node node_modules/typescript/bin/tsc6 -p extensions/becoder.cph/tsconfig.test.json` | 生成 CPH out-test |
| Task 2 定向 | `node --test extensions/becoder.cph/out-test/test/inputExecution.test.js extensions/becoder.cph/out-test/test/execution.test.js extensions/becoder.cph/out-test/test/webview.test.js` | 使用上述测试进程环境，记录实际执行与 skip；新增执行器边界另由全套及纯边界请求运行 |
| CPH 全测试 | `node --test "extensions/becoder.cph/out-test/test/*.test.js"` | 需本轮 Runner／OJ 测试输出及 CPH 生产输出 |
| diff 检查 | `git diff --check` | 仅证明已跟踪改动的空白格式；新增文件另作内容检查 |
| 原生 ConPTY 探针 | `.build/electron/BeCoder.exe extensions/danielpinto8zz6.c-cpp-compile-run/test/runnerInputProbe.cjs .build/runner-cph-control-protocol/runner-input.exe C:/Users/Bc/Desktop/BeCoder/Check221-1201/data/toolchains/ucrt64/bin/g++.exe` | 仅子进程 `ELECTRON_RUN_AS_NODE=1`；真实 node-pty／helper，进程自然退出，无产品 GUI |
| 最终 client | `npm.cmd run typecheck-client` | 根 scripts 的固定入口，120 秒 |
| 最终 OI | `npm.cmd run compile-oi-extensions` | 全部内置 OI 扩展生产产物，120 秒 |
| 最终 stage | `npm.cmd run gulp vscode-win32-x64-min` | 同级 `VSCode-win32-x64`，300 秒；成功后交付并停止 |

定向 lint 使用实际存在的 `node_modules/.bin/eslint.cmd`；根 `npm run eslint` 不消费路径参数，不能冒充定向检查。最终枚举下列计划改动中的现存普通 TS／TSX 文件，传给 `eslint.cmd --config eslint.config.js --max-warnings 0`，删除或未实际改动项不作为输入：

- Runner：`src/runnerInputControl.ts`、`src/extension.ts`、`src/runnerProcess.ts`、`src/notebookProcess.ts`、`test/runnerInputControl.test.ts`、`test/runnerProcess.test.ts`、`test/notebookProcess.test.ts`、`test/compilerApi.test.ts`、`test/runnerInputProbe.cjs`。
- CPH：`src/inputExecution.ts`、`src/toolchain.ts`、`src/execution.ts`、`src/judgeView.ts`、`webview/types.ts`、`webview/CaseView.tsx`、`test/inputExecution.test.ts`、`test/execution.test.ts`、`test/executionBoundaries.test.ts`、`test/ojWorkflow.test.ts`、`test/extension.test.ts`、`test/focus.test.ts`、`test/webview.test.ts`。

枚举结果须记录为实际绝对路径列表和完整调用；这是正式 lint 前冻结输入的步骤，不得把目录、删除路径或不存在的新文件直接传入。本批不改 CSS 和 `src/vs` 分层；若实际范围变化使额外检查必要，先修订并预检清单后执行。新增／修改的本地化 JSON 以 `JSON.parse` 校验，并核对对应英文键。

真实资源用例必须明确通过或报告阻塞，不能将自动 skip 算作真实验证；缺少用户 `.gch` 的既有可选 PCH 用例按原规则记录 skip，不自动生成用户 PCH。C++ helper／Node-pty 的运行事实只从实际执行输出得出，不能由模块文件存在推断。

## 执行方式与停点

实际实施采用冻结窄接口、互斥文件所有权：主代理持有共享协议及 Runner 编译／测试输出，适配代理只写 Runner／Notebook 消费入口及测试，CPH 代理只写 CPH 子树。各适配源码可独立推进；跨扩展测试在本轮 Runner 输出冻结后运行。由同一独立代理只读复核最终改动，主代理复核并修复具体问题，所有源码和测试写入在最终 client → OI → stage 之前结束。

## 执行快照（最终构建前）

- Task 1／2 的协议、适配、展示与审查回归已完成 RED → GREEN，原始失败、修复、重跑命令及退出码保存在 `tmp/runner-cph-control-protocol-20261201/ledger.jsonl`，不把测试编译或命令入口错误算作行为 RED。
- Runner 最终全套 **214/214**；CPH 最终全套 **192 通过／1 跳过**，唯一跳过为工具链中没有用户生成 `.gch` 的既有可选测试。CPH 最后仅修正边界测试的类型／lint 写法，已重新编译并通过纯边界 **23/23**，生产源码未变。
- 共享协议套件 **43/43**；Runner 适配审查回归 **7/7**，包含 Notebook `child-close → control-drain → program-exit`；CPH 视图 **40/40**；真实 ConPTY／helper 探针 **15 项通过**、自然退出 code 0。真实测试均消费本轮源码构建的 helper。
- Runner 类型／生产构建、CPH host／UI 类型／生产构建通过；22 个变更普通 TS／TSX／CJS 文件的最终 lint 零警告，探针语法与本地化 JSON 校验通过。`git diff --check` 在文档最终更新后再运行。
- 独立审查最初提出六项 Important 和一项 Minor；已逐项修复并增加回归，同一审查代理已确认全部关闭、无新阻断项，可以进入最终验证。主代理已完成需求、逻辑、竞态、代码、覆盖及真实执行证据的只读复核。操作系统拒绝终止仅有故障注入证据，不能据此声称真实拒绝终止已验收。
- 最终 client 类型检查 exit 0（11.422 秒），OI 扩展编译 exit 0（54.105 秒）。首次 stage 在 `package-win32-x64` 报 `TypeError: fetch failed`，exit 1（131.761 秒，未超时）；应用代码 bundle 已通过，未得到成功 stage。日志缺少失败 URL，不能断言具体网络请求。
- 构建资源诊断确认 `@electron/get` 即使命中 ZIP 缓存仍获取远端 `SHASUMS256.txt`。本机 Electron 43.7.3 ZIP 的 SHA-256 与 `build/checksums/electron.txt` 一致；仓库已有 `BECODER_ELECTRON_ARCHIVE` 本地解析入口的直接验证通过，ZIP／校验文件均为 200 且哈希一致。远端探针随后也为 200。本次仅对 stage 子进程设置该归档路径，保持原构建命令和 300 秒期限，不改产品源码或用户环境。
- stage 重跑结果由台账与交付回复记录；本文件保留重跑前快照，成功后不再改写文档或开展后续检查。GUI、package／Setup 与负责人运行验收不在本快照完成范围。

本计划不包含 Git 提交、推送、Setup 或发布。实施期间正常失败诊断、范围内修复与重跑直接进行；遇到无法由当前源码／已确认设计确定的外部行为，遵循 AGENTS.md 报告具体缺口。
