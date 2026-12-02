# 专项 1＋3：常见操作文案与说明一致性 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking. 负责人已选择 Native，由主代理连续实施，最后安排一次独立只读审阅。

**Goal:** 修正已批准清单中的通知、本地化和当前使用说明，使常见操作的文字准确、一致，保留全部已验收行为。

**Architecture:** OJ Connect 仅更改 `userError(error: unknown): string` 中的显示字符串及对应中文资源，Runner 仅补现有消息键的中文值。当前说明依据实际命令注册与模块实现修订；不改变条件分支、接口、状态或操作时序。

**Tech Stack:** TypeScript、现有 `vscode.l10n` JSON、Markdown、TS6、node:test、ESLint、仓库 npm／Gulp 与 Windows staged build。

**Spec:** [已批准设计](../specs/2026-12-02-common-operations-copy-consistency-design.md)。2026-12-02 负责人已审阅通过本计划，选择 Native；实施、计划内检查、独立审阅及 Windows stage 已完成，负责人验收通过，并明确授权正式本地提交及对应云端分支发布。

## Global Constraints

- 继续当前 `BeCoder_Perf@98e97cf4d12c901fc08511591af3f8a3ebc0118d` 工作树，跟踪 `origin/BeCoder_Perf`。保留未提交的已验收 Notebook 修改、专项 2 结项与本轮文档，不新建遗漏这些修改的 worktree。
- 本轮采用已确认的方案 A：在现有消息出口和当前说明中做文字修改。正常成功操作沿用现有反馈。
- BC 面板的状态与流程标记固定英文，操作前提、失败通知和恢复引导跟随界面语言；编译器原始诊断和命令语法保持原样。
- 保留内部错误码 `oj-connect-source-missing` 和 `oj-connect-source-ambiguous`；不增加候选路径、目录详情、选择器或新按钮。
- OJ 登录／通知／焦点／一次发送／只读恢复与 Notebook 生命周期都是保护基线。CPH 不追加检查、测试或收敛；Runner 未复现的准备取消／保存疑点不纳入。
- 不新增状态机、任务框架、等待队列、自动重放、兜底超时或生产依赖；专项 4 不处理。后续按 **（1＋3）→（7＋6）** 推进。
- 不改历史证据，不扩大站点支持或文档体系，不调整包体、许可、安装协议或版本。实施阶段不含 Git、PR、Release、Setup 或代理 GUI 验收；验收后的本地提交与对应分支推送按文末新增的负责人授权执行。
- 必需检查通过后依次执行 client／OI／stage，外部上限为 120／120／300 秒；成功后交负责人验收并停止，失败修正和必要重跑单独记账。

## Review Focus

- 英文源消息换键后中文仍引用旧键：Task 1 的 C1 精确核对新键、值与旧键移除。
- 路径占位符或 BC 命令被翻译／转义：Task 2 的 C1 核对 `{0}` 与字面量 `<source>`、`input`、`-WithInput`。
- 中文通知污染 BC 固定英文或运行占用：Task 2 的 R3 复用现有跨语言呈现和管理器测试。
- 使用指南误导用户另建源码、依赖 CPH 或先开文件夹：Task 1 的 O3／O4 保护源码与草稿，Task 3 逐项核对当前说明。
- 当前验收状态与历史采证混淆，或暗示评测页有恢复按钮：Task 3 核对结项依据和通知位置，Task 4 的 D2／D3 检查文档链接与结构。

---

## 文件责任

| 文件 | 唯一修改责任 |
| --- | --- |
| `extensions/becoder.oj-connect/src/messages.ts` | 将缺失英文消息改为设计 §3.2 定稿；保留冲突英文键、错误码与所有分支 |
| `extensions/becoder.oj-connect/l10n/bundle.l10n.zh-cn.json` | 同步两条中文定稿，替换缺失提示的英文键 |
| `extensions/danielpinto8zz6.c-cpp-compile-run/l10n/bundle.l10n.zh-cn.json` | 补齐设计 §3.3 的十条中文，保留已有三条 Beacon 提示 |
| `docs/getting-started.md` | 设计 §3.4 中的创建／复用、目录语意、Notebook、运行名称／快捷键、评测页时点及恢复位置 |
| `extensions/danielpinto8zz6.c-cpp-compile-run/README.md` | 统一“使用输入文件运行” |
| `extensions/becoder.oj-connect/README.md` | 只修中英文的过时最终验收状态，并关联专项 5 结项依据 |
| 本计划、对应设计、`docs/README.md` | 只在阶段推进时同步真实状态；不提前填写已实现或已验收 |

现有测试只运行，不预设修改。核对工具和台账放 Git 忽略的 `tmp/special13-copy-consistency-20261202/`，不新增永久镜像测试或生产检查框架。

## Task 1: OJ Connect 源码提示

**Files:** 修改上表 OJ 消息与中文资源两文件。只读 `sourceLocator.ts`、`importController.ts`、`workflowController.ts` 与对应现有测试。

**Interfaces:** 保持 `userError(error: unknown): string`、两个错误码和既有通知消费者；输出采用设计 §3.2 中英文原文，不增加 API。

- [x] **Step 1: 固定输入与预检。** 保存当前差异快照，确认本轮两个产品文件尚无其他未提交修改；读取附近消息及中文资源惯例。创建下方 C1 临时核对工具和验证台账，解析脚本、确认普通输入及命令入口后冻结命令；不修改已有 Notebook 工作。
- [x] **Step 2: 修改定稿文字。** 缺失提示改为官网题页“获取题目”或检查目录／文件名，冲突中文改为只保留一个匹配文件；逐字使用设计 §3.2。缺失旧英文键从中文 JSON 移除，冲突英文键保持。只改字符串，不改查询、文件写入或条件。
- [x] **Step 3: 核对与回归。** 先逐条核对 OJ 新键、中文值和旧键移除，再依次 O1 → O2 → O3 → O4；确认缺失不创建、唯一复用、冲突阻断、当前目录查找、题面重查和固定草稿的现有断言通过。完整 C1 等 Task 2 资源补齐后运行；上述测试不逐字验证新提示，文案由 C1 与负责人验收确认，不补镜像测试或制造行为 RED。

## Task 2: Runner 通知中文补齐

**Files:** 只修改上表 Runner 中文资源。只读 `compiler.ts`、`compile-run-manager.ts`、`runnerPresentation.ts` 和两个现有测试文件。

**Interfaces:** 消费既有英文 `l10n.t` 消息键，新增设计 §3.3 的十个中文值；保留消息、参数、通知等级和触发时机，不修改 TypeScript。

- [x] **Step 1: 添加中文资源。** 按设计 §3.3 原文新增十条，保持已有三条；JSON 中使用字面量 `<source>`，不写 `&lt;source&gt;`，所有 `{0}`、后缀和命令保持原义。
- [x] **Step 2: 验证翻译边界。** 运行完整 C1，确认十个英文键与当前源码一致、中文与设计一致、占位符对应。通过差异复核确认 Runner 产品 TypeScript 零修改，BC 英文、编译诊断与原命令不变。
- [x] **Step 3: 运行已有守卫。** R1 → R2 → R3，保留 `maps process outcomes and fixed English flow failures`、`does not vary Runner flow protocol with the workbench locale` 和 Run／Run With Input 管理器占用及最后输出断言；不扩展生命周期测试。

## Task 3: 当前说明一致性

**Files:** 修改上表三个当前说明；对应设计和文档入口只同步真实阶段状态。

**Interfaces:** 使用现有命令名称“使用输入文件运行”、F5／Shift+F5；本任务没有代码接口或注册变化。

- [x] **Step 1: 修正创建与源码说明。** Get 缺失时创建 `.cpp`、复用支持的 C/C++ 文件；题面动作按当前设置定位，源码入口按实际源码上下文。Notebook 可在未开文件夹时新建未保存文档，再保存选址。逐项对照当前拥有者源码，不改变说明中 CPH 的既有行为。
- [x] **Step 2: 修正运行名称和快捷键。** 使用指南 F6／Shift+F6 改为 F5／Shift+F5；指南和 Runner README 的操作名称统一为“使用输入文件运行”。只修当前说明，不改命令注册，也不改使用假快捷键标签的其他测试。
- [x] **Step 3: 修正提交与验收说明。** 按设计 §3.4 原文说明准备和用户确认通过后进入发送时开评测页；恢复只在回执不明／查询失败的右下角通知，不重交。OJ README 中英文只将“待验收”改为 2026-12-02 负责人已接受最终体验，并链接专项 5 结项；不把历史协议缺口改成已逐项验证。
- [x] **Step 4: 完成逐项文档审读。** 依据设计 §3.4 的八行清单逐项勾核，确认新建与复用、文件夹前提、快捷键、恢复位置和验收状态无矛盾；执行 D2／D3。纯文字不增加自动化逐句断言。

## Task 4: 最终验证、审阅与候选交付

- [x] **Step 1: 核对最终修改范围。** 六个产品／使用说明文件和本轮状态文档之外无新增改动；原有 Notebook 与结项改动保持。预检当前工具、输入和生成路径，冻结台账的最终命令；未改 imports／CSS／manifest，不加入无关分层、stylelint 或全站协议测试。
- [x] **Step 2: 完成最后所需检查。** 若 Task 1／2 的通过结果对应最终文件，直接沿用本轮记录；否则重跑受影响项。完成 C1、L1、D1／D2／D3，不为未变文件反复运行。任一正式非零／超时均记录输出和正确失败层级，修正后重跑必要项。
- [x] **Step 3: 审阅最终差异。** 主代理自行核对设计覆盖、字符串之外零逻辑变化、既有差异保护和证据真实性；独立只读审阅者审查本轮改动。修具体发现并重验受影响项，不借审阅扩大专项。
- [x] **Step 4: 构建候选。** 只读确认当前 stage 未被占用，保留既有产物与用户数据；依次 B1 → B2 → B3。最终源码构建一次候选，失败后的必要重跑保留原记录；不清缓存、依赖或工具链归档。
- [x] **Step 5: 交付并停止。** 成功后交付 `C:/Users/Bc/Desktop/BeCoder/VSCode-win32-x64/BeCoder.exe`、实际验证结果及下列验收清单；不启动产品、不追加包／Setup 操作。负责人验收前不写已验收，不自动 commit／push。

## 验证命令与预检

均在仓库根执行。编写时已只读核实 Node／npm／Git／Python／pwsh、TS6 与 ESLint shim、拥有者 scripts／tsconfig、现有测试和 Gulp 入口。Runner 没有 `typecheck` script；使用其 `test` 脚本采用的 TS6。根 `npm run eslint` 不消费传入文件列表，因此 L1 使用实际 ESLint shim。实施时已重新预检依赖、输入、helper 和生成产物，并冻结下表 argv；实际结果见本轮验证台账。

| ID | 精确命令 | 作用 | 外部上限 |
| --- | --- | --- | --- |
| O1 | `.\node_modules\.bin\tsc6.cmd -p extensions/becoder.oj-connect/tsconfig.json --noEmit` | OJ 所属生产类型 | 120 秒 |
| O2 | `.\node_modules\.bin\tsc6.cmd -p extensions/becoder.oj-connect/tsconfig.test.json` | 用当前源码生成 OJ 测试 | 120 秒 |
| O3 | `node --test extensions/becoder.oj-connect/out-test/test/notifications.test.js` | 现有消息出口及未发送／受理不明反馈 | 60 秒 |
| O4 | 见下方独立命令块 | 仅选已有源码定位、复用、固定稿与题面动作断言 | 60 秒 |
| R1 | `.\node_modules\.bin\tsc6.cmd -p extensions/danielpinto8zz6.c-cpp-compile-run/tsconfig.json --noEmit` | Runner 所属生产类型 | 120 秒 |
| R2 | `.\node_modules\.bin\tsc6.cmd -p extensions/danielpinto8zz6.c-cpp-compile-run/tsconfig.test.json` | 用当前源码生成 Runner 测试 | 120 秒 |
| R3 | `node --test extensions/danielpinto8zz6.c-cpp-compile-run/out-test/extensions/danielpinto8zz6.c-cpp-compile-run/test/runnerPresentation.test.js extensions/danielpinto8zz6.c-cpp-compile-run/out-test/extensions/danielpinto8zz6.c-cpp-compile-run/test/compileRunManager.test.js` | 固定英文与现有通知／占用回归 | 60 秒 |
| C1 | `python tmp/special13-copy-consistency-20261202/check_copy.py` | 两份 JSON、源键、定稿、占位符与原提示保护 | 10 秒 |
| L1 | `.\node_modules\.bin\eslint.cmd --max-warnings 0 extensions/becoder.oj-connect/src/messages.ts` | 唯一修改的 TypeScript 文件 | 120 秒 |
| D1 | `git diff --check` | 已跟踪差异空白；新增文档另由 D2 覆盖 | 10 秒 |
| D2 | `python tmp/special13-copy-consistency-20261202/check_docs.py` | 明确列举本轮五份 Markdown 的格式和相对链接 | 10 秒 |
| D3 | `pwsh -NoLogo -NoProfile -File .agents/skills/develop-becoder/scripts/validate-project-docs.ps1 -RepositoryRoot C:/Users/Bc/Desktop/BeCoder/BeCoder_maintenance` | 仓库文档结构 | 30 秒 |
| B1 | `npm run typecheck-client` | 最终客户端类型 | 120 秒 |
| B2 | `npm run compile-oi-extensions` | 最终随包 OI 扩展生产编译，含资源；不运行 CPH 测试 | 120 秒 |
| B3 | `npm run gulp vscode-win32-x64-min` | 最终 Windows stage | 300 秒 |

O4 精确命令：

```powershell
node --test --test-name-pattern="a missing source|a unique|several supported extensions|the exact current site|Get reuses the unique|Get rejects multiple matching sources|both adapters share fixed source snapshot|statement actions resolve the current" extensions/becoder.oj-connect/out-test/test/sourceLocator.test.js extensions/becoder.oj-connect/out-test/test/importController.test.js extensions/becoder.oj-connect/out-test/test/workflowController.test.js extensions/becoder.oj-connect/out-test/test/views.test.js
```

实施时将精确 argv 数组写入台账执行器，预检 PowerShell 参数解析并核对每条所选测试实际执行，全部 skipped 不能算通过。O2／R2 后确认目标 JS 本轮生成，不运行旧测试产物；不使用会主动删除 `out-test` 的 Runner 全量 `npm test`。

C1 在实施时用 Python 标准库编写一次性资源核对，不入库：解析两份中文 JSON；从已批准设计 §3.2／§3.3 取得两条 OJ 与十条 Runner 中英文定稿（先将设计展示用的 HTML 实体还原）；核对资源及源消息完全一致、旧缺失键移除、两个错误码仍在、数字占位符列表相同，并确认 Runner 原有三条值不变。源消息只读 `messages.ts`、`compiler.ts`、`compile-run-manager.ts`，已有三条值以实施前快照为准。退出 0 表示这些静态事实通过，不代表触发过全部 UI 通知。

D2 复用本轮设计阶段的临时文档检查模式：明确输入为使用指南、两个扩展 README、本设计和本计划；若同步 `docs/README.md`，加入为第六个普通输入。检查尾随空白、冲突标记及 Markdown 相对文件链接；不把目录或删除路径交给解析器。

正式运行前，将完整 argv、cwd、输入、超时、预期写入与失败停止规则写入 `tmp/special13-copy-consistency-20261202/validation-plan.md`。逐次结果保存 `validation.jsonl` 与原输出，区分 orchestration／source／external；外部超时记录期限，工具返回 session 不是进程完成。源码检查通过、stage 成功与负责人验收分别成立。

## 负责人验收清单

- 简体中文下核对源码缺失／冲突引导，不要求新增目录提示；正常 Get／源码复用和提交仍保留原体验。
- 常见运行准备失败与 BC 误输系统命令时提示清晰；英文界面继续英文通知，BC 状态两种界面语言都保持英文，命令语法不变。
- 未开文件夹可以新建未保存 Notebook，保存位置稍后选择；指南与实际 Run／使用输入文件运行的 F5／Shift+F5 一致。
- OJ 正常看题、登录、主动提交与评测的时序和焦点保持；评测页无“继续查询”，异常通知恢复只读原尝试。已有基线作普通使用确认，不要求为本轮故意制造网站故障或逐站重复实交。
- 负责人确认文字与常见操作达标后再记录本轮验收、讨论专项 7＋6；Git 操作等待届时明确授权。

## 实施验证记录（构建前快照）

2026-12-02，Native 已完成 Task 1–3 和 Task 4 的范围核对、源码检查及最终审阅：OJ 拥有者类型／测试编译、13 项现有回归，Runner 拥有者类型／测试编译、24 项现有回归，以及资源定稿／源键／占位符、ESLint、六份 Markdown 的 76 个相对链接、文档结构及差异空白检查均通过。既有 11 个保护输入逐字节未变，OJ TypeScript 仅替换一条显示字符串，Runner TypeScript 未修改。首次临时资源检查因拒绝旧重复词条而失败，已对照原快照定位为检查器规则过严；修正为保留原重复项并要求本轮键唯一后通过，原失败输出保留。

独立只读审阅确认产品修改无阻塞项；构建收尾采纳审阅意见，先将完整旧 stage 保留在本轮忽略目录的 `stage-before`，成功后交付原样新 stage，不回填旧 `data` 覆盖新工具链；失败则保留失败候选并恢复原 stage。原有数据及产物均保留，不清理缓存。

以上为最终构建前留下的快照，当时未预填构建／交付成功。后续 B1／B2／B3 的实际结果与负责人验收分列如下，不用源码回归或构建替代运行验收。

## 最终构建、负责人验收与归档

| 层次 | 实际结果 |
| --- | --- |
| B1 客户端类型 | `npm run typecheck-client` 退出 0，6.18 秒，外部时限 120 秒 |
| B2 随包 OI 扩展 | `npm run compile-oi-extensions` 退出 0，29.38 秒，外部时限 120 秒；未运行 CPH 测试 |
| B3 Windows stage | `npm run gulp vscode-win32-x64-min` 退出 0，89.11 秒，外部时限 300 秒；北京时间 2026-12-02 20:18:02 完成 |
| 负责人验收 | 负责人确认“验收通过。作正式本地commit并发布云端，然后准备进入76专项” |

精确命令与完整输出保存在 `tmp/special13-copy-consistency-20261202/validation.jsonl` 和逐次日志。新候选原样交付，完整旧 stage 及其用户数据保存在该目录下的 `stage-before`；未用旧 `data` 覆盖新工具链，未执行包验证、Setup 或代理 GUI 验收。

专项 1＋3 按已批准清单结项，不补填负责人未提供的逐条手工记录，也不宣称本轮重新穷举五站协议或生命周期。验收后只同步结项状态并作提交前复核，结果另存 `tmp/special13-closeout-20261202/validation.jsonl`；产品源码与资源保持已验收候选的内容。

本次正式提交包含此前已验收但未提交的 Notebook／专项 2 成果，以及专项 1＋3 实现和相关记录，沿用项目负责人的 Git 作者身份，发布到 `origin/BeCoder_Perf`。当前授权不包含更新 `main`、标签或 Release；实际提交与远端核对结果以 Git 为准。随后只准备专项 7“安装协议与安装体验”＋专项 6“发行体积与打包效率”的 brainstorm，具体产品改动另行讨论；专项 4 继续排除。
