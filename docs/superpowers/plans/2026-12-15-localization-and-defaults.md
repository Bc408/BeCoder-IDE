# OJ 简中提示与窗口默认值 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 补全无效题目链接的简中提示，去除被拒绝的默认值注册，同时保留现有外观和个人设置。

**Architecture:** OJ 扩展维护自己的语言包，Setup 只提供允许注册的默认值。先核对核心设置定义和实际生效值，再决定能否移除两项被拒绝的覆盖。

**Tech Stack:** VS Code `vscode.l10n`、JSON 语言包、扩展清单、Node 测试与 Windows staged 应用。

**Spec:** [统一设计附带核查](../specs/2026-12-15-programming-workflow-reliability-design.md) · [执行约定](2026-12-15-programming-workflow-reliability.md)

## Global Constraints

- 保留原英文键 `Invalid problem URL.`（含句点），不改题目识别和网站操作流程。日志缺键次数不代表用户输入错误次数。
- `window.systemColorTheme` 与 `window.titleBarStyle` 是应用级设置。不得通过写用户配置、修改核心默认或更换设置作用域绕开限制。
- 保留 `files.autoSave: onFocusChange`、其他合法默认值及现有个人设置。实际外观改变时暂停相关项，交负责人判断。

## Review Focus

1. 无效链接直接提示与本地 guidance 路径都应显示同一简中译文（Task 1）。
2. 英文、未知语言、其他站点及取消消息不被误替换（Task 1）。
3. 干净配置下 schema 默认与主进程 fallback 不同，须验证运行值（Task 2）。
4. 已选窗口主题或标题栏的用户设置，不因清单变化被改写（Task 2）。
5. 仅去除两项被拒绝的注册，合法默认值与自动保存不变（Task 2）。

---

## 验证命令

A：`npm run compile-oi-extensions`（120 秒）；B：`npm --prefix extensions/becoder.oj-connect test`；C：`npm --prefix extensions/becoder.setup test`；D：`node --test build/lib/test/oiExtensionBoundary.test.ts build/lib/test/settingsLocalization.test.ts`。预检 Node 版本、测试引用的清单及语言包输入；实际窗口检查与源码测试分开。

### Task 1: 修复简中缺键

**Files:** `extensions/becoder.oj-connect/l10n/bundle.l10n.zh-cn.json`、`extensions/becoder.oj-connect/test/notifications.test.ts`；核对 `extensions/becoder.oj-connect/src/messages.ts` 和 `extensions/becoder.oj-connect/src/extension.ts` 两处既有调用。

**Interfaces:** 复用 `vscode.l10n.t('Invalid problem URL.')`，语言包建议值 `题目链接无效。`。继续使用本地 guidance 白名单，不把任意外部错误作为本地提示。

- [x] 写 `localizes invalid URLs at both entry points`，加载真实简中资源，断言 `assert.equal(bundle['Invalid problem URL.'], '题目链接无效。')`，直达入口和 guidance 均不落入网站兜底。写 `preserves fallback and cancellation`，断言 `assert.equal(english, 'Invalid problem URL.')`，无对应语言包时使用原文，其他站点和取消路径保持既有结果。
- [x] 跑 A、B、D，先确认缺键而非语言包路径错误。只在扩展简中包中补键，检查新增本地记录提示及同名键不重复，不批量改写无关翻译。
- [ ] 重跑 A、B、D，交负责人在简中与英文环境各触发一次无效输入，对照提示和本次新增的缺键警告。审查分界：`fix(oj): localize invalid problem URL guidance`。

### Task 2: 核对生效值后移除被拒绝的注册

**Files:** `extensions/becoder.setup/package.json`、`build/lib/test/oiExtensionBoundary.test.ts`；对照 `build/lib/test/settingsLocalization.test.ts`、`src/vs/workbench/electron-browser/desktop.contribution.ts`、`src/vs/workbench/services/themes/electron-browser/themes.contribution.ts` 和 `src/vs/platform/theme/electron-main/themeMainServiceImpl.ts`。

**Interfaces:** 读取 `contributes.configurationDefaults` 和运行时 `inspect` 的默认、个人及最终生效值。`window.titleBarStyle` 的核心默认是 `custom`；`window.systemColorTheme` 的 schema 默认是 `default`，主进程缺值回退是 `auto`，不得据此直接断言实际效果相同。

- [x] 写 `does not register application scoped window defaults`，对两键逐个断言 `assert.equal(Object.hasOwn(defaults, key), false)`；断言 `assert.equal(defaults['files.autoSave'], 'onFocusChange')`，比对清单中其他合法项。跑 A、C、D，期望现清单仍含两键而失败。
- [ ] 准备修改前后同一环境的隔离对照：干净用户数据、已有显式主题和标题栏选择的配置副本；记录设置来源、最终值、窗口外观、配置文件内容和本次注册警告。若尚无运行证据，保留待验收状态。
- [ ] 仅移除 `configurationDefaults` 中两项被拒绝的注册。复跑 A、C、D；用新 staged 对照两组环境，断言 `assert.deepStrictEqual(after.userSettings, before.userSettings)`、`assert.deepStrictEqual(after.effective, before.effective)`，核对两条警告不再产生，且无新增警告。
- [ ] 任一环境外观或有效值发生变化即暂停该项，不自行补核心默认。负责人核对后再标记验收。审查分界：`fix(setup): omit rejected window configuration defaults`。

## 本轮验证记录

缺键及无效默认值断言先失败，修正后真实语言包、英文回退、取消与设置边界回归通过。只删除清单中的两项应用级默认值，保留 `files.autoSave = onFocusChange`。清单测试不能证明窗口实效；简中和英文窗口、干净配置和显式配置的对照仍待验收。
