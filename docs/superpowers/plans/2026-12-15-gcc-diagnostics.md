# GCC 实时诊断调度与输入有效性 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 保留停笔 800 ms 与保存优先，避免相同有效检查被焦点变化重新启动，也不复用已过期结果。

**Architecture:** 入口标明触发原因，调度器负责一个活动请求和至多一个最新待检查目标。用完整输入身份校验发布与复用；先验证编译器能否在同次运行中提供可靠依赖，再决定可安全复用的范围。

**Tech Stack:** TypeScript、Node 测试与可控时钟、内置 GCC、SARIF、Notebook。

**Spec:** [统一设计 §3](../specs/2026-12-15-programming-workflow-reliability-design.md) · [语言服务决定](../../c-cpp-language-services-decisions.md) · [执行约定](2026-12-15-programming-workflow-reliability.md)

## Global Constraints

- 路径相对 `extensions/becoder.gcc-diagnostics/`。GCC 继续提供唯一可见的编译错误，不干预 Runner、CPH、Notebook 的真实编译和运行。
- 保留停笔 800 ms、失焦自动保存 `onFocusChange`、既有启动延迟、编译参数、15 秒和 8 MiB 边界。无新增常驻进程、全量扫描、自动生成 `.gch` 或额外依赖扫描编译。
- 不能仅凭文件名、URI 和版本号复用。取消、异常、超时、过期和未发布的结果不得记为成功。现有无错误的有效结果可以复用。

## Review Focus

1. 自动保存与焦点两种到达顺序、检查中保存，都只能启动一次有效检查（Task 1）。
2. 输入后反复切焦不能改变 800 ms 截止时刻，失效输入仍须及时更新（Task 1）。
3. 同 URI 重开同版本、切 Notebook 单元或改编译设置，旧结果不能冒充当前输入（Task 2）。
4. 结果已返回但发布被拒、应用失败或已有结果被清除时，下一次有资格重试（Task 2）。
5. 中文空格路径、间接包含、共享头、缺失头后新建与检查中修改都不能返回过期结果（Task 3）。

---

## 验证命令

A：`npm --prefix extensions/becoder.gcc-diagnostics run compile`；B：`npm --prefix extensions/becoder.gcc-diagnostics test`；C：`node extensions/becoder.gcc-diagnostics/test/realCompiler.cjs ../VSCode-win32-x64`。C 依赖预检过的 staged 工具链与新编译的诊断代码，单列结果。`test/runEditorDiagnostics.cjs` 尚需隔离用户数据和扩展目录，不直接运行个人环境。

### Task 1: 区分焦点和保存

**Files:** `src/extension.ts`、`src/latestCoordinator.ts`、`test/latestCoordinator.test.ts`；编辑器验收用 `test/editorDiagnostics.cjs`。

**Interfaces:** 用 `Trigger = 'open' | 'edit' | 'focus' | 'save' | 'invalidate'` 替代 `force`，调用 `schedule(target: T, delayMs: number, trigger: Trigger): void`，沿用 `CoordinatorClock` 和取消信号。

- [x] 写 `focus does not move edit deadline`：0 ms 输入，200、600 ms 切焦，`assert.equal(startsAt799, 0)`、`assert.deepStrictEqual(startTimes, [800])`。连续编辑时从最新修改重算，切回无有效工作时可补查。
- [x] 写 `save wins once in either order`：切焦和保存按两种顺序在 300 ms 到达，立即就绪；运行中再保存，`assert.deepStrictEqual(startTimes, [300])`、`assert.equal(aborts, 0)`。跑 A、B，用旧强制路径复现重启或提前触发。
- [x] 将编辑器和 Notebook 的临时焦点事件改为 `focus`，不强制重启。相同有效目标等待中保留原截止时刻，保存仅把尚未开始的等待提至 0 ms；正在检查时继续。不同输入仅保留最新目标，旧进程关闭后才能启动。
- [x] 重跑 A、B；核对快速输入、退出、取消与真正切换均无并发实例。审查分界：`fix(gcc): coalesce focus and save for active checks`。

### Task 2: 只复用已经发布且仍有效的输入

**Files:** `src/{extension,compilerRunner,latestCoordinator,notebookTargets,diagnosticStore}.ts`，`test/{latestCoordinator,notebookTargets,diagnosticStore,diagnosticModel}.test.ts`。

**Interfaces:** `VersionedTarget` 增加 `readonly inputKey: string`，通过进程内文档实例编号、URI、版本、语言、编译配置代次、依赖代次、Notebook 根及单元身份生成稳定键。在 `src/extension.ts` 以 `diagnosticInputKey(target: DiagnosticTarget, configurationGeneration: number, dependencyGeneration: number): string` 生成键。将 `publish(target: T, result: R): void` 改为 `publish(target: T, result: R): boolean`。`cancelUri(uri: string): void` 同步清掉该目标的完成标记。

- [x] 写 `same version is not same input`：分别重开相同 URI、修改编译参数、切换同名程序块和根，`assert.notEqual(next.inputKey, old.inputKey)`；旧请求迟到时 `assert.equal(staleWrites, 0)`。保持同一实体的无变化保存不换键。
- [x] 写 `only published results are reusable`：发布返回 false、抛错、取消、超时和清空结果后重试，`assert.equal(starts, 2)`；成功发布空错误集后同输入切焦 `assert.equal(starts, 1)`。跑 A、B，确认当前先标完成会误跳过重试。
- [x] 统一等待、运行和完成状态的输入比较。实际发布前再取文档、单元、配置与依赖状态，在应用成功且当前代仍有效后才登记完成。关闭、失效和清理同步释放实例引用与缓存。异常保留原诊断失败路径。
- [x] 复跑 A、B；复查真实变化的 `invalidate` 先推进对应代次，再调度，无效旧结果不能覆盖新结果。审查分界：`fix(gcc): reuse only published results for current inputs`。

### Task 3: 确定可靠的依赖失效范围

**Files:** `test/realCompiler.cjs`、`test/{compilerBoundary,compilerProcess,diagnosticStore}.test.ts`、`src/{compilerRunner,extension}.ts`；实测可行后新增 `src/dependencyIndex.ts`、`test/dependencyIndex.test.ts`。`diagnosticStore` 只管理错误位置，不用它推断依赖。

**Interfaces:** 先用实测确定是否可返回 `dependencies: readonly string[] | undefined`，未知与空集不同。若可行，新增 `replace(sourceUri: string, dependencies: readonly string[] | undefined): void`、`affected(path: string): readonly string[]` 和 `remove(sourceUri: string): void`，仅保留打开目标所需的有界索引。

- [x] 写 `collects dependencies without changing diagnostics`：同一夹具对比原参数和在本次 `-fsyntax-only` 中附加 `-MMD -MF` 指向私有临时文件的结果，`assert.deepStrictEqual(candidate.errors, baseline.errors)`、`assert.equal(processesPerCheck, 1)`。跑 A–C，先记录编译器是否真正产出可解析依赖及 SARIF；覆盖 C/C++、中文空格、转义和续行、传递引用、PCH、缺头、失败与取消清理。
- [x] 若会改变诊断、参数冲突、丢失必要依赖或产生用户目录副作用，放弃该采集路径。保守方案：在相关头文件编辑、保存、新建、删除、重命名、外部变化和配置变化时使可能受影响的打开目标失效，无法证明有效时重新检查。避免只监听已有头文件；不能以旧依赖集证明新建或缺失头未变。
- [x] 写 `invalidates shared and late dependencies`：A、B 共用间接头，检查期间修改、缺头补建、替换和移除，`assert.equal(staleWrites, 0)`、`assert.ok(affectedUris.includes(aUri))`。对暂时未知依赖的首轮请求也验证。跑 A、B，确认旧逻辑遗漏有效变更。
- [x] 只在实测支持时采用索引，记录源文件与镜像路径的映射，监听相关输入并递增 Task 2 的依赖代次。无论是否采用索引，对不完整依赖执行保守策略。清理临时文件、监听器及失效引用；复跑 A–C。审查分界：`fix(gcc): invalidate checks when dependencies change`。

### Task 4: 分开验证启动次数和单次耗时

**Files:** `test/realCompiler.cjs`、`test/editorDiagnostics.cjs`、`test/runEditorDiagnostics.cjs`；对照 `src/extension.ts`、`src/compilerRunner.ts` 的计时边界。

**Interfaces:** 沿用 `gccMs`、`publishMs`、`totalEditToDiagnosticMs`，在测试驱动独立测墙钟，不把分段求和当完整耗时。

- [x] 写 `measures one launch per effective input`，记录相同样例的触发原因、等待、镜像准备、进程、解析、发布和墙钟，断言 `assert.equal(startsAfterFocus, startsBeforeFocus)`。按相同编译参数和样例重复 A–C；真实窗口另由负责人验证失焦自动保存、头文件变更、切块。
- [ ] 如需运行编辑器脚本，先补独立临时用户数据、独立扩展目录和退出清理，验证路径不指向个人配置，再在已授权的运行范围内使用。报告重复启动差值及慢样本的 GCC 耗时，不由减少调用次数声称单次慢编译改善。审查分界：`test(gcc): separate launch counts from compiler latency`。

## 本轮验证记录

- 现有调度器复现 3 项失败：切焦提前启动、同一输入重复启动、发布失败后未重试。修正后编译和 38 项 Node 回归通过。中间的 TS6133 和参数顺序断言已修正。
- 以新编译的扩展代码和已有 staged 工具链执行 C，核对 C/C++ 诊断一致性、间接包含、特殊路径、缺头及取消清理。输入 → 切焦 → 保存 → 运行中再保存 → 完成后切焦的单样本启动 1 次、取消 0 次；最终一轮独立墙钟 933 ms，其中 GCC 913 ms。此数值不能证明单次编译提速。
- 在私有临时目录生成真实 `.gch`，把传递头宏从 17 改为 3 后仍读出 17，确认命中。`-MMD` 漏掉传递头，`-fpch-deps` 未补齐；用本次编译的 `-H` 命中标记把清单降为未知，保留一致的 SARIF 诊断。产品不生成 PCH，也不额外启动编译器。
- 失效时保留上次已知依赖，`.def` 等文件再次保存仍能触发。首轮检查期间对照有界变化记录，丢弃与新发现依赖重叠的过期结果。工作区外按本地引号包含路径补候选目录监听，最多 128 条提示、每个目标最多 1,024 个非递归目录，不展开宏或扫描磁盘。编辑器脚本使用隔离目录，已检查语法，尚未运行。实际窗口的外部文件事件和焦点切换待验收。
