# BeCoder 2.4.0 · F 浏览器、链接与 OJ Connect Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 在五站已验收行为上迁移浏览器宿主和七项交互，保护提交、登录、草稿和题面。

**Architecture:** 主进程掌管真实网页、会话、发送和请求有效性；工作台处理编辑组、显示、焦点、菜单和打开意图。按 [OJ Connect 架构](../../oj-connect/architecture.md) 保留站点事务；快速打开、通用链接和业务入口分开测试。

**Tech Stack:** Electron WebContentsView、工作台 IPC、TypeScript、Mocha、受控站点。

**Spec:** [已批准设计](../specs/2026-12-18-becoder-240-design.md) · [总计划与验证约定](2026-12-18-becoder-240-kernel.md) · [路径表 · F](2026-12-18-becoder-240-paths.csv)

## Global Constraints

- 依赖 A–E。两处 browserView 目录 21 个文本冲突、135 个区块；加快速打开和终端链接共 23 个、141 个区块。两份同名新增测试必须合并覆盖。
- 保留全局、工作区、临时会话范围和原存储位置，不引入 affinity、远程或 Agent 所有者。应用不保存网页输入，日志和 Beacon 不接收。
- 下文 P = `src/vs/platform/browserView/`，V = `src/vs/workbench/contrib/browserView/`，OJ = `extensions/becoder.oj-connect/`。主进程用 `scripts/run-browser-session-tests.mts` 的显式清单；新增主进程用例要先纳入清单或对应隔离驱动。
- 适用总计划的基线、排除项、回退和验证约定；本文的提交标题仅供获授权后使用。

## Review Focus

1. F1：切换标签后到达的旧截图和旧图标不得污染新页。
2. F2：复制非活动临时标签不继承身份、表单或模拟 UA。
3. F3：遮挡层叠时通知最后移除前不能点穿；弹窗不能跨导航应答。
4. F4：完整 localhost 网址中的端口不是文件行号，快速切回文件搜索不受迟到候选干扰。
5. F5：受理不明时重连、关闭、复制和迟到回执不得导致第二次发送。

---

### F1：迁移宿主与真实会话

**文件：** P 下 `common/browserView.ts`、`electron-main/browserView.ts`、`electron-main/browserViewMainService.ts`、`electron-main/browserSession.ts`、`electron-main/browserSessionPermissions.ts`；V 下 `electron-browser/browserViewWorkbenchService.ts`、`electron-browser/features/webContentsViewRendererFeature.ts`；适配新增 `electron-browser/webContentsViewHost.ts`、P 下 `common/browserViewFocus.ts` 与 `electron-main/browserViewFavicon.ts`。

**接口：** `WebContentsViewHost.setModel(model: IBrowserViewModel | undefined): void`、`setVisible(visible: boolean, immediate?: boolean): void`、`layout(): void`、`tryFocus(): boolean`。复用本地会话和主页标识。

- [ ] 在所列测试中固定 `F1 迁移宿主与真实会话`：A 页截图挂起时切换到首页/B 页再返回；断言旧图、图标、定时器和焦点均不跨模型。多窗口持久范围一致，未受信任的非空工作区仍强制临时。
- [ ] 按总计划预检并在改动前执行下列验证，记录未满足的断言和已有保护项。
- [ ] 以本地会话复核、存储、请求取消和站点桥为起点，对齐上游 IPC、焦点、裁剪、导航和销毁事件；解绑时令未完成截图失效，隐藏不重抢焦点。
- [ ] 合并 P 下 `test/electron-main/browserViewFavicon.test.ts` 的缓存、跨站导航和迟到用例。检查首页、跨窗口切换、缩放、侧栏拖动与首末像素命中。
- [ ] 重建后逐条执行：`npm run test-browser-session`、`X(src/vs/workbench/contrib/browserView/test/electron-browser/webContentsViewHost.test.ts)`、`X(src/vs/workbench/contrib/browserView/test/electron-browser/browserViewWorkbenchService.test.ts)`、`X(src/vs/workbench/contrib/browserView/test/electron-browser/webContentsViewRendererFeature.test.ts)`、`N(src/vs/platform/browserView/test/common/browserViewFocus.test.ts)`。预期：相同范围保持原隔离规则，无跨页污染、定时器复活或焦点错投。
- [ ] 复核本任务路径、差异和检查点：`refactor(browser): update page hosting without changing session ownership`。

### F2：复制标签和隔离设备模拟

**文件：** V 下 `common/browserEditorInput.ts`、`electron-browser/features/browserTabManagementFeatures.ts`、`electron-browser/features/browserEditorEmulationFeatures.ts`；P 下 `electron-main/browserViewEmulator.ts`、`test/electron-main/browserViewEmulator.test.ts`。

**接口：** `DuplicateTabAction.run(accessor: ServicesAccessor, resource?: URI, context?: IEditorCommandsContext): Promise<void>`；使用上下文标签及实际会话，不读碰巧处于活动状态的标签。

- [ ] 在所列测试中固定 `F2 复制标签和隔离设备模拟`：`copyIndex === originalIndex + 1`，切换到副本且原页保留；临时范围新建独立会话；来源无效时新增标签数为 0。模拟值只影响原标签。
- [ ] 按总计划预检并在改动前执行下列验证，记录未满足的断言和已有保护项。
- [ ] 只给单个浏览器标签右键增加复制命令。首页复制为新首页；网页只使用已导航 URL，保留编码、参数与锚点。持久范围冲突或失效则提示并停止。
- [ ] 不复制表单、浏览栈、请求、评测跟踪和单标签模拟。合并明暗适配及 UA 测试，核对恢复默认、其他窗口、后台请求和重连；不增加持久 UA 或改变既有跨窗口复制。
- [ ] 重建后逐条执行：`X(src/vs/workbench/contrib/browserView/test/electron-browser/features/browserTabManagementFeatures.test.ts)`、`npm run test-browser-session`。预期：无自动取题、导入或提交；副本、原页和其他页面相互独立。
- [ ] 复核本任务路径、差异和检查点：`feat(browser): duplicate tabs with explicit session boundaries`。

### F3a：分离网页遮挡与变暗

**文件：** V 下 `electron-browser/overlayManager.ts`、`electron-browser/webContentsViewHost.ts`、`electron-browser/browserView.contribution.ts`、`electron-browser/media/browser.css`。

**接口：** `workbench.browser.dimOnOverlay` 默认 `false`；遮挡集合决定隐藏和点击隔离，设置只调普通遮挡视觉。

- [ ] 在所列测试中固定 `F3a 分离网页遮挡与变暗`：普通菜单覆盖时 `visible === false` 且 `dimmed === false`；实际通知重叠时 `dimmed === true` 且有说明。交换关闭次序，仅最后遮挡消失才恢复原生页。
- [ ] 按总计划预检并在改动前执行下列验证，记录未满足的断言和已有保护项。
- [ ] 分别处理首页、截图占位、普通浮层、通知和拖动。覆盖显式开启、明暗主题和动态设置，避免覆盖消失时点击穿透。
- [ ] 验证取题按钮优先于地址文本、分页切回后的焦点与页面位置，检查开关不影响登录态和评测。
- [ ] 重建后逐条执行：`X(src/vs/workbench/contrib/browserView/test/electron-browser/overlayManager.test.ts)`、`X(src/vs/workbench/contrib/browserView/test/electron-browser/webContentsViewHost.test.ts)`、`X(src/vs/workbench/contrib/browserView/test/electron-browser/browserProblemLayout.test.ts)`。预期：层叠遮挡、窄栏与缩放测试通过，未引入额外闪烁。
- [ ] 复核本任务路径、差异和检查点：`fix(browser): separate overlay occlusion from dimming`。

### F3b：统一网站弹窗和 HTTPS Basic

**文件：** P 下 `common/browserView.ts`、`electron-browser/preload-browserView.ts`、`electron-main/browserView.ts`、`electron-main/browserViewDebugger.ts`，新增 `electron-main/browserViewDialogs.ts`、`test/electron-main/browserViewDialogs.test.ts`；V 下新增 `electron-browser/browserDialogs.ts`。核 `src/vs/platform/native/electron-main/auth.ts` 的代理归属。

**接口：** `BrowserViewDialogs.request(dialog: Omit<IBrowserViewDialog, "requestId">, respond: (response: IBrowserViewDialogResponse) => void, isValid?: () => boolean): void`；`respond(requestId: string, response: IBrowserViewDialogResponse): boolean`、`cancelInvalid(): void`、`settleAll(): void`。

- [ ] 在所列测试中固定 `F3b 统一网站弹窗和 HTTPS Basic`：受控网页覆盖 HTTPS/HTTP、同源/跨源、嵌入、后台、代理、失效和晚答。断言每项只结算一次，`prompt` 确认空值为 `""`，取消为 `null`；不可交互任务不弹窗、不代答并有终态。
- [ ] 按总计划预检并在改动前执行下列验证，记录未满足的断言和已有保护项。
- [ ] 将主进程用例接入显式清单。仅可见页面、网站 Basic、合法顶层或正在导航主框架的 HTTPS 来源允许输入，显示协议、主机、非默认端口；HTTP 明示原因并取消，不改写地址。保持普通访问、站点表单和代理认证。
- [ ] 统一 alert/confirm/prompt，标注网站来源或嵌入页，保留默认文本、中文与浏览器限制。隐藏时收起，恢复只展示仍有效请求；导航、移除框架、崩溃、关闭时清理，禁止网页回答授权产品操作。
- [ ] 在最终 Electron 实测预加载与弹窗事件，分开测试普通可见标签、后台业务和用户验证码；后台需要人工操作时依发送阶段反馈。不得依靠未核实内部事件或无限阻塞等待。
- [ ] 重建后逐条执行：`npm run test-browser-session`、`X(src/vs/workbench/contrib/browserView/test/electron-browser/webContentsViewHost.test.ts)`。预期：错误来源没有输入框，旧回答不交新页，业务日志、Beacon、OJ 不含输入内容。
- [ ] 复核本任务路径、差异和检查点：`feat(browser): scope site dialogs to visible valid pages`。

### F4：区分快速打开和通用链接

**文件：** 改 V 下 `electron-browser/features/browserTabManagementFeatures.ts`、`src/vs/workbench/contrib/externalUriOpener/common/configuration.ts`、同目录 `externalUriOpenerService.ts`、`src/vs/workbench/contrib/search/browser/anythingQuickAccess.ts`。核 `src/vs/editor/contrib/links/browser/links.ts` 与 `src/vs/workbench/contrib/terminalContrib/links/browser/terminalLinkOpeners.ts`。

**接口：** `getLinkHandlers(href: string, token: CancellationToken): Promise<readonly ILinkHandler[]>` 保持通用语义；仅普通快速打开的 `_getLinkPicks(filter: string, token: CancellationToken)` 在本地投影首选项。

- [ ] 在所列测试中固定 `F4 区分快速打开和通用链接`：输入普通网页、题目、学校网址和 `http://localhost:8080/a%20b?q=1#s`：`handlers[0].id === "workbench.integratedBrowser"`（对快速打开投影后的处理器断言），仅首项标为默认且选中；输入、取消、迟到时 `openCount === 0`。
- [ ] 按总计划预检并在改动前执行下列验证，记录未满足的断言和已有保护项。
- [ ] 为通用 `workbench.externalUriOpeners` 注册可选内置处理器，保留 `workbench.browser.openLocalhostLinks`、原规则与信任检查；仅配置匹配时按通用规则选用，不预置全站或 OJ 接管。
- [ ] 普通 Ctrl+P 在行号解析前仅识别完整有效 HTTP(S)，不预载、查题或改全局规则；即使通用规则要求外部，内置仍置首。Enter 执行选中项，明确外部直达，Esc 取消，内置失败明确提示不转外部；支持时 Alt+Enter/侧边按钮从来源组旁打开。
- [ ] 对比同一地址的编辑器、终端、OJ 登录/恢复与快速打开，保留参数、端口、锚点和原编码。验证快速替换查询、恢复文件搜索、无效地址、裸域名、题号、Windows 路径、符号、命令、文件专用选择器和多窗口。
- [ ] 重建后逐条执行：`W(src/vs/workbench/contrib/search/test/browser/anythingQuickAccess.test.ts)`、`N(src/vs/workbench/contrib/externalUriOpener/test/common/externalUriOpenerService.test.ts)`、`X(src/vs/workbench/contrib/browserView/test/electron-browser/features/localhostLinkOpener.test.ts)`。预期：未选择不导航；单次明确选择有效，不循环、不改设置、不触发取题、建源码、导入或提交。
- [ ] 复核本任务路径、差异和检查点：`feat(quick-open): prefer the integrated browser for web URLs`。

### F5：验证五站全过程及异常恢复

**文件：** P 下 `electron-main/browserSessionNetwork.ts`、`electron-main/browserViewMainService.ts`、`electron-main/atcoderTransaction.ts` 与各站原有服务；V 下 `electron-browser/features/browserProblemFeature.ts`、`electron-browser/features/browserOjConnectFeature.ts`；`extensions/becoder.oj-connect/src/extension.ts`、`extensions/becoder.oj-connect/src/workflowController.ts`、`extensions/becoder.oj-connect/src/adapters/submissionSession.ts`、`extensions/becoder.oj-connect/src/statementCache.ts`。扩展回归 `test/submissionController.test.ts`、`test/submissionSession.test.ts`、`test/statementTranslation.test.ts`、`test/recordController.test.ts`。

**接口：** 保持已有来源页、工作区、会话及提交尝试身份。提交前检查与发送同手动重连互斥，重叠提交按窗口即时拒绝。

- [ ] 在所列测试中固定 `F5 验证五站全过程及异常恢复`：模拟受理前断开、发送后回执不明、晚到、重连、换账号、切换工作区和关闭。断言未发送为 0，可能已发送场景 `sendCount === 1`；后续只读核对，不自动打开、刷新或重放。
- [ ] 按总计划预检并在改动前执行下列验证，记录未满足的断言和已有保护项。
- [ ] 用受控页面逐站覆盖洛谷、Codeforces、AtCoder、牛客、蓝桥。Get Problem 绑定来源页，切标签不取消；原页导航、刷新、关闭或关联失效则取消。快捷键只用当前允许的持久会话，发送前再核对；单受信任本地目录、题目、源码和脏稿校验不放宽。
- [ ] 核对用户主动重连不清站点数据，保留蓝桥官网核对引导、AtCoder 对应提交入口及网站草稿。分清 Get、CPH 显式导入、提交和只读查询；现有站点流程发生差异时以已验证契约为准，不推测线上 DOM。
- [ ] 回归窄宽度优先显示 Get Problem、目标语种进度、右上元数据与标签、双语题面结构、公式、缓存和 Beacon 精确读取。G3 由负责人逐站记录登录、取题、手动提交、回执与异常引导。
- [ ] 重建后逐条执行：`npm run test-browser-session`、`npm run test-lanqiao-session`、`X(src/vs/workbench/contrib/browserView/test/electron-browser/browserProblemFeature.test.ts)`、`X(src/vs/workbench/contrib/browserView/test/electron-browser/browserOjConnectFeature.test.ts)`、`X(src/vs/workbench/contrib/browserView/test/electron-browser/browserProblemLayout.test.ts)`、`npm --prefix extensions/becoder.oj-connect run typecheck`、`npm --prefix extensions/becoder.oj-connect run build`、`npm --prefix extensions/becoder.oj-connect run test`、`npm --prefix extensions/becoder.oj-connect run test-render`、`npm --prefix extensions/becoder.cph run test-focus`。预期：受控环境没有重复发送、身份串用或样例改写。线上结果单列；运行器成功不等同真实站点验收。
- [ ] 复核本任务路径、差异和检查点：`test(oj-connect): preserve submission and statement behavior through the upgrade`。
