# BeCoder 2.4.0 · C 工作台、布局与 Webview Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 同步普通桌面窗口的工作台、布局和弹层，同时保持学习工作流与 Webview 连贯。

**Architecture:** 尺寸由主题尺寸服务和布局层统一解析，Webview 与原生浏览器消费同一内容矩形。前者承载业务页面，后者的挂接、裁剪和焦点由 F 负责。

**Tech Stack:** Workbench、CSS、Electron、Webview、Mocha、Playwright。

**Spec:** [已批准设计](../specs/2026-12-18-becoder-240-design.md) · [总计划与验证约定](2026-12-18-becoder-240-kernel.md) · [路径表 · C](2026-12-18-becoder-240-paths.csv)

## Global Constraints

- 依赖 B；`workbench.experimental.modernUI` 默认开启，`window.density.layout` 默认 `default`；保留已有用户配置、One Monokai、首页、活动栏与空白编辑器。
- 不向 Beacon、题面或编辑器正文扩散毛玻璃。按 [Beacon 入口](../../beacon/README.md) 区分采集、权限、执行和聊天发送。
- 适用总计划的基线、排除项、回退和验证约定；本文的提交标题仅供获授权后使用。

## Review Focus

1. C1：冷启动占位与第一帧边缘必须一致。
2. C1：紧凑布局间距为 0，恢复普通布局应恢复先前值。
3. C2：透明能力未知、高对比及强制颜色下仍清晰。
4. C3：长对话上翻再拖动不能跳到底或吞掉回底部操作。
5. C3：恢复隐藏视图时不得预载聊天或自动发送草稿。

---

### C1：统一几何与标签

**文件：** 按普通窗口适配新增 `src/vs/platform/theme/common/sizes/semanticSizes.ts`，改 `src/vs/workbench/services/layout/browser/layoutService.ts`、`src/vs/workbench/browser/layout.ts`、`src/vs/workbench/contrib/splash/browser/partsSplash.ts` 和 `src/vs/workbench/contrib/modernUI/browser/modernUI.contribution.ts`；引入 `src/vs/platform/theme/common/sizeService.ts`、`src/vs/workbench/services/themes/browser/workbenchSizeService.ts` 和 `src/vs/workbench/contrib/modernUI/browser/media/connectedPaneTabs.css`。

**接口：** `IWorkbenchLayoutService.getPanelSpacing(): number` 返回有效像素；`workbench.sizeCustomizations` 中 `panels.cornerRadius` 范围 0–8，`panels.spacing` 范围 0–16，默认各 4。

- [ ] 在所列测试中固定 `C1 统一几何与标签`：`assert.deepStrictEqual([normal, compact, restored], [16, 0, 16])`；测 0、上限、越界及缺省，确保启动占位和真实分隔条、内容与命中区对齐。
- [ ] 按总计划预检并在改动前执行下列验证，记录未满足的断言和已有保护项。
- [ ] 将尺寸变化传到布局、启动占位、分隔条、编辑组和侧栏，保留窗口外缘留白。显式关闭、紧凑、切主题及缩放分别验证。
- [ ] 让横向面板和侧栏标签跟随 `workbench.experimental.modernUIEditorTabStyle` 的 `connected` / `pill`，默认 connected。核对竖向活动栏和现有首页。
- [ ] 重建后逐条执行：`W(src/vs/workbench/services/layout/test/browser/layoutService.test.ts)`、`W(src/vs/workbench/services/themes/test/browser/workbenchSizeService.test.ts)`、`W(src/vs/workbench/contrib/modernUI/test/browser/modernUI.contribution.test.ts)`、`W(src/vs/workbench/contrib/modernUI/test/browser/roundedCorners.test.ts)`。预期：布局无累计偏差；F 在相同尺寸下继续验证网页点击。
- [ ] 复核本任务路径、差异和检查点：`feat(workbench): align panel geometry and horizontal tabs`。

### C2：工作台弹层及无障碍回退

**文件：** 改 `src/vs/workbench/browser/workbench.contribution.ts` 和 `src/vs/workbench/workbench.desktop.main.ts`；移入 `src/vs/workbench/contrib/modernUI/electron-browser/frostedGlass.contribution.ts`、`src/vs/workbench/contrib/modernUI/browser/media/frostedGlass.css` 及对应测试。

**接口：** `workbench.modernUIFrostedGlass` 随 Modern UI 条件启用；`workbench.modernUIFrostedGlassOpacity` 默认 80，沿用上游 50–100 范围。

- [ ] 在所列测试中固定 `C2 工作台弹层及无障碍回退`：测试显式关闭、减少透明、高对比、强制颜色、合成未知/失败均为实色；确认启用时 `opacity === 80` 仅影响背景。
- [ ] 按总计划预检并在改动前执行下列验证，记录未满足的断言和已有保护项。
- [ ] 按上游普通窗口逻辑注册，保留已有偏好和设置迁移，不引入 Agents 专属窗口、文案和配置。
- [ ] 在菜单、命令面板、悬浮提示验证对比度、打开延迟和切换还原；关闭窗口释放监听。
- [ ] 重建后逐条执行：`W(src/vs/workbench/contrib/modernUI/test/browser/frostedGlassConfiguration.test.ts)`、`X(src/vs/workbench/contrib/modernUI/test/electron-browser/frostedGlass.contribution.test.ts)`、`npm run stylelint`。预期：所有回退条件可独立触发；桌面效果仍交负责人确认。
- [ ] 复核本任务路径、差异和检查点：`feat(workbench): add accessible frosted overlays`。

### C3：保留业务 Webview 状态与阅读位置

**文件：** 改 `src/vs/workbench/contrib/webview/browser/webviewElement.ts` 和 `src/vs/workbench/contrib/webview/electron-browser/webviewElement.ts`，核 `src/vs/workbench/contrib/webviewView/browser/webviewViewPane.ts`。适配缺失的 Webview 测试，回归 `extensions/becoder.beacon/test/render.mjs`、`extensions/becoder.beacon/test/content-render.mts` 和 `extensions/becoder.beacon/test/attachments-render.mjs`。

**接口：** 保留面板可见性、焦点、尺寸和释放信号；`runtimeBusy` 与 `collectionPending` 分开，不将布局变化转成用户发送动作。

- [ ] 在所列测试中固定 `C3 保留业务 Webview 状态与阅读位置`：加载含代码与公式的旧对话，滚到中间连续改宽度，检查首个可见锚点；点击回底部后追加内容应保持底部。隐藏/恢复后 `sendCount === 0`，草稿与附件原样。
- [ ] 按总计划预检并在改动前执行下列验证，记录未满足的断言和已有保护项。
- [ ] 逐项迁移 C 表的编辑组、设置、搜索、工作区、菜单和 Webview 生命周期。保留原有产品首页、快捷键、更新源与独立窗口；不整包带回上游引导、同步或问题上报流程。
- [ ] 复用现有消息协议、可见行复用与离屏策略；验证隐藏聊天不预热、恢复聊天不阻塞编辑，输入和滚动焦点不会跨视图漂移。有效根 Blackout 仍采集但不能读持久记录，无根不补采；时间线不增加材料来源。
- [ ] 保持运行时禁用发送箭头和草稿，不自动重试或重放，核对新旧历史、工具记录及附件往返。发生实测回退才改业务扩展，按 [实现状态](../../beacon/implementation-status.md) 记录证据。
- [ ] 重建后逐条执行：`W(src/vs/workbench/contrib/webview/test/browser/webviewElement.test.ts)`、`X(src/vs/workbench/contrib/webview/test/electron-browser/webviewElement.test.ts)`、`npm --prefix extensions/becoder.beacon run typecheck`、`npm --prefix extensions/becoder.beacon run build`、`npm --prefix extensions/becoder.beacon run test`、`npm --prefix extensions/becoder.beacon run test-render`、`npm --prefix extensions/becoder.beacon run test-attachments-render`、`npm run test-toolbar-hover`。预期：实际执行新构建的 dist-test、网页和附件渲染测试；耗时对照和用户观感由 G3 单列。
- [ ] 复核本任务路径、差异和检查点：`fix(webview): preserve viewport and activity boundaries`。
