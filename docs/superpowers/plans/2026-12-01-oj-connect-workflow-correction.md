# OJ Connect 使用规则修正实施计划

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans for integration and verification; independent ownership slices may use parallel agents. Steps use checkbox syntax for tracking.

**Goal:** 修复 2.2.1 的 Get 会话错误并落实已确认的朴素源码匹配，交付新的 Windows stage。

**Architecture:** 复用现有站点命名与目录记录，增加只读源码查找；浏览器读题保持原网页会话，题面操作按当前文件夹现查源码。Get 的前置和源码展示与 CPH 的样例导入状态分开，磁盘发布仍复用原存储保护。

**Tech Stack:** TypeScript、VS Code 内部服务、Electron、内置 OJ Connect／CPH、Node test、现有 Gulp Windows 构建。

**Spec:** [已确认方案](../specs/2026-12-01-oj-connect-workflow-correction-design.md)。负责人随后明确授权“可以进入本次修正，交付新的 stage 构建产物”；按该授权直接实施，不再次请求执行许可。

## Global Constraints

- 在当前 `Beacon_Persona@4ab1a675` 工作树继续；保留方案文件，不做 Git 提交、推送或 Release 操作。
- 应用版本保持 `2.2.1`；只交付 stage，不构建 Setup 或代理启动产品 GUI。
- 读题协议、蓝桥登录条件、提交固定稿／一次发送／受理不明只查询保持。
- 查找只读，支持 `.c/.cpp/.cc/.cxx`；多候选冲突结束；写入不覆盖既有源码。
- Get 不受 CPH 测试或未保存样例阻挡，也不触发 CPH 跟随、保存或延迟切题。
- 测试先复现再修复；正式命令预检、精确台账、失败分类及必要重跑遵循 AGENTS.md。
- 必需最终构建顺序：客户端类型检查 120 秒、OI 扩展编译 120 秒、Windows stage 300 秒。

## Review Focus

- Windows 大小写、URI 和短路径别名应保持同一普通文件；不能恢复旧 P1 误拒。
- 没有比赛记录时的源码提交只查找，不创建目录或写入登记。
- Get 的源码聚焦事件可能晚到；CPH 测试结束后也不能跳到 Get 的题。
- 旧题面、关闭的源码标签和更换的文件夹应消费本次实际查找结果，不使用原文档对象。
- 主动 CPH 导入必须先检查繁忙／未保存状态，再创建缺失源码，不能先写后拒绝。

## Task 1: 只读路径和源码候选

**Files:** `src/sourceLocator.ts`（新）、`src/importTarget.ts`、`src/contestDirectoryStore.ts`，对应 OJ Connect tests，均位于 `extensions/becoder.oj-connect/`。

**Interfaces:**
- Produces: `locateProblemSource(root: string, problem: ProblemRef, settings: ProblemImportSettings, fileName: string, contestTitle?: string): { target: ImportTarget; sourcePath?: string }`。
- `sourcePath` 只在唯一合法匹配时出现；不存在返回缺失；歧义、路径和记录错误抛出不同明确错误。
- `problemImportTarget` 支持显式只读选址，不改变原写入入口；复用原比赛记录格式。

- [ ] 写候选扩展名、零／多候选、现有比赛记录、无写入、错误记录与 Windows 别名测试并观察 RED。
- [ ] 实现只读目录查询与候选解析，保留普通路径及根归属检查。
- [ ] 定向回归 GREEN；输出接口与命令、RED／GREEN 证据，供 Task 3 消费。

## Task 2: 浏览器 Get 会话及生命周期

**Files:** 原生 `browserProblemFeature.ts`、`browserViewMainService.ts`、`browserOjConnectFeature.ts`、必要内部契约及所属浏览器 tests。

**Interfaces:**
- Get 前置调用 `_becoder.ojConnect.beginBrowserGet(requestId): Promise<boolean>`；结束调用 `_becoder.ojConnect.endBrowserGet(requestId)`，由 Task 3 提供。
- Get 不调用 CPH begin/end；导入 CPH 继续其原门禁。
- 浏览器 Get 对五站使用原 view Session；快捷键读题保留当前 OJ 会话。不能把两种 ID 语义混用。

- [ ] 先补原临时会话洛谷／牛客失败、原窗口／题目校验、标签切换不取消、真实导航取消的测试，记录 RED。
- [ ] 修正 Get 路由与取消，复用现有站点只读能力和有界生命周期。
- [ ] 运行所属原生／workbench 回归并记录 GREEN；不改变账号或提交协议。

## Task 3: 扩展入口、题面操作及 CPH 独立

**Files:** OJ `extension.ts`、`importController.ts`、`sourceStore.ts`、`views/problemPanel.ts`、`problemResolver.ts`、`sourceBinding.ts` 及 tests；CPH `extension.ts`、必要展示接口与 tests。

**Interfaces:**
- 消费 Task 1 查找结果和 Task 2 的 Get 前置／结束命令。
- Get 前置固定单文件夹和信任条件，根或信任失效则取消／拒绝晚到发布；不使用 CPH 测试状态。
- 题面 `submit` 和 `importCph` 消费题目并现查源码；移除 `SourceBinding` 的长期对象身份。
- CPH 暴露仅用于 Get 展示期间抑制自动源码跟随的窄接口，结束后不补跟随；测试不被停止。

- [ ] 补无根／多根／未信任、Get 不受 CPH 状态影响、候选复用与缺失、关闭标签恢复、题目冲突和 CPH 拒绝先于写入的 RED 回归。
- [ ] 导入控制器复用只读查找，实际创建时取得短期存储互斥，写完后释放；源码存在则保留其内容与 dirty 稿。
- [ ] 题面按题目现查；CPH 缺失源码走原正常创建流程，保留样例替换确认；提交缺失提示。
- [ ] 快捷键同时核对目录／文件名与 CPH 官网关联，明确冲突时结束；保留额外 CPH 题源浏览器兜底。
- [ ] Get 展示不会改变 CPH 当前题、草稿或完成后的目标；不泛化改动普通人工切换行为。
- [ ] 更新双语文案和当前操作文档；删除确认无消费者的旧绑定路径与旧契约测试。
- [ ] 定向与拥有者回归 GREEN，记录失败、修复和重跑。

## Task 4: 集成检查与只读复核

- [ ] 预检并冻结命令：OJ `typecheck`／`test`，CPH 真实测试编译入口和相关 Node tests，原生浏览器回归、变更文件 lint、分层检查、diff／文档输入检查。
- [ ] 完成最终源码回归；命令写入本轮 ledger，输出保存在本轮忽略目录。
- [ ] 独立只读代理复核需求、源码查找、会话／取消、CPH 联动、文件保护及测试真实性；主代理另作只读复核。
- [ ] 修复具体阻断项并重跑受影响检查，不能用早期证据替代最终源码。

## Task 5: Windows stage 与交付

- [ ] 只读预检构建入口、目标路径、stage 运行状态和需保全的数据；构建覆盖前保全已有数据。
- [ ] 按顺序运行 `npm run typecheck-client`、`npm run compile-oi-extensions`、`npm run gulp vscode-win32-x64-min`，外部上限分别 120／120／300 秒。
- [ ] 构建包装器记录退出状态并在 finally 恢复保全数据；不得删除用户文件。
- [ ] stage 成功后停止，交付 `C:/Users/Bc/Desktop/BeCoder/VSCode-win32-x64/BeCoder.exe` 和本轮真实检查结果，等待负责人实际验收。

## 执行记录

本轮台账目录：`tmp/oj-workflow-correction-20261201/`。各独立实现与审查只写自己分配的源码区域及子目录；不同时修改同一源文件，也不并发运行会写同一 out-test 目录的测试编译。

单独保存 Get／Session 与只读查找的 RED／GREEN 证据，主代理负责跨模块接口集成、最终检查和 stage。执行授权不包含自动提交、清理或额外打包。
