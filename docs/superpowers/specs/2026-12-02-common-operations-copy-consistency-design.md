# 专项 1＋3：常见操作文案与说明一致性设计

日期：2026-12-02。状态：负责人已审阅通过本设计及[实施计划](../plans/2026-12-02-common-operations-copy-consistency.md)，选择 Native；清单内修改、针对检查、独立审阅及 Windows stage 已完成，负责人验收通过，本组按批准范围结项。

设计快照：`BeCoder_Perf@98e97cf4d12c901fc08511591af3f8a3ebc0118d`，跟踪 `origin/BeCoder_Perf`。工作区包含已验收的 Notebook 生命周期修改、专项 2 结项及相关文档，尚未提交；本设计以该工作区为起点，不把 HEAD 单独视为全部已验收源码。

依据：[产品方向](../../../VISION.md)、[项目说明](../../../README.md)、[当前使用指南](../../getting-started.md)、[专项 5 结项记录](../../special-5-closeout-2026-12-02.md)、[专项 2 结项记录](../../special-2-closeout-2026-12-02.md)和当前源码。旧设计与旧验收记录保留各自时点的证据，不覆盖负责人最新决定。

## 1. 目的、范围与完成标准

BeCoder 为 OI／ICPC 用户连接看题、编写 C/C++、本地运行、主动提交与官网评测。本轮合并专项 1＋3，围绕有限的一组常见操作，修正文案、本地化和使用说明，让用户能够理解前提、识别失败原因并找到下一步。

本轮采用已确认的方案 A：在现有消息出口和当前说明中做文字修改。正常成功操作沿用现有反馈；不重构流程，也不借文案任务重开已验收能力。BC 面板的状态与流程标记固定英文，操作前提、失败通知和恢复引导跟随界面语言；编译器原始诊断和命令语法保持原样。

完成标准是本设计列出的差异得到修正，中英文语意一致，说明与现有实现吻合，既有基线保持，并由负责人使用本次构建验收常见操作中的文案。文档定稿、源码检查、构建成功和负责人运行验收是不同阶段，分别记录。

## 2. 已确认的现状与差异

| 常见操作 | 当前实现事实 | 本轮差异 |
| --- | --- | --- |
| 新建 Notebook | [扩展入口](../../../extensions/becoder.notebook/src/extension.ts)使用原生未保存 Notebook 创建路径；[扩展说明](../../../extensions/becoder.notebook/README.md)已反映无需先打开文件夹 | 使用指南仍描述为文件夹与 `.bcnb` 保存流程 |
| 获取／复用源码 | [导入控制器](../../../extensions/becoder.oj-connect/src/importController.ts)复用匹配文件，缺失时创建 `.cpp`；[当时的查找器](https://github.com/Bc408/BeCoder-IDE/blob/98e97cf4d12c901fc08511591af3f8a3ebc0118d/extensions/becoder.oj-connect/src/sourceLocator.ts)支持 `.c`、`.cpp`、`.cc`、`.cxx`，多个匹配即停止 | 使用指南将创建与复用都写成 `.cpp`；缺失通知仍错误引导导入 CPH 来创建源码 |
| 题面源码动作 | [OJ Connect 入口](../../../extensions/becoder.oj-connect/src/extension.ts)按当前题目目录重新查找；源码入口使用实际源码上下文 | 使用指南“已有题面绑定继续使用原关联”的笼统表述需要分清入口 |
| 运行准备 | [compiler.ts](../../../extensions/danielpinto8zz6.c-cpp-compile-run/src/compiler.ts)已有不支持文件、保存失败、源码和 `input` 检查，通知已通过 `l10n` | 相关英文键尚无简体中文词条 |
| BC 命令与占用 | [运行管理器](../../../extensions/danielpinto8zz6.c-cpp-compile-run/src/compile-run-manager.ts)已将固定英文面板消息和本地化通知分开 | 非支持命令、系统命令引导和忙碌通知缺少中文 |
| 命令名称与快捷键 | [命令注册](../../../extensions/danielpinto8zz6.c-cpp-compile-run/package.json)使用 F5／Shift+F5；[中文名称](../../../extensions/danielpinto8zz6.c-cpp-compile-run/package.nls.zh-cn.json)为“使用输入文件运行” | 使用指南仍写 F6／Shift+F6，部分说明使用旧的较短名称 |
| 提交与评测 | [OJ Connect 当前入口文档](../../oj-connect/README.md)及专项 5 结项记录已经确认最终体验基线 | 使用指南仍描述蓝桥准备时开页，未明确“继续查询”所在通知；扩展 README 仍有等待最终体验验收的旧状态 |

以上是文字与现有事实的差异，不构成对源码查找、运行生命周期或 OJ 协议的新缺陷认定。Runner 准备阶段的取消／保存疑点未复现，不纳入本轮缺陷或待办。

## 3. 文案规则与具体清单

### 3.1 共同规则

1. 准确描述已经发生的事实和当前操作的前提，区分本地运行与在线评测，不将本地通过写成官网通过。
2. 失败提示尽量采用简短原因与可执行的下一步；只依据现有错误分类，不增加状态推断、通知或交互。
3. 同一操作使用一致名称，中英文同步维护；保留路径占位符、文件扩展名、错误码与命令语法。

### 3.2 源码缺失与冲突

保留内部错误码 `oj-connect-source-missing` 和 `oj-connect-source-ambiguous`，仅修改 [messages.ts](../../../extensions/becoder.oj-connect/src/messages.ts) 及对应[中文词条](../../../extensions/becoder.oj-connect/l10n/bundle.l10n.zh-cn.json)。

| 情况 | 中文定稿 | 英文定稿 |
| --- | --- | --- |
| 无匹配源码 | 当前题目目录中未找到对应的 C/C++ 源码。请在官网题页点击“获取题目”，或检查题目目录与文件名。 | No matching C/C++ source was found in the current problem directory. Click "Get Problem" on the official problem page, or check the problem directory and filename. |
| 多个匹配源码 | 当前题目目录中存在多个匹配的 C/C++ 源码。请保留一个匹配文件后重试。 | Multiple C/C++ sources match this problem in its directory. Keep one matching source, then try again. |

冲突英文沿用现有键。缺失英文变化时同步替换中文资源键，不保留无消费者的旧键。不增加候选路径、目录详情、选择器或新按钮；不改变匹配目录、后缀、冲突阻断及文件读写行为。

### 3.3 Runner 和 BC 通知

在现有 [Runner 中文资源](../../../extensions/danielpinto8zz6.c-cpp-compile-run/l10n/bundle.l10n.zh-cn.json)补齐下表。英文源消息、触发条件、消息级别与时机保持。

| 现有英文键 | 中文定稿 |
| --- | --- |
| `BeCoder Runner supports only C and C++ source files.` | BeCoder Runner 仅支持 C 和 C++ 源文件。 |
| `Save the source file before using BeCoder Runner.` | 请先保存源文件，再使用 BeCoder Runner。 |
| `Unable to save {0} before running.` | 运行前无法保存 {0}，请保存后重试。 |
| `Run With Input requires an ordinary file named input beside {0}.` | 使用输入文件运行需要在 {0} 所在目录中提供名为 input 的普通文件。 |
| `Run With Input requires input to be an ordinary file beside {0}.` | 使用输入文件运行要求 {0} 所在目录中的 input 是普通文件。 |
| `BeCoder Runner supports .c, .cc, .cpp, and .cxx files.` | BeCoder Runner 支持 .c、.cc、.cpp 和 .cxx 文件。 |
| `Source file was not found: {0}` | 找不到源文件：{0} |
| `Source path is not an ordinary file: {0}` | 源码路径不是普通文件：{0} |
| `BC accepts only run <source>, run <source> -WithInput, clear, and help. Use native PowerShell for system commands.` | BC 面板仅支持 run &lt;source&gt;、run &lt;source&gt; -WithInput、clear 和 help。系统命令请使用原生 PowerShell。 |
| `BeCoder Runner is busy. Cancel the active request or wait for it to finish.` | BeCoder Runner 正忙，请取消当前请求或等待其完成。 |

表中的 `&lt;source&gt;` 在产品资源中写为字面量 `<source>`，不把 HTML 实体写入 JSON。所有 `{0}` 保持数量与含义；不翻译 `input`、`run`、`-WithInput`、`clear`、`help`。

`Compilation Successful, Running`、`Run Complete`、`Runtime Error (exit code …)`、`Executable Program Removed` 及 [runnerPresentation.ts](../../../extensions/danielpinto8zz6.c-cpp-compile-run/src/runnerPresentation.ts) 的固定英文流程消息保持。编译器原始输出也不经过本轮翻译。

### 3.4 当前使用说明

| 位置 | 修订要求 |
| --- | --- |
| 使用指南：获取题目 | 明确缺失时创建 `.cpp`，已有同目录匹配文件可复用受支持的 C/C++ 后缀；不承诺搜索其他目录 |
| 使用指南：目录规则 | 分清题面动作按当前设置重新定位源码、源码触发动作使用实际源码上下文；沿用当前匹配规则，不描述为绑定永久固定 |
| 使用指南：Notebook | 写明可以在未打开文件夹时新建未保存 Notebook，之后通过保存选择位置 |
| 使用指南：运行 | 更正为 F5／Shift+F5；中文统一使用“使用输入文件运行”，英文沿用 Run With Input |
| Runner README | 将旧称“使用输入运行”统一为“使用输入文件运行” |
| 使用指南：评测页时点 | 写明“OJ Connect 在准备与用户确认通过、进入发送时展示本次评测页，确认正式记录后在同页更新。” |
| 使用指南：恢复入口 | 写明“继续查询”仅在回执不明或查询失败的右下角通知中保留；不暗示评测页存在该按钮，也不暗示会重新提交 |
| OJ Connect 扩展 README | 依据专项 5 结项记录修正等待最终体验验收的旧状态；保留官网协议和支持范围的现有限制 |

修改限于上述当前说明及其紧邻的必要术语一致性，不重写整套文档，不补建英文使用指南。历史设计、实施与采证中的原时点状态不改写。

## 4. 所有权与基线保护

| 所有者 | 允许修改 | 必须保持 |
| --- | --- | --- |
| OJ Connect 消息映射与中文资源 | 两类源码提示的显示文本 | 错误码、分类、通知动作／时机、源码定位、只创建不覆盖、草稿与提交快照 |
| Runner 中文资源 | 上表已有英文键的中文值 | 保存、input 快照、运行占用、取消、输出与 finally 清理路径；BC 固定英文 |
| 当前使用说明 | 已确认差异及术语 | 操作入口、快捷键注册、默认值、功能／站点支持范围与已验收流程 |

专项 5 和 2 已结项。OJ Connect 登录状态、通知、开页／焦点、一次发送、只读恢复和异步收尾，以及 Notebook Stop、输出收尾和再次运行能力，均作为保护基线，不在本轮调整。正常成功操作不增加提示，不改变页面与焦点。

CPH 已由负责人确认稳定，不追加检查、测试或收敛；使用指南中的既有 CPH 说明仅在统一相邻 Runner 名称时保持语意。Beacon 的权限、采集、存储与运行互斥边界不变。

不新增状态机、任务框架、等待队列、自动重放、兜底超时或生产依赖。不扩展为异常穷举或低概率边界治理；若实施发现需要修改分支条件、接口、时序、文件写入或生命周期，先报告具体证据与影响，再由负责人决定后续范围。

## 5. 验证与负责人验收

下表是实施的验证要求；实际执行结果按实施计划和验证台账分别记录，不能从本表推定已通过。

| 层次 | 验证内容与边界 |
| --- | --- |
| 翻译与文档核对 | JSON 可解析、英文键匹配、占位符一致；逐项比对本设计、命令注册、当前模块说明；相对链接、空白及冲突标记检查 |
| 现有相关回归 | 复用源码缺失／冲突、草稿快照及 Runner 英文协议的现有回归守卫；若有消息断言，仅按新文案调整。不为每条中文增设镜像测试，不运行 CPH 测试 |
| 必需源码检查 | 依据实际改动和仓库真实入口，在实施计划中预检并冻结本地化、相关 lint／边界及拥有者检查；失败按正确层级记录并修复 |
| 最终构建 | 必需检查通过后依次执行 `npm run typecheck-client`、`npm run compile-oi-extensions`、`npm run gulp vscode-win32-x64-min`；外部上限为 120／120／300 秒。最终源码只构建一次，失败修复后的必要重跑单独记录 |
| 负责人验收 | 使用同一候选构建查看中文与英文通知、源码缺失／冲突引导、Notebook 新建与保存说明、运行名称／快捷键、BC 英文状态及评测恢复入口；确认普通操作保持原有体验 |

文案或必要资源存在错误时修正受影响项并重跑对应检查；不通过放宽流程断言消除失败。测试和构建不能替代负责人对文字与实际常见操作的验收，也不能重新宣称五站协议或生命周期获得了本轮全量实测。

包体、许可和安装协议没有本轮改动；不因此追加 package verifier、Setup、安装或自动 GUI 验证。后续专项按 **（1＋3）→（7＋6）** 推进，专项 4 的启动／运行性能优化不处理。

## 6. 当前实施状态与下一步

本设计与实施计划均已获负责人书面审阅通过，按 Native 连续实施。两类 OJ 源码提示、十条 Runner 中文资源及三份当前说明已按清单修改；OJ 拥有者类型／测试编译与 13 项现有回归、Runner 拥有者类型／测试编译与 24 项现有回归均已通过，资源键／占位符及原提示保护核对通过。这些检查不代表真实界面或五站协议重新验收。

[实施计划](../plans/2026-12-02-common-operations-copy-consistency.md)分列源码检查、独立审阅、Windows stage 与负责人验收。最终自审和独立只读审阅无产品修改阻塞项，B1／B2／B3 均退出 0；负责人已确认本次候选验收通过，未补填逐条手工结果。原有 Notebook 与专项 2 已验收成果保留，并按负责人最新明确授权一并正式提交到本地及对应的 `origin/BeCoder_Perf` 分支；不包含 `main` 或 Release 发布。后续准备专项 7＋6 的 brainstorm，不从本设计推导安装或包体改动授权。
