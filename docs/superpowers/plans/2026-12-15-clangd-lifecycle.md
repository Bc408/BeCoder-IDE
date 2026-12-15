# clangd 单程序生命周期 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 临时读题或切换面板时复用可见程序的服务，真实切换时安全退役旧服务。

**Architecture:** 用程序身份和可见性选择唯一目标，交给现有 `CurrentProgram` 管理进程。请求层单独核对文档版本与服务代次，只忽略有明确依据的过期取消。

**Tech Stack:** TypeScript、VS Code 文本及 Notebook API、clangd、Language Client、Node 测试。

**Spec:** [统一设计 §3](../specs/2026-12-15-programming-workflow-reliability-design.md) · [语言服务决定](../../c-cpp-language-services-decisions.md) · [执行约定](2026-12-15-programming-workflow-reliability.md)

## Global Constraints

- 路径相对 `extensions/llvm-vs-code-extensions.vscode-clangd/`。始终至多一个实例；不建池、不后台扫描、不从其他分栏任选一份源码。
- 不改变 GCC 可见诊断、用户编译配置、编辑范围或真实故障处理。普通文字变化使旧请求过期，不单独触发进程重启。
- 程序身份包含文档实体、文件身份及 Notebook 所属和单元身份；服务及配置代次继续独立校验。

## Review Focus

1. 题面、终端、Beacon、CPH 临时获焦而原程序仍可见，PID 不变（Task 1）。
2. 无新活动编辑器事件时隐藏、关闭原程序，仍能释放；其他分栏不被自动选中（Task 1）。
3. 同路径重建、配置变动、Notebook 切块不能被复用逻辑遮蔽（Task 2）。
4. A → B → C 快速切换或旧进程无法退出，不能并存或重放 B（Task 2）。
5. 补全、操作解析和编辑迟到不写新程序；同类真实错误仍可见（Task 3）。

---

## 验证命令

- A：`npm run compile-oi-extensions`（120 秒）；B：`npm --prefix extensions/llvm-vs-code-extensions.vscode-clangd run test:node`。新 `test/node/*.test.ts` 由 `test/build.mts` 发现，核对实际输出的用例名。
- 隔离编辑器验收另计。先检查 `test/runEditorIntegration.cts` 的证据目录和独立用户数据、扩展目录，将指向历史任务的输出改到本轮隔离目录。取得运行范围且 staged 与改动匹配后，执行 C：`node extensions/llvm-vs-code-extensions.vscode-clangd/test/build.mts editor`，再执行 D：`node extensions/llvm-vs-code-extensions.vscode-clangd/test/runEditorIntegration.cts --stage ../VSCode-win32-x64`。

### Task 1: 只保留仍然可见的原程序

**Files:** 修改 `src/extension.ts`，新增 `src/programSelection.ts`、`test/node/programSelection.test.ts`；核对 `src/managedDocuments.ts` 及 `test/node/managedDocuments.test.ts`。

**Interfaces:** 新增 `selectProgram<K>(active: K | undefined, previous: K | undefined, isVisibleAndValid: (key: K) => boolean): K | undefined`。参数 `active` 仅来自合格活动文本或当前 Notebook 选中程序块；输出交给 `CurrentProgram.select(key: K | undefined): void`。

- [x] 写 `keeps only the visible previous program`，对四种临时焦点断言 `assert.equal(selectProgram(undefined, a, visible), a)`；有活动 B 时选 B。写 `does not elect another visible split`，A 隐藏即 `assert.equal(selectProgram(undefined, a, hidden), undefined)`。补 Notebook 仍可见但原单元已删除或不再有效。
- [ ] 跑 A、B，基于现有 `refresh` 事件序列复现无活动源码即停服。纯函数测试若尚未编译，先用已有调用路径的事件夹具获得行为证据。
- [x] `refresh` 先取合格主动目标，否则仅复查原目标。监听可见文本、可见 Notebook、选中单元、文档关闭及必要的单元可见范围变化；用原对象及所属关系判断，不凭同名 URI 判定，立即注册释放。
- [x] 重跑 A、B，核对临时离开后启动一次、停止零次，真正隐藏后停止一次。审查分界：`fix(clangd): retain the visible program across focus changes`。

### Task 2: 复核真实切换和退出顺序

**Files:** `src/{extension,currentProgram,managedDocuments}.ts`，`test/node/{currentProgram,managedDocuments}.test.ts`、`test/native.ts`。

**Interfaces:** 复用 `CurrentProgram.select`、`retireProgram`、`ManagedDocumentRegistry.capture` 与 `isCurrent`。程序选择只比较实体与有效配置，请求快照额外比较文档版本、`fileIdentity`、`serverGeneration` 和 `configurationGeneration`。

- [x] 写 `only starts latest after confirmed retirement`：挂起 A 的退出，再选择 B 和 C，断言 `assert.deepStrictEqual(starts, ['A'])`；确认关闭后为 `['A', 'C']`，`assert.equal(maxAlive, 1)`。失败时不得越过未确认退出启动 C。
- [x] 写 `same URI replacement changes lifetime`：分别编辑同实体、重建同路径、切换单元、修改配置、主动重启及异常退出。断言普通编辑仅使请求失效，其他有效切换生成新代，异常重试最多一次。跑 A、B，保留已通过的约束。
- [x] 核对既有 watcher、强制刷新和异常处理未被 Task 1 短路。仅在失败处修复身份比较或退役顺序，沿用单一最新目标，不增加等待队列。复跑 A、B 并复核事件顺序。审查分界：`test(clangd): cover replacement and retirement races`。

### Task 3: 限定取消处理，拒绝迟到结果

**Files:** `src/clangd-context.ts`、`src/currentDocumentEdits.ts`，新增 `test/node/requestLifecycle.test.ts` 及仅在复用时抽出的 `src/requestLifecycle.ts`，复用 `test/currentEdits.ts`、`test/native.ts`。

**Interfaces:** 提取 `isExpectedCancellation(error: unknown, cancelled: boolean, stale: boolean, retiring: boolean): boolean`。只接受已取消或过期请求的协议取消，以及主动退役且旧代失效的连接释放；按各 provider 原契约返回无结果。

- [x] 写 `rejects late resolve and edits`，延迟补全、`resolveCompletionItem`、`resolveCodeAction`、编辑结果，再切文档或服务，断言 `assert.equal(appliedEdits, 0)`。写 `does not suppress current failures`，覆盖当前连接异常、真实服务报错及仅消息文本相似的异常，`await assert.rejects(request(), realError)`。
- [ ] 跑 A、B；确认旧请求抛出预期取消或解析路径缺少复核。检查实际依赖的错误类型及协议码，不能仅按英文文本或全局日志级别拦截。
- [x] 在通用 guard 和绕过它的解析、编辑入口，分别在请求前、异步返回后和应用编辑前校验快照。只在异常分支应用上述判别，保留范围保护与当前真实错误。复跑 A、B。
- [ ] 交隔离验收 C、D，记录相同操作下的进程身份、启停顺序、取消分类和实际补全、导航、重命名结果。没有逐次焦点证据时不把原日志全部启停归因于切焦。审查分界：`fix(clangd): discard stale provider cancellations safely`。

## 本轮验证记录

使用 `npm.cmd --prefix extensions/llvm-vs-code-extensions.vscode-clangd run test:node` 运行类型检查和 28 项 Node 回归，均通过。PowerShell 包装器首次未启动测试；实际首轮同路径替换有 1 项回归失败，修正服务快照后通过。复审用真实临时文件和生产监听入口复现同路径删除、创建被合并为 Change 时不恢复（27/28）。补充 Change 监听后，原地保存不重启，同路径替换无需切焦即可恢复，重复通知不再重启。挂起退出时 A → B → C 只启动 A、C，同时最多一个服务。新增隔离编辑器场景未执行，真实 PID 及补全、导航、重命名效果待验收。
