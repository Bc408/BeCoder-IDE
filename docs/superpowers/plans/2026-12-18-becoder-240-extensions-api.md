# BeCoder 2.4.0 · D 扩展宿主、保护与时间线 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 补齐 1.150 正式扩展接口和本地历史入口，统一 13 个内置扩展的保护。

**Architecture:** 安装、扫描、加载读取同一产品策略。正式 API 贯通声明、两类扩展宿主、进程通信、视图与本地历史；兼容号在 G1 前仅用于隔离候选。

**Tech Stack:** vscode.d.ts、Extension Host、Web Worker、Open VSX、VSIX、Timeline。

**Spec:** [已批准设计](../specs/2026-12-18-becoder-240-design.md) · [总计划与验证约定](2026-12-18-becoder-240-kernel.md) · [路径表 · D](2026-12-18-becoder-240-paths.csv)

## Global Constraints

- 依赖 B、C；以[设计第 4、6 节](../specs/2026-12-18-becoder-240-design.md)的 13 个完整 ID 及三项禁用名单为准，产品运行时只读 `product.json`。
- 保持显式扩展开发例外、现有启停权限和数据。时间线默认隐藏，普通窗口 `workspace.isAgentManaged === false`。
- 适用总计划的基线、排除项、回退和验证约定；本文的提交标题仅供获授权后使用。

## Review Focus

1. D1：更高版本的用户或工作区同 ID 副本不得覆盖受保护内置实现。
2. D1：不删副本、不重置禁用；普通第三方更新及开发调试仍有效。
3. D2：工作区提供者无 URI，不能伪造文件 URI 路由。
4. D3：关闭视图后重启不应再自动出现。
5. D4：宿主、扫描和安装对同一版本应作同一决定。

---

### D1：统一安装、扫描和加载策略

**文件：** 改 `product.json`、`src/vs/platform/extensionManagement/common/allowedExtensionsService.ts`、`src/vs/platform/extensionManagement/common/extensionsScannerService.ts`、`src/vs/workbench/services/extensions/common/extensionsUtil.ts` 及 `src/vs/workbench/services/extensions/electron-browser/cachedExtensionScanner.ts`。检查 `build/lib/test/oiExtensionBoundary.test.ts` 与包验证器。

**接口：** `IProductService.protectedExtensions` 为唯一运行时输入；给工作台 `dedupExtensions` 在 `logService` 后增加必传参数 `protectedExtensions: readonly string[] | undefined` 并更新调用者。复用 `extensionGalleryService.ts` 已有的 `isProtectedExtensionId(extensionId: string, protectedExtensions: readonly string[] | undefined): boolean` 判定；如需避免循环依赖，将纯判断下移到公共模块并保留原导出。

- [ ] 在所列测试中固定 `D1 统一安装、扫描和加载策略`：对全部 ID 及大小写变体断言 `winner.extensionLocation === builtin.extensionLocation`；对未保护高版本与开发副本检查相反分支。验证禁用、缓存重启与文件留存。
- [ ] 按总计划预检并在改动前执行下列验证，记录未满足的断言和已有保护项。
- [ ] 在现有 11 项增补 `becoder.oj-connect` 和 `becoder.notebook`，删除 8 项硬编码表，保留启停偏好、禁用名单和普通第三方版本选择。
- [ ] 市场、VSIX、更新、启动扫描及缓存命中走同一规则；测试和包校验用设计清单独立对照，不能只对产品配置自比。
- [ ] 重建后逐条执行：`N(src/vs/platform/extensionManagement/test/node/extensionsScannerService.test.ts)`、`N(src/vs/workbench/services/extensions/test/common/extensionsUtil.test.ts)`、`W(src/vs/workbench/services/extensionManagement/test/browser/extensionEnablementService.test.ts)`、`node --test build/lib/test/oiExtensionBoundary.test.ts`。预期：13 项完整且不重复，用户副本保留，开发和普通扩展示例符合原行为。
- [ ] 复核本任务路径、差异和检查点：`fix(extensions): enforce one protected builtin policy`。

### D2：迁移两路 Timeline API

**文件：** 改 `src/vscode-dts/vscode.d.ts`、`src/vs/workbench/api/common/extHost.api.impl.ts`、`src/vs/workbench/api/common/extHost.protocol.ts`、`src/vs/workbench/api/common/extHostTimeline.ts`、`src/vs/workbench/api/browser/mainThreadTimeline.ts` 和 `src/vs/workbench/contrib/timeline/common/timelineService.ts`；移入两份 API 测试。

**接口：** `workspace.registerTimelineProvider(id: string, label: string, scheme: string | readonly string[], provider: TimelineProvider): Disposable`；`workspace.registerWorkspaceTimelineProvider(id: string, label: string, provider: WorkspaceTimelineProvider): Disposable`。前者 `provideTimeline(uri, options, token)`，后者 `provideWorkspaceTimeline(options, token)`，均返回 `ProviderResult<Timeline>`。

- [ ] 在所列测试中固定 `D2 迁移两路 Timeline API`：分别注册文件、文件夹、工作区；断言分页游标、命令参数和变化通知准确，取消或注销后迟到结果不再消费；验证 `isAgentManaged === false`。
- [ ] 按总计划预检并在改动前执行下列验证，记录未满足的断言和已有保护项。
- [ ] 对齐稳定声明、扩展侧注册、主线程转发、取消、变更、URI 恢复和资源释放；普通窗口值与 Beacon 模式无关。
- [ ] 核对旧两参数提案的使用者、提案映射与生成输入，迁完使用者并通过声明检查后再移除 `src/vscode-dts/vscode.proposed.timeline.d.ts`。不恢复被裁剪运行服务。
- [ ] 重建后逐条执行：`npm run vscode-dts-compile-check`、`W(src/vs/workbench/api/test/browser/extHostTimeline.test.ts)`、`W(src/vs/workbench/api/test/browser/mainThreadTimeline.test.ts)`、`W(src/vs/workbench/api/test/browser/extHostWorkspace.test.ts)`、`N(src/vs/workbench/contrib/timeline/test/common/timelineService.test.ts)`。预期：两套请求互不串线，声明检查、取消和释放测试通过。
- [ ] 复核本任务路径、差异和检查点：`feat(api): implement stable resource and workspace timelines`。

### D3：按需打开时间线

**文件：** 改 `src/vs/workbench/workbench.common.main.ts`、`src/vs/workbench/contrib/timeline/browser/timeline.contribution.ts`、`src/vs/workbench/contrib/timeline/browser/timelinePane.ts`、`src/vs/workbench/contrib/localHistory/browser/localHistoryTimeline.ts` 和 `build/lib/test/oiExtensionBoundary.test.ts`。

**接口：** 接 D2，视图描述符 `hideByDefault = true`；沿用原视图持久化、本地历史服务和恢复命令。

- [ ] 在所列测试中固定 `D3 按需打开时间线`：`assert.deepStrictEqual([fresh, reopenedAfterShow, reopenedAfterHide], [false, true, false])`；无 Git 的隔离样例可查看、比较和恢复前一版。
- [ ] 按总计划预检并在改动前执行下列验证，记录未满足的断言和已有保护项。
- [ ] 调整原先完全禁止注册视图的测试，只允许时间线注册，保留禁止 SCM 断言。补简中“打开视图”入口，核对实际无历史时空态。
- [ ] 用临时文件生成两个版本，检查恢复前的脏稿保护、关闭重启和存储边界；不另建数据库，不写入 Beacon。
- [ ] 重建后逐条执行：`W(src/vs/workbench/contrib/timeline/test/browser/timeline.contribution.test.ts)`、`W(src/vs/workbench/contrib/timeline/test/browser/timelinePane.test.ts)`、`X(src/vs/workbench/services/workingCopy/test/electron-browser/workingCopyHistoryService.test.ts)`、`node --test build/lib/test/oiExtensionBoundary.test.ts`。预期：视图可发现且不抢默认布局，历史内容与恢复结果正确。
- [ ] 复核本任务路径、差异和检查点：`feat(timeline): expose local history on demand`。

### D4：验证两个宿主及版本协商

**文件：** 核 `src/vs/platform/extensionManagement/common/extensionGalleryService.ts`、`src/vs/platform/extensionManagement/node/extensionManagementService.ts`、`src/vs/workbench/services/extensions/electron-browser/localProcessExtensionHost.ts`、`src/vs/workbench/services/extensions/browser/webWorkerExtensionHost.ts`；新增 `scripts/test-becoder-extension-api.mts` 和隔离临时样例。

**接口：** 保持 `extensionApiVersion ?? version`。探针从目标进程读取 `vscode.version`，调用 D2 正式 API 并等待注销。开发和正式两次使用同一探针，进程未启动、无输出或超时必须非零退出。

- [ ] 在所列测试中固定 `D4 验证两个宿主及版本协商`：隔离设置候选号 1.150.0，构造 `^1.140.0`、`^1.150.0`、`^1.151.0` 的最小扩展和匹配平台清单；断言候选、VSIX、扫描可用性为 `[true,true,false]`，两个通过的样例都能激活。
- [ ] 按总计划预检并在改动前执行下列验证，记录未满足的断言和已有保护项。
- [ ] 从当前待验证源码生成独立候选配置与临时用户目录，不修改日常配置或未通过的发行值。以真实产品安装链处理 VSIX；用本地受控响应验证 Open VSX 版本过滤。
- [ ] 分别准备只声明 `main` 及只声明 `browser` 的测试扩展，检查实际运行宿主、版本、注册/变更/取消/注销结果；不能用仅有开发路径的加载证明安装成功。保持各内置扩展自己的引擎下限。
- [ ] 重建后逐条执行：`N(src/vs/platform/extensionManagement/test/common/extensionGalleryService.test.ts)`、`N(src/vs/platform/extensionManagement/test/node/extensionsScannerService.test.ts)`、`node scripts/test-becoder-extension-api.mts`。预期：两宿主、安装、扫描与更新一致，常规窗口无 Agent 身份。G1 在正式配置上重做；任一缺失则阻断切换。
- [ ] 复核本任务路径、差异和检查点：`test(extensions): verify desktop and worker API compatibility`。
