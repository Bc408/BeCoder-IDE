# CPH 精确关联与 OJ 源码保护 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 取题只定位目标源码，CPH 只读该路径的精确记录，阻止误覆盖、误建文件和错误交题。

**Architecture:** Setup 负责目录定位、创建和身份复核。CPH 区分记录状态并保护写入；OJ Connect 按操作决定是否继续，保留各站点的身份判断。

**Tech Stack:** TypeScript、VS Code 扩展、Node 文件系统与 `node:test`。

**Spec:** [统一设计 §1](../specs/2026-12-15-programming-workflow-reliability-design.md) · [逐操作决策及固定上游源码](../../oj-connect/cph-association-decisions.md) · [执行约定](2026-12-15-programming-workflow-reliability.md)

## Global Constraints

- 原版以 `187590eae3379bad8caaf7bd930d2987557a7966` 为准。保留相邻 `.cph`、`.<basename>_<MD5 完整路径>.prob`、JSON、绝对 `srcPath`，自建题 `url = srcPath`。
- 不扫描历史记录，不按 URL 反查，不读旧源码，不迁移、重绑、合并、清理或自动启用其他检查器。新旧目录各自独立。
- 保护源码、未保存稿、用户样例和模板策略。文件或工作区身份改变、越界、取消、并发写入失败均停止，不当成样例缺失。
- `setup/`、`cph/`、`oj/` 分别指 `extensions/becoder.setup/`、`extensions/becoder.cph/`、`extensions/becoder.oj-connect/`。提交只模拟调用次数。

## Review Focus

1. 同题另一稿、旧盘符和无关坏记录不能改变当前目标（Task 1）。
2. `.c` 和 `.cpp` 同时存在，即便某份有精确同题记录也不代选（Task 1）。
3. 源码已删但精确记录指向另一题，拒绝创建空文件；创建竞态不得套模板（Task 2）。
4. 损坏、无法独立识题、明确异题和本地题的提示与副作用须匹配（Task 3）。
5. 确认替换期间换根、换文件或改记录，原内容和未保存稿不丢失（Task 4）。

---

## 验证命令

接口变化后重建所有调用方。A 限时 120 秒。F 需要 B–E 当次产物及匹配的 staged `g++.exe`、`runner-input.exe`；不满足时分开报告，先跑纯存储测试。CPH 没有通用 `npm test`。

| 编号 | 从仓库根运行 |
| --- | --- |
| A | `npm run compile-oi-extensions` |
| B | `npm --prefix extensions/becoder.setup test` |
| C | `npm --prefix extensions/becoder.oj-connect test` |
| D | `node node_modules/typescript/bin/tsc6 -p extensions/danielpinto8zz6.c-cpp-compile-run/tsconfig.test.json` |
| E | `node node_modules/typescript/bin/tsc6 -p extensions/becoder.cph/tsconfig.test.json` |
| E1 | `node --test extensions/becoder.cph/out-test/test/problemStore.test.js extensions/becoder.cph/out-test/test/importPreferences.test.js extensions/becoder.cph/out-test/test/importController.test.js extensions/becoder.cph/out-test/test/extension.test.js` |
| F | `node --test extensions/becoder.cph/out-test/test/ojWorkflow.test.js` |

### Task 1: 同名源码定位取代 URL 反查

**Files:** `src/typings/becoder-source.d.ts`、`setup/src/sourceLocator.ts`、`setup/src/sourcePreparation.ts`、`oj/src/importController.ts`、`oj/src/extension.ts`、`cph/src/problemStore.ts`、`cph/src/importController.ts`、`cph/src/extension.ts`。测试：`setup/test/sourceLocator.test.ts`、`oj/test/{pendingQuery,importController}.test.ts`、`cph/test/{problemStore,importPreferences,importController,ojWorkflow}.test.ts`。

**Interfaces:** 保留 `locateSource(request: SourceLookupRequest): Promise<string | undefined>`、`prepareSource(request: SourcePreparationRequest): Promise<PreparedSource>`。移除 `associatedSourceUri`、`readImportSource` 和仅供反查的 `find`、`readAssociation`；保留 `readProblemAssociation`、`readBeaconAssociation`。

- [x] 写 `ignores unrelated metadata`：含中文和空格的复制目录中放旧路径同题记录、损坏的无关记录和改名稿，断言 `assert.equal(result.sourceUri, targetUri)`、`assert.deepStrictEqual(oldPathReads, [])`。移动、改名、扩展名变化及删除重建分别按当前完整路径查找。
- [x] 写 `never selects one of two matching sources`：取题、题面导入、题面提交都断言 `assert.equal(opened.length, 0)`、`assert.equal(submissions, 0)`。补唯一 `.c/.cpp/.cc/.cxx`、无候选时取题与导入可建 `.cpp`、题面提交不建文件；源码快捷键使用当前文档。
- [ ] 跑 A–F，复现旧反查读到无关记录或绕过多候选。将原先同 URL 自动定位测试改成显式目标，保留替换确认和偏好设置断言。
- [x] 从三端接口和调用方一起删除反查路径，统一经 Setup 定位。CPH 自身导入也只检查实际目标。核对命令注册和测试替身，避免留下动态调用。
- [x] 重跑 A–F，确认上述场景及原有取消、目录边界全部通过。审查分界：`fix(oj): resolve sources only in the target directory`。

### Task 2: 独占创建前核对目标关联

**Files:** `setup/src/{sourceStore,sourcePreparation}.ts`、`src/typings/becoder-source.d.ts`、`cph/src/{problemStore,extension,importController}.ts`、`oj/src/{extension,importController}.ts`；测试 `setup/test/{sourceStore,sourcePreparation}.test.ts`、`cph/test/{problemStore,ojWorkflow}.test.ts`。

**Interfaces:** 将 `SourceLookupRequest.assertAssociation(sourceUri: string, phase: 'beforeCreate' | 'existing'): Promise<void>` 传到准备逻辑。给 `SourceStore.openOrCreate` 末尾增加 `beforeCreate(sourcePath: string): Promise<void>`，由 Setup 转 URI。CPH 内部增加 `inspectExact(source: string, phase: 'beforeCreate' | 'existing'): Promise<ExactRecord>`，`ExactRecord` 为 `{ kind: 'missing' }`、`{ kind: 'invalid' | 'unreadable' }` 或 `{ kind: 'valid'; problem: StoredProblem }`。新增只供 OJ 使用的 `inspectSourceAssociation(sourceUri: string, phase: 'beforeCreate' | 'existing'): Promise<AssociationCheck>`。`AssociationCheck` 的非有效分支沿用 `ExactRecord`，有效分支为 `{ kind: 'valid'; url: string; local: boolean; revision: string }`，不传样例正文。保留信任、URI、根目录校验，查询失败不能降级为未关联。原 `readProblemAssociation` 和 `readBeaconAssociation` 返回契约不变。

- [x] 写 `rejects orphan conflict before wx`，留下异题的当前路径精确记录、移除源码，断言 `assert.equal(createCalls, 0)`、`assert.equal(existsSync(source), false)`。同题、没有记录、坏记录分别对照取题与导入。
- [ ] 写 `rechecks after preflight`，等待期间插入第二候选、同名文件或替换目录；断言 `assert.equal(templateWrites, 0)`，取消后不再打开文件。跑 A–F，确认旧实现先建后拒的失败证据。
- [x] 从常规读取抽取精确路径检查。仅 `beforeCreate` 允许目标源码尚不存在；校验父目录、目标和记录身份，区分精确记录缺失与读错。常规 `load` 仍要求源文件存在，`unsafe-path`、`changed` 等原样传递。
- [x] `withPreparedSource` 显式传递 `operation: 'get' | 'import'`；浏览器取题传 `get`，浏览器及题面导入传 `import`。两种操作都拒绝确切异题，精确记录损坏仅阻断导入。
- [x] 唯一目录确认无候选后、`wx` 前调用预检；异步返回后复核根、目录、取消和唯一性。`EEXIST` 重新定位，绝不覆盖竞争者。创建或复用后再做 `existing` 复核，再进入模板和打开流程。后验失败不得删除已变化文件。
- [x] 重跑 A–F；核实未保存文档、现有空文件都不套模板。审查分界：`fix(setup): check exact associations before creating sources`。

### Task 3: 按操作解释本地记录异常

**Files:** `oj/src/{extension,importController,messages}.ts`、`cph/src/{extension,importController,judgeSession,judgeView}.ts`、`oj/l10n/bundle.l10n.zh-cn.json`、`cph/l10n/bundle.l10n.zh-cn.json`；测试 `cph/test/{extension,importController,ojWorkflow}.test.ts`、`oj/test/pendingQuery.test.ts`。

**Interfaces:** 在 `oj/src/extension.ts` 用局部 `assertAllowed(operation: 'get' | 'view' | 'import' | 'submit', state: 'missing' | 'invalid' | 'unreadable' | 'local' | 'same' | 'other' | 'unknown', independentlyIdentified: boolean): void`。由 Task 2 的状态和站点解析得出身份。沿用 Task 2 传入的操作；题面和源码提交保留独立核验。

- [x] 写 `applies local errors per action`：损坏 JSON、非法字段、不可读各跑浏览器取题/导入、题面导入、看题、样例运行、两种提交。独立可识题时 `assert.equal(viewOpened, true)`；坏记录且无法可靠核对提交身份时 `assert.deepStrictEqual([sampleWrites, runs, submissions], [0, 0, 0])`，普通编译仍可用。
- [x] 写 `refuses proven mismatch only`：明确异题时四个官网相关入口停止，本地有效样例可跑；本地路径型 URL 和外站未知链接不误报为已确认异题。身份不足时提示未提交。跑 A–F，确认旧提示或阻断与决策表不符。
- [x] 让取题只准备源码并开题面；看题保留独立识题路径。CPH 导入和运行在写入或启动前拒绝坏记录。普通打开未命中只显示未关联，主动运行样例才创建本地题，保留显式 `openCurrent` 创建命令。
- [x] 在错误源区分记录异常、请求参数错误、身份冲突与无法核对；本地错误不走网站兜底。补齐简中键，保持取消语义及站点错误原样。重跑 A–F，检查提示和副作用计数。审查分界：`fix(cph): report metadata problems by operation`。

### Task 4: 固定原版读写和并发保护

**Files:** `cph/test/{problemStore,importController,ojWorkflow}.test.ts`、`setup/test/sourcePreparation.test.ts`；仅在回归暴露缺口时修改 `cph/src/problemStore.ts` 或 `setup/src/sourcePreparation.ts`。

**Interfaces:** 沿用 `createLocal(source: string): Promise<ProblemSnapshot>`、`importSamplesForSource` 的确认回调、`SourceImportLease.assertCurrent(): void` 和原有 revision 校验。

- [x] 写 `preserves original records across copy and resave`：用固定上游格式夹具独立计算 MD5，断言 `assert.equal(local.url, local.srcPath)`。核对输入输出、ID、限制及检查器字段；旧路径记录和其他目录文件字节不变。夹具测试不能替代真实上游运行。
- [x] 写 `stops after confirmation becomes stale`：暂停确认，分别更换根、源码实体、记录或撤销；断言 `assert.deepStrictEqual(after, concurrentBytes)`、`assert.equal(dirtyDocument.getText(), draft)`。拒绝替换和并发编辑不触发第二次写入。
- [x] 跑 A–F；若保护已满足则保留测试。若失败，只在对应写入点恢复确认后的身份与版本核对，复跑受影响命令及 F。审查分界：`test(cph): cover original records and interrupted imports`。

## 本轮验证记录

- 创建前拒绝孤立冲突；取题和看题在布局完成后再查当前关联，冲突不展示、不采集；触发交题时固定源码，发送前复核最终题目和工作区。准备、读取上下文、最后复核和发送期间的重复指令立即拒绝。
- Setup 42 项、OJ Connect 474 项及解析器、CPH 存储和判断等 88 项、使用本地编译器的 OJ 工作流 4 项通过。测试中的网站发送均为模拟；未运行上游 VSIX。原版格式使用固定夹具核对。
- 新增复现曾出现同题别名无法核验、确认期间改绑仍发送、布局改绑仍打开；修正后定向测试通过。一次 OJ 全套因旧替身将复核视为另一请求而超时，定向运行复现计数不符及挂起；改用四个独立等待点后，106 项定向回归和整套复跑均通过。
