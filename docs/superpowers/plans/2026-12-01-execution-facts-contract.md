# Runner／CPH／Notebook 执行事实契约 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking. 本计划建议 Native，由主代理连续实施，随后安排只读独立审查；执行方式由负责人选择。

**Goal:** 三入口通过一个纯类型契约报告真实执行事实，Beacon 按现有格式准确保存，消除事件别名、宽泛对象和计时回退，并修正回归证实的记录错误。

**Architecture:** `src/typings/becoder-execution.d.ts` 是观察载荷与源码快照的唯一类型来源；运行、判题和必要清理由各执行拥有者继续控制。三入口与 Beacon 适配器协同迁移，适配器只投影事实；保存异步完成，不参与运行槽和执行目录的生命周期。

**Tech Stack:** TypeScript 环境声明与 `import type`、Node child_process／现有控制会话、node:test、Runner webpack、CPH 现有构建、Gulp Windows staged build。

**Spec:** [已批准设计](../specs/2026-12-01-execution-facts-contract-design.md)。负责人已批准并选择 Native；源码、所属检查、回归和复核已完成，最终 Q13／Q14／Q15 均通过。负责人已验收通过，并于 2026-12-01 授权本地提交及推送 `BeCoder_Perf`。

验收更新（2026-12-01）：Q15 Windows stage 退出 0，耗时 168053 ms；Notebook 集成修复前的 Q14 失败证据仍保留。下文构建前快照、复选框及原阶段约束用于追溯，当前验收与 Git 授权以本段及负责人最新指令为准；不据整体验收推断逐项故障均已人工复现。

## Global Constraints

- 继续 `BeCoder_Perf@87fc77e2` 的当前工作树，保留上一批 Runner／CPH 控制协议的已验收、未提交改动及其台账；不提交、推送、创建 PR 或归档。
- 保留 `start → event → finish` 调用形态；共享模块名为 `becoder-execution`，只提供类型，不引入 Beacon、Node、VS Code 服务或模型 SDK 运行时依赖。
- 执行层拥有编译、程序控制、停止、输出、判题和清理。共同契约不统一执行引擎、控制会话 API 或公开业务结果。
- 请求恢复只表达请求边界；不新增 native 协议或恢复成功确认，不把 UI running、helper spawn／退出当成学生执行／退出。
- CPH 保留取消 → 输出超限 → 超时 → 运行错误 → 比较顺序，以及自定义 checker、stderr 策略、预算和输出限额。
- 耗时为有限非负毫秒数；编译、程序、checker 和整批耗时不互相回退。未知缺失，真实测得的 0 可以保留；首次停止冻结值不被迟到 helper `runMs` 覆盖。
- 保留 Notebook 预置写入能力、每程序一次编译、每输入独立进程、失败继续和 Stop 全批语义；保留 Runner 非 PTY 分支。
- Beacon 不新增持久 status、schema 或版本，不迁移旧记录；保留来源差异、独立字段前缀、Unicode、上游省略标记和 32,768 UTF-8 字节单条上限，以及队列、历史、采集资格和模式权限。
- checker 仅持久既有 `check` 和检查配置失败／检查执行失败／检查取消的固定类别概要；不保存 checker 路径、代码、配置、命令或原始诊断，不直接转存混有这些信息的结束 message。
- 观察、整理和发布失败不影响运行、停止或清理；每动作至多一次采集失败通知，不重试；发布延迟不占运行槽，不污染后续记录。
- 不删除非 PTY、Beacon 旧入口或 OJ 能力，不做 UI／文案改版、安装协议、体积优化或性能承诺；版本、依赖、授权与来源声明保持。
- 遵循 AGENTS.md 的预检、台账和失败分类。最终 client／OI／stage 外部时限分别为 120／120／300 秒；最终 source checks 后构建一次 Windows stage，交负责人运行验收，不自动 GUI、package verifier 或 Setup。

## Review Focus

- 学生 exit 0 后协议／dispose 失败：学生结果和耗时仍真实，本地原错误／裁决不变；Task 2 的三入口实际拥有者 → Beacon 回归验证。
- 首次停止与迟到退出交错，且取消／OLE／超时并存：保留真实退出和冻结耗时，采用各拥有者原优先级；Task 2 的竞争与组合回归验证。
- checker 原始异常和请求目录清理失败同时发生：两类事实均可见，持久记录不包含 checker 私有文本；Task 2 的组合故障及哨兵回归验证。
- 一条记录尚未保存，下一次运行已开始，旧回调又到达：新运行取得运行槽，记录身份和输出隔离；Task 3 的真实拥有者回归验证。
- Notebook 的输入序号、单元位置、旧程序序号不同，且存在空输入／缺失单元 ID：每程序只编译一次，不猜补身份，不把后续输出附给前一输入；Task 2 的分组回归验证。

---

## 理解证明与实施边界

BeCoder 为 OI／ICPC 提供本地 C／C++ 工作流；Runner、CPH、Notebook 独立于 Beacon 运行。上一批已收敛 Runner 控制会话，本批只收紧观察载荷与事实投影。当前 `executionResults.ts` 的观察参数为 `unknown`，CPH `toolchain.ts` 重复定义快照／观察接口，`beaconEvidence.ts` 仍接受旧别名并猜测计时与结果；这些是本批拥有的边界。

本批必须区分已确认设计、现有源码和新增验证结果。静态发现的“退出后错误掩盖学生结果”等问题，须先由真实拥有者到实际适配器的失败回归证实，不能仅改手工事件测试后宣称已修复。上批源码及 stage 验收不是本批证据；自动测试、staged build 和负责人实际运行验收分别记录。

本轮已获准按 Native 实施下列任务；不重写历史计划、前批台账或验收快照。

## 文件责任与协作顺序

下文缩写仅用于文件列表：`R` = `extensions/danielpinto8zz6.c-cpp-compile-run`，`C` = `extensions/becoder.cph`，命令全部从仓库根执行。

| 文件 | 责任 |
| --- | --- |
| 新 `src/typings/becoder-execution.d.ts` | 纯类型、事件判别联合、计时依据与身份 |
| 新 `R/test/executionContract.typecheck.ts`；R／C 各生产和测试 tsconfig；`eslint.config.js` | 编译期正反例、显式纳入声明、新文件的已有 BeCoder 版权规则匹配 |
| `R/src/compilationSnapshot.ts`、`executionResults.ts`、`extension.ts` | 类型重导出、可选观察隔离、扩展 API 类型衔接 |
| `R/src/runnerProcess.ts`、`notebookProcess.ts` | 从实际执行边界产出事实，保留公开请求和业务结果 |
| `C/src/toolchain.ts`、`inputExecution.ts`、`execution.ts` | 共用声明，学生执行与 checker／批次收尾分离 |
| `R/src/beaconEvidence.ts` | 有限联合投影、独立快照、现有容量和发布规则 |
| R／C 拥有者 tests | 当前业务保护、跨模块回归、故障隔离；不改生成输出 |
| `docs/beacon/foundation-design.md`、`implementation-status.md` | 仅在实现和验证后更新当前技术债与实现事实 |

Task 1 → Task 2 → Task 3 → Task 4。Task 2 的接口迁移作为一个协同单元，不为并行拆分引入兼容双协议；只读调查和审查可以并行，同一文件仅一名实现者写入。

## 任务间接口决定

以下是 Task 1 产出的准确字段约定；具体声明按环境模块惯例编写，不引入运行时实现。所有载荷字段使用 `readonly`，数组只读；合法数值和索引仍须由拥有者／现有运行时边界保证，类型不能证明这些值。

| 导出类型 | 字段与有限取值 |
| --- | --- |
| `CompilationSourceSnapshot` | 保留 `originalPath, canonicalPath, path, bytesBase64, sha256: string`；`capturedAt, byteLength: number` |
| `ProcessExit` | `{ kind: 'code'; code: number }` 或 `{ kind: 'signal'; signal: string }`，另一分支字段为可选 `never`；缺失用外层可选字段表达，不能传空对象 |
| `ProgramExit` | `ProcessExit` 与 `{ helperRunMs?: number }` 的交叉；迟到 helper 测量可保留在退出事实，但不替换冻结的程序耗时 |
| `ExecutionStopFacts` | `cancelled, timedOut, outputLimitExceeded: boolean`；`effectiveReason?: 'cancelled' \| 'time-limit' \| 'output-limit'`，由拥有者确定 |
| `CompileDuration` | `{ ms: number; basis: 'runner-spawn-to-close' \| 'notebook-spawn-to-close' \| 'cph-request-to-settled' }` |
| `ProgramDuration` | `{ ms: number; basis: 'helper-resume-to-exit' \| 'observed-resume-to-exit' \| 'observed-resume-to-first-stop' \| 'direct-spawn-to-close' }` |
| `ExecutionScope` | `{ kind: 'batch' }` 或 `{ kind: 'input'; index: number }` |
| `ExecutionDiagnostic` | 常规分支为 `{ scope: ExecutionScope; stage: 'prepare' \| 'compile-start' \| 'program-start' \| 'protocol' \| 'cleanup'; message: string }`；检查分支为 `{ scope: ExecutionScope; stage: 'check'; category: 'configuration-failed' \| 'execution-failed' \| 'cancelled' }`，无原始 message 字段 |
| `ExecutionCleanup` | `{ scope: ExecutionScope; status: 'succeeded' }`、`{ scope: ExecutionScope; status: 'failed'; message: string }` 或 `{ scope: ExecutionScope; status: 'retained'; reason: 'termination-unconfirmed' }`；无条目表示未取得清理结果 |
| `CompilationFacts` | `status: 'succeeded' \| 'failed' \| 'timed-out' \| 'output-limit' \| 'cancelled' \| 'start-failed'`；`exit?: ProcessExit`；`stop: ExecutionStopFacts`；`duration?: CompileDuration`；`diagnostics: readonly ExecutionDiagnostic[]` |
| `InputExecutionFacts` | `boundary: 'not-requested' \| 'resume-requested' \| 'process-spawned'`；`exit?: ProgramExit`；`stop: ExecutionStopFacts`；`duration?: ProgramDuration`；`diagnostics: readonly ExecutionDiagnostic[]`；`cleanup: readonly ExecutionCleanup[]` |
| `ExecutionCheck` | `'passed' \| 'wrong-answer' \| 'runtime-error' \| 'time-limit' \| 'cancelled' \| 'output-limit'`；不依赖 Beacon 类型 |
| `ExecutionFinish` | `status: 'completed' \| 'compile-failed' \| 'cancelled' \| 'failed'`；`diagnostics: readonly ExecutionDiagnostic[]`；`cleanup: readonly ExecutionCleanup[]`；不传整批／checker 耗时或混合 message |

`ExecutionStart` 共同字段为 `compiler: string`、`args: readonly string[]`、`compilerCwd: string`、`runtimeCwd: string`、`language: 'c' | 'cpp'`、可选 `command: string`。它按 `source` 区分下列分支，字段不能在错误来源上使用：

- Runner：`source: 'runner'`，`operation: 'run' | 'run-with-input'`，`inputs: readonly [RunnerExecutionInput]`。输入为 `{ index: 0; mode: 'interactive'; text: string | null }` 或 `{ index: 0; mode: 'file'; filePath: string; bytesBase64: string }`；当前未知交互 stdin 传 `null`。
- CPH：`source: 'cph'`，`operation: 'test-one' | 'test-all'`，`inputs: readonly CphExecutionInput[]`；输入为 `{ index: number; testCaseNumber: number; input: string; expectedOutput: string }`，保留源测试点编号。
- Notebook：`source: 'notebook'`，`operation: 'run-inputs'`，`cellId: string`、`codeNumber: number`，可选 `notebookPath, notebookName: string` 与 `codeCellNumber: number`；`inputs: readonly NotebookExecutionInput[]`，元素为 `{ index: number; text: string; name: string; cellNumber?: number; cellId?: string }`。缺少位置或 ID 保持缺失，不能用旧程序序号代填。

输入 `index` 必须等于本次有序清单位置，测试点编号／单元编号与它分别保留。`ExecutionStreamData` 为 `{ text: string; bytesBase64?: never } | { bytesBase64: string; text?: never }`，可带 `sourceOmittedBytes?: number`。

`ExecutionEvent` 恰好六类：

- `stream`：`phase: 'compiling'` 与 `stream: 'stdout' | 'stderr'`；或 `phase: 'running'` 与 `index: number, stream: 'stdout' | 'stderr' | 'merged'`；均与 `ExecutionStreamData` 交叉。
- `compiled`：`result: CompilationFacts`。
- `input-resume-requested`、`input-process-spawned`：`index: number`，不含恢复成功断言。
- `input-finished`：`index: number, result: InputExecutionFacts`。
- `input-checked`：`index: number, verdict: ExecutionCheck`。

统一观察签名为 `start(snapshot: CompilationSourceSnapshot, metadata: ExecutionStart): void`、`event(event: ExecutionEvent): void`、`finish(outcome: ExecutionFinish): void | PromiseLike<void>`。各模块沿原路径类型重导出，不扩大运行时 API；`createEvidence(handle, producer, failed)` 保留原调用形态，`failed(error: unknown)` 仍是合法错误边界。

## Task 1: 纯类型契约及编译期防线

**Files:** Create `src/typings/becoder-execution.d.ts`、`R/test/executionContract.typecheck.ts`；Modify R／C 的 `tsconfig.json`、`tsconfig.test.json` 及 `eslint.config.js`。本任务不切换业务观察调用。

**Interfaces:**
- Consumes: 设计 §3—§5 和上述字段表；R／C 现有编译配置。
- Produces: `declare module 'becoder-execution'` 中全部具名类型及 `ExecutionObserver`；R／C 四份配置显式 include `../../src/typings/becoder-execution.d.ts`。

- [ ] 阅读 `src/typings/becoder-beacon.d.ts`、`becoder-oj-connect.d.ts` 及两个邻近 Runner tests，确定头部、import 和编译夹具写法；不改 strictNullChecks 或其他编译策略。
- [ ] 新建编译期夹具：用 `satisfies` 验证三来源起始信息、六事件、真实 0ms、未知耗时缺失、同步和 PromiseLike finish。用具名分组及 `@ts-expect-error` 验证：旧别名、程序 stream 无 index、text／Base64 同时存在、空退出对象、code／signal 同时存在、跨来源 operation、编译／程序 basis 混用、检查诊断带原始 message 均被拒绝；不靠 `as unknown as` 通过正例。
- [ ] 先以 Q2 编译观察 RED：仅缺少新模块／导出是本步预期类型失败；入口、依赖或既有源码错误单列，不当作目标 RED。
- [ ] 按字段表实现声明，将其加入四份 tsconfig；保持无运行时 import、索引签名、任意事件字符串或持久化类型依赖。两份新文件沿用 `becoder-beacon.d.ts` 的 BeCoder 2026 GPL 头部，在 `eslint.config.js` 现有相同版权覆盖组中仅增加这两个精确路径，不放宽检查规则或改现有文件头部。
- [ ] 运行 Q1—Q4，期望退出码均为 0，负例不产生 unused `@ts-expect-error`。只编译 typecheck 夹具，不为它添加无意义的运行时断言；复核生成代码没有 `require('becoder-execution')`。

## Task 2: 三入口和 Beacon 协同迁移，证实并修正记录错误

**Files:** Modify `R/src/compilationSnapshot.ts`、`executionResults.ts`、`extension.ts`、`runnerProcess.ts`、`notebookProcess.ts`、`beaconEvidence.ts`；`C/src/toolchain.ts`、`inputExecution.ts`、`execution.ts`。

**Tests:** Modify `R/test/beaconEvidence.test.ts`、`runnerProcess.test.ts`、`notebookProcess.test.ts`、`compilerApi.test.ts`、`compileRunManager.test.ts`；`C/test/inputExecution.test.ts`、`executionBoundaries.test.ts`、`execution.test.ts`、`problem.test.ts`。`C/test/focus.test.ts`、`sourceFollowing.test.ts` 仅同步受类型切换影响的替身；不改其业务断言。

**Interfaces:**
- Consumes: Task 1 `ExecutionObserver` 及全部有限载荷；既有 `RunnerCompilerApi.createInputSession` 控制会话和各拥有者业务结果。
- Produces: R 的 `CompilationSourceSnapshot`／`ExecutionObserver`／`RuntimeEvidence` 与 C 的快照／`RuntimeEvidence` 均从共同声明重导出；`BeaconEvidence implements ExecutionObserver`，原构造函数、`RunnerExecutor.execute`、`CphExecutor.judge`、`runNotebookProgram`／`runNotebookProgramGroup` 的公开业务调用与返回保留。
- CPH 内部 `CphInputExecution.durationSource` 替换为 `readonly durationBasis?: ProgramDuration['basis']`，由 `runCphInput` 的原计时边界设置并同步内部测试；SampleExecution 及公开业务字段保留，不同时维护两套来源枚举。

- [ ] 先连接真正的拥有者与 `BeaconEvidence` 建立下表回归，使用现有请求和采集命令替身，不先模拟正确的新事件。CPH 边界夹具须通过现有捕获函数返回真实 `sourceSnapshot`，否则 start 根本未发生；从 Runner 本轮 out-test 加载实际适配器。保留本地结果／错误断言，避免修记录时改业务。

| 测试名与文件 | 必须断言 |
| --- | --- |
| `completed student facts survive protocol and disposal failure`，R `beaconEvidence.test.ts`（Runner 和 Notebook）与 C `executionBoundaries.test.ts` | 学生 exit 0 后分别注入协议／dispose 失败；持久输入 `status === 'completed'`、`exitCode === 0`，12.5ms helper 测量保留；相应 error 可见，原本地失败状态／CPH runtime-error 不变；helper 的 close code／signal 不写成学生退出 |
| `direct student signal is retained without a synthetic exit code`，R `runnerProcess.test.ts` | fake close(null, 'SIGTERM') 进入观察真实 signal，无学生 exitCode；原公开业务返回的兼容值仍保持；实际 spawn 才发 `input-process-spawned` |
| `pre-resume cancellation never fabricates program time or exit`，R `beaconEvidence.test.ts` 与 C `executionBoundaries.test.ts` | 在 UI running／beforeResume 内取消；记录 `not-run`、`skipReason === 'cancelled'`，无 durationMs／exitCode／signal；helper spawn 不等于学生 spawn |
| `compile launch failure closes facts without invented zero`，R `beaconEvidence.test.ts` 与 C `executionBoundaries.test.ts` | 编译实际调用后 spawn 失败，compiled 恰好一次且 start-failed；无可靠起止则无编译耗时；编译前准备失败不生成记录；compile-only 不创建采集实例 |
| `stop precedence and late exit preserve the first frozen clock`，C `inputExecution.test.ts`、`problem.test.ts`；R `runnerProcess.test.ts`、`notebookProcess.test.ts` | CPH 取消／OLE／超时两两及三者并存采用原顺序；首停后注入真实 exit 和更大 helper runMs，exit 保留且冻结耗时不变；正常 helper 缺耗时用 observed-resume-to-exit，有 0 则保留 0；各入口原业务优先级不变 |
| `checker failure plus request cleanup failure retains safe separate evidence`，C `executionBoundaries.test.ts` | 学生 exit 0 后缺 checker，再让本次 session rmSync 抛 EBUSY；输入仍 completed、无虚构 check，固定检查类别和清理诊断同时存在；原始 checker 错误仍本地抛出 |
| `checker private sentinels never enter any persisted field`，C `execution.test.ts`／`executionBoundaries.test.ts` | checker 路径、配置／命令、原始日志使用互异哨兵；对完整 captureRun 请求 `JSON.stringify` 断言均不含哨兵，包含固定失败／取消概要；已有非零 checker 继续 wrong-answer，不误作基础设施失败 |
| `Notebook groups report one compile and exact input identities`，R `notebookProcess.test.ts`／`beaconEvidence.test.ts` | 用不依赖 GCC 的 Node helper 跑两程序组，每组三输入含空文本、不同 cellNumber、缺 ID；每组 start／compiled／finish 各一次，结果 index、文本、名字和 cell 位置对应；不输出伪造位置，后续输入无前输入尾流，原失败继续和 Stop 全批保持 |
| `incomplete observations never imply success`，R `beaconEvidence.test.ts` | 分别缺 compiled、请求后无退出／无有效停止、错误输入 index、NaN／负耗时；无非法或虚假成功记录，采集失败通知一次；已知程序启动失败则合法投影 start-failed，缺信息进入现有 gaps 或拒绝采集 |
| `typed observations preserve existing source and output boundaries`，R `beaconEvidence.test.ts` | 迁移现有完整源码 hash、CRLF 规则、源快照不变、未知交互 stdin 为 null、编译与输入流独立、Unicode 分片／边界、来源省略、CPH 分流／Runner 和 Notebook 合并、空流以及合法实测 0；整条记录 UTF-8 不超过 32768 字节，旧记录读取与队列测试保持 |

退出后错误回归直接对捕获到的 `record` 断言，至少包含以下字段级证据；原本地状态另按各拥有者已有结果断言，不将它改为成功：

```ts
assert.deepStrictEqual(
	[record.runs[0].status, record.runs[0].exitCode, record.runs[0].durationMs],
	['completed', 0, 12.5]
);
assert.strictEqual(record.runs[0].check, undefined); // 未取得裁决的 checker 异常路径
assert.ok(!JSON.stringify(record).includes(checkerPrivateSentinel));
```

- [ ] 编译当前测试并运行 Q5—Q7，记录新回归的具体失败断言和调用路径；已有 GREEN 的保护用例标作基线通过，不伪称 RED。当前 `launchError` 导致退出后映为 start-failed、CPH stop 优先级和请求清理丢失等候选，只有实际复现者才列为修复。
- [ ] 统一类型来源：R 快照和观察文件改为类型重导出，保留 `safeExecutionObserver(observer: ExecutionObserver | undefined): ExecutionObserver | undefined`；C 删除快照／观察手写副本。更新扩展 API 和所有现存测试替身，`unknown` 只留给真实外部／错误边界。
- [ ] 迁移 Runner：按实际调用开始观察，编译 spawn 失败也收口；`runChild` 从 `close(code, signal)` 单独保存真实退出与实际 spawn，业务 `exitCode ?? 1` 不作事实来源；PTY 只在 `onResumeRequested` 发布请求边界。将真实 exit、首停计时和后续协议／清理分开，输出排空后发布一次 input-finished，完成必要清理后提交 finish；不改运行槽、终止策略和非 PTY。
- [ ] 迁移 Notebook：用显式类型化分组观察包装替代 `as object`；单次运行和程序组都采用共同身份，复用编译不重发 compiled。helper stderr 只进基础设施诊断，学生 merged 输出及省略字节来自原路径；真实退出与清理失败分别保存，不从最终 UI 状态反推事实。
- [ ] 迁移 CPH：`onStarted` 继续在现有恢复请求处报告 `input-resume-requested`；在 `inputExecution.ts` 的接受退出／首次停止处确定 basis。由执行拥有者从原取消／OLE／超时规则填 effectiveReason，保留并存标记；学生事实在 checker 前 `input-finished`，本地裁决取得后独立 `input-checked`。在 checker 边界产生安全固定类别；批次 finish 使用独立诊断和实际清理结果，不复制聚合 errorMessage。
- [ ] 迁移 `BeaconEvidence.start/event/finish`：穷尽处理六事件和来源，不保留 `Facts`、旧别名或 `compileMs ?? durationMs` 等回退。编译只从 compiled 投影，程序优先采用有效停止裁决／真实 exit，已知启动失败才 start-failed；缺退出且不能准确合法表达时报告采集失败。finish 只补批次／未运行原因和收尾诊断，不覆盖学生结果；缺 compiled 不默认成功。
- [ ] 固定检查概要使用 `Checker configuration failed.`、`Checker execution failed.`、`Checker cancelled.` 三条内部采集文本，不新增 UI 文案；从类别显式映射，检查分支没有原始文本通道。输入级诊断归输入 error，请求级归整批 error／gaps，聚合时仍保留独立清理错误；不得借 cleanup message 夹带 checker 原文。
- [ ] 保留 `ObservedOutput`／`runRecordAdapter` 的实际输出形态和边界；程序输出必须指定 index，编译输出不带输入索引。空流仍按现有记录形态保留，helper 诊断不能当程序 stderr；不从最终业务结果复制输出来补猜缺失流。
- [ ] 重编译后运行 Q5—Q7 至 GREEN。把旧 `process-spawned/compiling` 测试取消钩子迁至 FakeChild 的实际 spawn 处；不要将旧事件重新放入契约。复核没有内部旧协议调用与未迁移替身。

## Task 3: 观察失败、发布延迟与迟到回调隔离

**Files:** Modify `R/src/executionResults.ts`、`beaconEvidence.ts`、`runnerProcess.ts`、`notebookProcess.ts`、`C/src/execution.ts` 中经回归证实的隔离缺口；Test R `beaconEvidence.test.ts`、`notebookProcess.test.ts`、C `execution.test.ts`／`executionBoundaries.test.ts`。复用现有 test 夹具，不新增通用观察框架。

**Interfaces:**
- Consumes: Task 2 的 `ExecutionObserver` 观察调用和原 `captureRun` 命令边界。
- Produces: 签名不变；拥有者提交 finish 后不等待其持久化完成，适配器在异步发布前取得独立快照，失败后至多一次通知并终止本动作采集。

- [ ] 添加具名参数化回归 `observer failures cannot control execution retirement`：覆盖 start／event／finish 同步抛错、finish PromiseLike 异步拒绝、整理失败、invoke 拒绝、failed 回调再抛错。断言原执行结果／取消不变、清理仍完成、无 unhandledRejection；适配器失败时 `failedCalls === 1`，后续迟到事件不再通知，任意外部 observer 抛错仍在拥有者边界隔离；captureRun 不重试。
- [ ] 添加 `pending evidence cannot retain an execution slot or mutate the next action`：真正 RunnerExecutor 和 CphExecutor 各用同一实例连续执行两次，第一条 invoke Promise 挂起，第二条仍返回；Notebook 复用真实分组路径证明下一程序继续。首条记录快照在新执行、旧输出／退出回调、重复 finish 后完全不变，第一条 resolve／reject 均不污染第二条，输入收口后迟到输出不追加。
- [ ] 运行 Q5／Q7 观察新增行为回归；若已有隔离满足断言，保留代码并记录既有 GREEN。失败时仅修具体拥有者保护、快照或单次通知：保留同步 fire-and-forget 包装，不让 `await observer.finish` 间接占槽，不新增后台队列／重试。
- [ ] 重跑 Q5／Q7 及 Task 2 受影响测试至 GREEN，记录两次运行和 cleanup 确实完成的证据；只证明 collector 两个实例互不污染不足以通过本任务。

## Task 4: 当前文档、最终验证与负责人验收交接

**Files:** Modify `docs/beacon/foundation-design.md`（unknown 技术债）、`docs/beacon/implementation-status.md`（执行／Notebook 与观察类型现状）、本计划的实施状态；只记录当前事实。证据放 `tmp/execution-facts-contract-20261201/`，不进入产品和前批台账。

**Interfaces:**
- Consumes: Tasks 1—3 的最终工作树、聚焦回归、失败修复和实际命令台账。
- Produces: 最终 source checks、独立与主代理只读审查、一次成功 Windows stage 的准确结果，以及待负责人运行验收的交接；不将其写成运行已验收。

- [x] 依实际实现更新上述两份当前 Beacon 文档：记录纯类型唯一来源、计时依据、错误分离和仍存在的测量限制；仅删除本批已消除的技术债，不新增模型理解／教学适应等能力声明，不改历史设计与前批验收。
- [x] 预检最终输入，冻结本批 TS lint 清单，完成 Q1—Q4、Q8—Q12。Node helper／mock 回归不得 skip；真实 GCC／native helper 回归须由本轮资源实际执行，分别报告通过和其他 skip 原因，不以绿色汇总代替。
- [x] 安排只读独立审查；主代理另做完整只读审查，检查设计覆盖、事实来源、竞态、未知值、checker 私有内容、输出边界、普通功能、类型／打包依赖及测试证据。具体问题在本批范围内修复并重跑受影响检查；无法在边界内修复则呈报证据，不扩大实现。
- [ ] 最终变更稳定后运行 Q13、Q14，补齐因修复失效的前序结果，再运行 Q15 一次；非零／外部 timeout 如实登记，先诊断并重跑受影响最小检查再恢复序列。不把前批产物或中途 GREEN 当本轮最终通过。
- [ ] stage 成功后停止自动操作，交付 `C:\Users\Bc\Desktop\BeCoder\VSCode-win32-x64`、源码／构建证据、已知限制及下列验收清单；不自动运行 GUI、Setup、package verifier 或 Git。

负责人运行验收：Runner 正常／非零及 Run With Input、恢复前取消不记运行时间；CPH 正常／失败样例与既有 checker 行为、学生结果和检查／清理错误分别可见；Notebook 每程序多输入及两程序组、失败继续／Stop；开启 Beacon 时正常采集，未满足采集资格时本地运行照常。难以在 GUI 稳定制造的协议／清理故障以本轮自动回归为证据，不能声称负责人已实际复现。负责人确认通过后另行处理后续专项，Git 仍需明确授权。

## 验证入口、预检与台账

本表是只读发现得到的待执行清单。实施开始前再次确认 `node`／`npm.cmd` 解析、tsc6／eslint／Gulp 实体、所有 tsconfig 及测试输入存在，区分普通文件、新文件和删除项；先创建生成输入再调用消费命令。此前的不存在路径／查找失败只是只读定位失败，不是源码验证结果。

统一在仓库根执行；测试、拥有者类型检查和生产编译外部时限 120 秒。Q13／Q14 各 120 秒，Q15 为 300 秒。目标调用只读复用前批包装器；例如 Q1 请求冻结后执行 `node tmp/runner-cph-control-protocol-20261201/validate.cjs --request tmp/execution-facts-contract-20261201/q1.json`。每个请求必须显式指定本批绝对 `logDir` 和 `ledgerPath`，不写前批默认位置。`exec_command.yield_time_ms` 不是总时限。

台账逐条记录 command／args、cwd、输入、预期 RED 或 GREEN、退出码、stdout／stderr、failureClass、影响的后续检查和必需重跑。测试目标已运行且失败断言对应目标问题才是行为 RED；命令／依赖／枚举失败归 orchestration，外部超时归 external，均不能冒作源码失败或通过。请求使用结构化 args 和进程临时 env，不拼接复杂 PowerShell、不更改用户环境。

| 编号 | 精确命令（仓库根）与通过结果 |
| --- | --- |
| Q1 | `node node_modules/typescript/bin/tsc6 -p extensions/danielpinto8zz6.c-cpp-compile-run/tsconfig.json --noEmit`；退出 0 |
| Q2 | `node node_modules/typescript/bin/tsc6 -p extensions/danielpinto8zz6.c-cpp-compile-run/tsconfig.test.json`；退出 0，生成本轮 Runner tests |
| Q3 | `node node_modules/typescript/bin/tsc6 -p extensions/becoder.cph/tsconfig.json --noEmit`；退出 0 |
| Q4 | `node node_modules/typescript/bin/tsc6 -p extensions/becoder.cph/tsconfig.test.json`；退出 0，生成本轮 CPH tests |
| Q5 | `node --test extensions/danielpinto8zz6.c-cpp-compile-run/out-test/extensions/danielpinto8zz6.c-cpp-compile-run/test/beaconEvidence.test.js extensions/danielpinto8zz6.c-cpp-compile-run/out-test/extensions/danielpinto8zz6.c-cpp-compile-run/test/runnerProcess.test.js extensions/danielpinto8zz6.c-cpp-compile-run/out-test/extensions/danielpinto8zz6.c-cpp-compile-run/test/notebookProcess.test.js`；具名目标通过 |
| Q6 | `node --test extensions/becoder.cph/out-test/test/inputExecution.test.js extensions/becoder.cph/out-test/test/executionBoundaries.test.js extensions/becoder.cph/out-test/test/problem.test.js`；具名目标通过；先 Q2，再 Q4 |
| Q7 | `node --test extensions/becoder.cph/out-test/test/execution.test.js`；具名目标通过；先 Q2、Q4 |
| Q8 | `node node_modules/typescript/bin/tsc6 -p extensions/becoder.oj-connect/tsconfig.test.json`；退出 0，供 CPH 全套消费；不改 OJ 源码 |
| Q9 | `npm.cmd --prefix extensions/danielpinto8zz6.c-cpp-compile-run run vscode:prepublish` 和 `npm.cmd --prefix extensions/becoder.cph run vscode:prepublish` 分别登记；退出 0，生产 bundle／webview 生成成功；它们不替代 Q1—Q4 |
| Q10 | `node --test "extensions/danielpinto8zz6.c-cpp-compile-run/out-test/extensions/danielpinto8zz6.c-cpp-compile-run/test/*.test.js"`；全套通过，先 Q2 和本轮 helper 准备 |
| Q11 | `node --test "extensions/becoder.cph/out-test/test/*.test.js"`；全套通过，先 Q2、Q4、Q8、Q9 |
| Q12 | 下列精确 ESLint 命令退出 0、零 warning；同时 `git diff --check` 无错误；新文件另外检查空白，删除项不进入内容检查 |
| Q13 | `npm.cmd run typecheck-client`；120 秒内退出 0 |
| Q14 | `npm.cmd run compile-oi-extensions`；120 秒内退出 0 |
| Q15 | `npm.cmd run gulp vscode-win32-x64-min`；300 秒内退出 0，产出上述 Windows stage |

Q1—Q4 按表顺序执行。Task 2／3 每次源码变化后先重编受影响测试再运行；Q6／Q7 加载 Runner 的本轮 out-test，不能依赖前批残留。不要调用会删除 out-test 的 Runner `npm test`，不要用 CPH `test-focus` 代替执行测试；根 `npm run eslint` 不消费路径参数，不能用它假装缩小 lint 范围。本批无 CSS／平台层实现改动，不机械追加 stylelint 或 broad layers；若实际改动越界先重新评估边界。

Q12 的初始精确输入如下，命令作为一个进程请求的 args 数组执行。实施预检按本批实际修改核对普通文件存在性，并将增删输入记录在新命令清单；不将上一批所有脏文件笼统纳入本批修整。

```powershell
node_modules/.bin/eslint.cmd --max-warnings 0 eslint.config.js src/typings/becoder-execution.d.ts extensions/danielpinto8zz6.c-cpp-compile-run/src/compilationSnapshot.ts extensions/danielpinto8zz6.c-cpp-compile-run/src/executionResults.ts extensions/danielpinto8zz6.c-cpp-compile-run/src/extension.ts extensions/danielpinto8zz6.c-cpp-compile-run/src/runnerProcess.ts extensions/danielpinto8zz6.c-cpp-compile-run/src/notebookProcess.ts extensions/danielpinto8zz6.c-cpp-compile-run/src/beaconEvidence.ts extensions/danielpinto8zz6.c-cpp-compile-run/test/executionContract.typecheck.ts extensions/danielpinto8zz6.c-cpp-compile-run/test/beaconEvidence.test.ts extensions/danielpinto8zz6.c-cpp-compile-run/test/runnerProcess.test.ts extensions/danielpinto8zz6.c-cpp-compile-run/test/notebookProcess.test.ts extensions/danielpinto8zz6.c-cpp-compile-run/test/compilerApi.test.ts extensions/danielpinto8zz6.c-cpp-compile-run/test/compileRunManager.test.ts extensions/becoder.cph/src/toolchain.ts extensions/becoder.cph/src/inputExecution.ts extensions/becoder.cph/src/execution.ts extensions/becoder.cph/test/inputExecution.test.ts extensions/becoder.cph/test/executionBoundaries.test.ts extensions/becoder.cph/test/execution.test.ts extensions/becoder.cph/test/problem.test.ts extensions/becoder.cph/test/focus.test.ts extensions/becoder.cph/test/sourceFollowing.test.ts
```

真实资源回归的前置准备在 Task 2 首次 Q5—Q7 前完成并登记本批台账：预检 GCC `C:\Users\Bc\Desktop\BeCoder\Check221-1201\data\toolchains\ucrt64\bin\g++.exe`、同目录 `gcc.exe`、运行库和 `build/win32/build-runner-input-helper.mjs` 后，执行 `node build/win32/build-runner-input-helper.mjs "C:\Users\Bc\Desktop\BeCoder\Check221-1201\data\toolchains\ucrt64\bin\g++.exe" ".build/execution-facts-contract/runner-input.exe"`（120 秒），只从当前 native 源构建测试 helper，不改 native。测试进程临时 env 设置：

- `BECODER_TEST_TOOLCHAIN_ROOT=C:\Users\Bc\Desktop\BeCoder\Check221-1201\data\toolchains\ucrt64`
- `BECODER_NOTEBOOK_COMPILER=C:\Users\Bc\Desktop\BeCoder\Check221-1201\data\toolchains\ucrt64\bin\g++.exe`
- `BECODER_NOTEBOOK_HELPER=C:\Users\Bc\Desktop\BeCoder\BeCoder_maintenance\.build\execution-facts-contract\runner-input.exe`

无需安装依赖或清理缓存。stage 构建前按现有构建要求复核本地 Electron 43.7.3 归档及 `build/checksums/electron.txt`，前批 hash 结果不能替代本轮预检。正式执行中若资源不再可用，准确记录资源阻塞，不能静默 skip 受要求的真实资源回归。

## 计划自审与交接

本节仅记录计划审查，不是产品验证。主代理在保存后自行逐项复核：设计 §3—§5 对应 Task 1／2；§6 持久映射和 checker 边界对应 Task 2；§7 观察／发布隔离对应 Task 3；§8 保护范围贯穿各任务；§9 最终检查及负责人验收对应 Task 4。Review Focus 五项分别有具名回归；任务间类型、事件名和计时 basis 与本计划字段表一致。

负责人已审阅通过并选择 Native。Tasks 1—3 已按本轮聚焦回归证据勾选；独立审查的两项 Important 已完成失败复现与修复验证，低优先级限制和全部裁决见本地实施台账。Task 4 的完整扩展回归、client／OI 与 stage 分别以实际命令结果登记；stage 成功后立即停止自动操作，因此本计划不在构建前预勾构建或交接完成。负责人运行验收仍待明确确认。

## 本轮实施与源码验证证据

- 共享声明、三入口与适配器迁移及观察隔离已实施。独立审查两项 Important 已在单次修复回合中复现并修正：已知恢复启动失败不再丢弃整条记录，CPH终止未确认不再覆盖独立清理失败。主代理已复核修复，无新增阻断问题；不将主代理复核描述为第二次独立审查。
- 最终受影响类型检查 Q1—Q4 退出0；测试夹具修正后再次 Q2 退出0。聚焦 Q5 108／108、Q6 62／62。完整 Q10 239／239，Q11 216通过、1跳过、0失败；跳过项仅为发布工具链未附带的用户生成PCH／gch缓存，真实GCC与当前源码构建的native helper回归已执行。
- Q8、生产 Q9R／Q9C、限定 Q12／Q12D、Diff／QW 退出0。Q12实际清单移出被全局忽略的ambient声明，由Q12D用`--no-ignore --max-warnings 0 --rule local/code-import-patterns:off src/typings/becoder-execution.d.ts`单独解析；声明无import，仅关闭该区域未定义的路径归属规则，其他规则与正反类型夹具保持。未来引入import前须补归属策略。
- 保留已验收前批修改与本地证据，未提交／推送；两批差异以本轮baseline快照区分。CPH创建输入会话直接拒绝时的内部默认清理成功仍是已披露低优先级限制，当前无持久成功字段及判题影响，未来消费者不能依赖此值。
- Q13／Q14／Q15精确命令、外部时限、结果和完整失败尝试以`tmp/execution-facts-contract-20261201/ledger.jsonl`为准；不预填构建成功，也不把构建等同于GUI／Setup或负责人运行验收。
- 最终OI门禁发现Notebook扩展会通过现有源码／测试引用编译Runner模块，其`extensions/becoder.notebook/tsconfig.json`也须显式纳入共享声明；已补这一条include，不改编译策略或行为。原Q14退出2按源码集成失败留档，修复后QN1类型检查、QN2构建、QN3既有回归50／50通过，完整Q14须重新通过后才可构建stage。该配置是Task 1四份直接消费者配置之外的传递消费者补充。
- 最终Q13退出0，修复后的完整Q14退出0，包含Notebook及全部既有OI扩展编译；Q10／Q11／QN3共505项通过、1项明确PCH跳过、0失败。Q15按冻结命令执行，结果由台账自动保存；构建成功后不再编辑本文，运行验收交负责人确认。
