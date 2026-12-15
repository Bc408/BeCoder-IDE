# Beacon 启动、恢复与退出 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 未使用聊天时不加载聊天逻辑；需要聊天时先呈现界面，可靠恢复会话并保存退出。

**Architecture:** 让激活入口先注册命令和视图，把聊天数据恢复交给单个按需初始化过程。设置与翻译共享连接服务，独立于聊天。工作台继续负责窗口关闭协调，采集与权限沿用现有边界。

**Tech Stack:** TypeScript、VS Code Webview、React、esbuild、Node 测试和现有渲染测试。

**Spec:** [统一设计 §2](../specs/2026-12-15-programming-workflow-reliability-design.md) · [冷启动要求](../../beacon/prd.md#冷启动与按需加载) · [现状](../../beacon/implementation-status.md#已知缺口与待验收) · [执行约定](2026-12-15-programming-workflow-reliability.md)

## Global Constraints

- 以下路径相对 `extensions/becoder.beacon/`，另注明仓库根的除外。保持现有布局、历史格式、草稿、附件、选区、设置和翻译入口。
- 有效工作区控制采集资格，模式控制模型可读内容；Blackout 下有效根仍采集。不能以打开聊天作为采集前置条件。
- 聊天未就绪或运行占用时拒绝发送，不排队、不重放，不清草稿和附件。不能拖住编辑、编译、运行、看题与样例。
- 先验证单文件 CJS 包中的实际执行边界。动态导入不能单独证明减少了磁盘读取或解析；不随本次重做打包结构。

## Review Focus

1. 只打开设置、发起翻译或收到工作区事件时，历史和聊天依赖不执行（Task 1）。
2. 并发恢复视图与首次选区只做一次初始化；切换根或页面后不投递过期材料（Task 2）。
3. 慢历史、历史损坏和加载中关闭都不能发送空会话或覆盖旧草稿（Task 2）。
4. Runner、CPH、Notebook 占用期间打开聊天，结束后也不自动发送（Task 2）。
5. 保存失败后用户可以留在窗口；并发退出、宿主取消、真实故障可以区分（Task 3）。

---

## 验证命令

| 编号 | 从仓库根运行 |
| --- | --- |
| A | `npm --prefix extensions/becoder.beacon run typecheck` |
| B | `npm --prefix extensions/becoder.beacon run build` |
| C | `node --test extensions/becoder.beacon/dist-test/attachments.test.cjs extensions/becoder.beacon/dist-test/drafts.test.cjs extensions/becoder.beacon/dist-test/settings.test.cjs extensions/becoder.beacon/dist-test/context.test.cjs` |
| D | `npm --prefix extensions/becoder.beacon test` |
| E | `npm --prefix extensions/becoder.beacon run lint` |
| F | `npm --prefix extensions/becoder.beacon run test-render` |
| G | `npm --prefix extensions/becoder.beacon run test-attachments-render` |

### Task 1: 解除激活对聊天数据的依赖

**Files:** 修改 `src/extension.ts`、`src/connections.ts`、`src/context.ts`；新增 `src/chatRuntime.ts`、`test/startup.test.ts`，在 `build.mjs` 和 `package.json` 的显式清单注册测试。复用 `test/vscodeMock.ts`、`test/settings.test.ts`、`test/translation.test.ts`、`test/context.test.ts`。

**Interfaces:** 保留 `activate(context: vscode.ExtensionContext): Promise<void>`。入口新增 `ensureChat(): Promise<ChatRuntime>` 和 `ensureConnections(): Promise<void>`；`ChatRuntime` 在新文件定义，提供 `restore(): Promise<void>`、`flush(): Promise<void>`、`dispose(): Promise<void>`，继续复用现有历史绑定与消息处理。

- [x] 写 `activation without chat never binds history`，将历史绑定挂起，再激活、打开设置、模拟翻译与取消，触发上下文、保存和关闭命令。断言 `assert.equal(historyBinds, 0)`、`assert.equal(chatLoads, 0)`，设置和编程命令可用；有效根在 Blackout 仍采集，不能多读持久材料。
- [ ] 跑 A、B、D，确认旧入口提前绑定或阻塞。用可控 Promise 和事件顺序断言，避免用固定等待时间判定就绪。
- [x] 先注册视图和命令；把历史绑定、会话与工作区详情恢复移至首次聊天需求。只缓存同一代的初始化，失败后清除失败引用。逐条查 `connections` 到 provider、`context` 到 history 的间接导入和顶层副作用，静态类型用类型导入。
- [x] 设置与翻译只等必要的连接配置，先登记可取消请求再等待，保留翻译进度、重试与设置快照。上下文通知、空闲 flush 不调用 `ensureChat`。复跑 A–E，确认用例实际进入测试清单且连接首次刷新不重复。审查分界：`perf(beacon): defer chat work until requested`。

### Task 2: 区分首次呈现、恢复和可发送

**Files:** `src/extension.ts`、`src/chatRuntime.ts`、`webview/App.tsx`、Task 1 新建的 `test/startup.test.ts`、`test/{attachments,drafts,context}.test.ts`、`test/vscodeMock.ts`。按现有消息契约同步宿主和 Webview 两端。

**Interfaces:** Task 1 的 `ensureChat()` 只在恢复完成后兑现。新增视图状态消息 `{ type: 'chatLoad'; state: 'loading' | 'failed' }`；第一份真实会话快照才表示就绪。沿用 `addSelection(capture)`、`send(text: string, editRevision?: number, expectedViewKey?: string): Promise<void>` 的身份校验。

- [x] 写 `shows shell before first real snapshot`：挂起恢复，断言 `assert.ok(htmlAssigned)`、`assert.equal(snapshots.length, 0)`；模拟未就绪发送、编辑与附件变更、历史失败、释放后迟到，断言 `assert.equal(modelCalls, 0)` 且持久草稿不变。既有同步 resolve 测试改为等待真实快照。
- [x] 写 `shares restore without replay`：恢复视图和选区同时到达，`assert.equal(historyBinds, 1)`；分别切换根、页面、会话、编辑器和 PDF，检查无过期附件。模拟三种运行占用开始和结束，`assert.equal(modelCalls, 0)`，保留原文和附件。跑 A–D，确认原顺序不满足首屏断言。
- [x] 先绑定消息和释放监听，再给 Webview 设置 HTML；先呈现加载态，不构造空历史快照。恢复后复核当前视图、会话及根，才推真实快照。失败只在 Beacon 内显示，能从后续显式打开重新尝试，不写空历史。
- [x] UI 与宿主同时拒绝未就绪的发送和修改。显式选区先捕获，再按 `isCurrent()`、页面访问、根和会话、脱敏及预算重新验证。设置仍走独立快照。复跑 A–G，核对运行期间禁用发送箭头及恢复前后草稿一致。审查分界：`fix(beacon): gate chat actions on restored state`。

### Task 3: 退出时保留保存错误并完成释放

**Files:** `src/extension.ts`、`src/chatRuntime.ts`、Task 1 新建的 `test/startup.test.ts`、`test/{drafts,attachments}.test.ts`、`test/vscodeMock.ts`；从仓库根核对 `src/vs/workbench/contrib/becoder/electron-browser/beaconContext.contribution.ts`，仅在现有关闭契约无法成立时修改。

**Interfaces:** 保留 `_becoder.beacon.flush`、`_becoder.beacon.shutdown`、`deactivate(): Promise<void> | undefined`。`flush()` 可失败并重试，`dispose()` 共享同一份最终释放结果。

- [x] 写 `flush veto leaves chat usable`、`shutdown releases once despite cancellation`，注入保存失败、占用通知取消、真实释放错误及初始化晚到。断言 `await assert.rejects(flush(), saveError)`、`assert.equal(releaseAttempts, 1)`，用户撤销关闭后仍可编辑，迟到结果不落到已关闭页面。跑 A–D 复现具体未释放或错误遮蔽路径。
- [x] `onBeforeShutdown` 只做可撤销保存；`onWillStop` 和停用共享最终释放。标记旧代失效，结束主动工作，按序处理历史、`busyTail`、`setBusy(false)` 和释放；前一步失败仍执行后续清理，保留真实保存错误。仅退出期间已确认通道关闭的取消安静结束。保留主进程窗口重置和采集职责。
- [x] 重跑 A–G；若动核心另跑 `npm run typecheck-client`。复核 `test/productInfo.test.ts` 的单文件加载及 `build.mjs` 的许可输入，若确需拆分物理产物，先列出打包、许可和 `build/azure-pipelines/win32/verify-becoder-package.ps1` 的变更再评审。
- [ ] 交负责人分别测量未开聊天、恢复布局、首次打开的模块执行、绑定、恢复、首屏、可发送时刻以及关闭后草稿和占用。记录宿主无响应是否复现，不由激活时间推定原因。审查分界：`fix(beacon): preserve flush failures during shutdown`。

## 本轮验证记录

- A–G 均通过。启动回归 32 项、附件/草稿/设置/上下文定向 177 项均包含于全套 702 项。扩展类型检查、单文件构建、严格 lint、生产 Webview 和附件无头渲染通过。动态加载延迟模块执行，扩展入口仍为单一 CJS 文件，沿用现有许可收集。
- 复审补测保存期间继续输入、首次打开后元数据失败、首次建档等待中编辑器/PDF/视图失效，以及重绑期间的新输入。新增的 16 项中首先观察到 14 项失败，另复现了重绑争用同一版本。修正后仅原工作区和原租约可重试；关闭前会保存后续输入，真实失败继续否决关闭。
- 首次测试断言类型错误已修正。附件渲染曾在粘贴完成前判断发送按钮状态，改为等待上一张卡片消失且粘贴完成，保留原断言后复跑通过。工作台关闭测试已类型检查，未启动桌面窗口；实际关闭、恢复和耗时待验收。
