# 维护与历史记录

[文档目录](README.md) · [当前发行与安装规则](distribution.md)

本文只索引专项、版本和采证记录。历史文档中的“当前”“待验收”和授权仅对应各自时点，不覆盖当前使用说明，也不授权新一轮构建、提交或发行。

## 2.5.4 开发记录

- [Beacon](beacon/implementation-status.md) 支持从引用追问中选取片段带回主对话，在辅助窗口重新回答并查看回答开始时间。UApiPro 测试改用设置页气泡，主对话调整代码块间距。详见 [2.5.4 更新说明](../.github/releases/2.5.4.md)。
- 负责人已验收调整代码块间距后的本地 Stage。随后审查修复了重答尚未输出正文就停止时丢失原对话、短回答增长到多屏时未跟随的问题。本地 Beacon 离线测试 915 项、工作台辅助窗口测试 34 项、Beacon 相关边界测试 5 项及主聊天和辅助窗口的生产 Webview 渲染回归通过。新增修复未单独进行人工验收。
- 2026-12-31，负责人[单独批准](distribution.md) D9.2-r3 随 BeCoder 2.5.4 安装包分发。内容及许可摘要与 `v2.5.3` 一致，不单独发布词库。

## 2.5.3 开发记录

- [Beacon](beacon/implementation-status.md) 改进长对话的滚动、流式跟随和返回底部，处理退出时命令通道关闭引起的视图记录取消。扩展管理保留最近有效的禁用记录，并在清单获取失败时延长后台重试间隔。详见 [2.5.3 更新说明](../.github/releases/2.5.3.md)。
- 2026-12-31，负责人[单独批准](distribution.md) D9.2-r3 随 BeCoder 2.5.3 安装包分发。内容及许可摘要与 `v2.5.2` 一致，不单独发布词库。

## 2.5.2 开发记录

- [OJ Connect](oj-connect/architecture.md) 改进五站在代理和网络波动下的交题与评测跟踪。AtCoder 支持主动显示原任务页完成验证，洛谷核对真实记录，蓝桥和牛客改进只读恢复与官网核对提示。详见 [2.5.2 更新说明](../.github/releases/2.5.2.md)。
- 负责人反馈本地 Stage 基本验收通过，Codeforces 偶发访问异常，稍后可恢复。随后补充了自适应轮询、访问限制分类和官网入口。此轮自动化测试不代表实际代理环境下的人工验收。
- 2026-12-29，负责人[单独批准](distribution.md) D9.2-r3 随 BeCoder 2.5.2 安装包分发。内容及许可摘要与 `v2.5.1` 一致，不单独发布词库。

## 2.5.1 开发记录

- [Beacon 辅助窗口](beacon/implementation-status.md)改进网页引用追问的标题、段落、代码块和公式排版，修复最小化后再次引用时面板偶尔未恢复的问题。鼠标移到面板外的网页区域时可滚动原网页。
- 负责人已验收上述改动的本地 Windows Stage，随后将开发版本更新为 `2.5.1`。详见 [2.5.1 更新说明](../.github/releases/2.5.1.md)。
- 发布前审查补充了表格相邻数值、分行代码和网页滚动时更新锚点的回归用例。复杂选区保留原文，地址变化后重新获取网页画面。
- 2026-12-28，负责人[单独批准](distribution.md) D9.2-r3 随 BeCoder 2.5.1 安装包分发。内容及许可摘要与 `v2.5.0` 一致，不单独发布词库。

## 2.5.0 开发记录

以下记录 `v2.4.1` 之后的源码变化。面向用户的变更见 [2.5.0 更新说明](../.github/releases/2.5.0.md)，实际发布状态以 [GitHub Releases](https://github.com/Bc408/BeCoder-IDE/releases) 为准。

- [Beacon 辅助窗口](../extensions/becoder.beacon/README.md)自 `7fd59b60` 引入划词翻译、引用追问与 GCC 报错分析。后续调整默认尺寸为 600 × 500 工作台逻辑像素，保留小窗口边界限制，并改进标签焦点、草稿恢复和数字表达式处理。
- [离线词典](beacon/offline-dictionary.md)批次 `D9.2-r3` 收录 521 个词头，其中 518 个含竞赛释义。负责人于 2026-12-27 确认可随 `BeCoder_Perf` 公开本批次源码和署名、许可材料。随后[单独批准](distribution.md)同一快照同步至 main 并随 BeCoder 2.5.0 发行，不单独发布词库。
- 本地 2.5.0 开发安装包已获负责人验收。单词通用释义由 UApiPro 在线查询，竞赛释义来自本地，短语与句段仍使用所选翻译服务。在线内容只供阅读，不进入安装包、模型上下文或翻译请求。
- 主对话回答选区和编辑选区通过“询问 Beacon”加入主草稿；阅读选区通过“引用追问”新开临时标签。两类选区均可直接翻译。内置浏览器的工作台菜单和原生网页菜单均不再提供“检查”。

## 2.4.1 开发记录

以下记录 `v2.4.0` 之后的源码变化。面向用户的变更见 [2.4.1 更新说明](../.github/releases/2.4.1.md)，实际发布状态以 [GitHub Releases](https://github.com/Bc408/BeCoder-IDE/releases) 为准。

| 范围 | 变更与证据 |
| --- | --- |
| [PDF 阅读器](../extensions/becoder.pdf/README.md) | `50e00ead`、`bf9f75e3` 统一侧栏、章节选择和面包屑的导航层级，精简标题栏。`ae5ff623` 将命令检查与按钮检查分开。 |
| [题面翻译](../extensions/becoder.beacon/README.md) | `d525bef2` 调整微软翻译和模型译文的数字校验、重试诊断。格式校验不代表译意正确。 |
| [OJ Connect](oj-connect/README.md) | `0fca8767`、`481d52f7` 将交题任务与普通网页分开；`1f23d0ff` 调整登录摘要。`f3b121fe` 改进手动刷新、评测页焦点和翻译进度圆环，`0150b069` 修复窄侧栏左移。登录和评测页的验收范围见[专项记录](oj-connect/history.md)。 |

## 2.4.0 开发与发行

| 范围 | 记录与边界 |
| --- | --- |
| [取题、编码与 Beacon 启动设计](superpowers/specs/2026-12-15-programming-workflow-reliability-design.md) | [分模块实施计划与验证记录](superpowers/plans/2026-12-15-programming-workflow-reliability.md)，当时的实际窗口体验待验收 |
| 内核与构建 | [内核升级设计](superpowers/specs/2026-12-18-becoder-240-design.md)与[执行计划](superpowers/plans/2026-12-18-becoder-240-kernel.md)记录迁移过程。后续提交 `1afd1f1b` 转用 pnpm，当前命令见[开发指南](development.md) |
| 阶段验证 | `d18d19d2` 的[独立 Windows 构建](https://github.com/Bc408/BeCoder-IDE/actions/runs/50470897935)通过，不覆盖后续工作台调整 `5c3cfa50` 和 PDF 阅读器替换 `857ded10` |
| 发行验证 | `9d2cdd8d` 的[独立构建未通过](https://github.com/Bc408/BeCoder-IDE/actions/runs/50528559887)。补齐 PDF 预览测试资源后，`078900f2` 的[独立 Windows 构建](https://github.com/Bc408/BeCoder-IDE/actions/runs/50529428637)与[发布工作流](https://github.com/Bc408/BeCoder-IDE/actions/runs/50531192152)均通过。 |
| 正式发行 | [v2.4.0](https://github.com/Bc408/BeCoder-IDE/releases/tag/v2.4.0) 指向 `078900f2`，安装资产为 `BeCoderSetup-x64-2.4.0.exe`。参见[该版更新说明](../.github/releases/2.4.0.md)。 |

## 2.3.0 发行准备与交付

2026-12-03，负责人验收安装体验基线 `555e1dab`，同步分支时未发布安装包。离线许可、安装器排版、初始语言和覆盖规则见下方专项 7＋6 记录。完成 A–E 后，`08ce4556` 的[发布工作流](https://github.com/Bc408/BeCoder-IDE/actions/runs/47358388075)于 2026-12-04 通过，[v2.3.0](https://github.com/Bc408/BeCoder-IDE/releases/tag/v2.3.0) 发布 `BeCoderSetup-x64-2.3.0.exe`。后续开发中的 `2.3.1` 为维护基线，并非独立正式版。

| 专项 | 记录与边界 |
| --- | --- |
| A：设置与源码准备 | [设置与共享模板设计](superpowers/specs/2026-12-03-settings-semantics-and-shared-source-template-design.md)、[计划](superpowers/plans/2026-12-03-settings-semantics-and-shared-source-template.md)，以及[自定义编译参数与原生模板设计](superpowers/specs/2026-12-03-user-compiler-flags-and-native-source-template-design.md)、[计划](superpowers/plans/2026-12-03-user-compiler-flags-and-native-source-template.md)；当前操作见使用指南 |
| B：旧兼容与 OJ 文案 | 正式提交 `caab5c5e`、`2131d963`：启动清理、题面语言、固定语言栏标签及牛客用户名；负责人已验收，当前五站行为见 OJ Connect 使用说明 |
| C：Beacon 稳定性 | [结项记录](beacon/evaluation/2026-12-04-beacon-stability-closeout.md)：C1–C4 已逐项验收，离线、模型观察和使用验收各自留证 |
| D：编辑体验 | [结项记录](special-d-closeout-2026-12-04.md)、[设计](superpowers/specs/2026-12-04-c-cpp-editing-navigation-design.md)、[计划](superpowers/plans/2026-12-04-c-cpp-editing-navigation.md)：当前程序语义、Notebook 行号与着色、CodeSnap 默认值及代码审查；已验收并提交至 `70c0459d` |
| E：使用引导与发行准备 | 双语 README 与十张真实截图、文档整理及干净构建修正；提交 `e092dceb` 的[独立全套测试](https://github.com/Bc408/BeCoder-IDE/actions/runs/47350637724)通过，正式发行授权与结果边界见[发行维护](distribution.md)及[2.3.0 发布说明](../.github/releases/2.3.0.md) |

## 安装与版本交付

| 时点 | 原始记录 |
| --- | --- |
| 2026-12-03，2.3.0 安装体验基线 | [专项 7＋6 结项](special-76-installation-payload-2026-12-02.md)，[设计](superpowers/specs/2026-12-02-installation-experience-release-payload-design.md)、[计划](superpowers/plans/2026-12-02-installation-experience-release-payload.md)；负责人验收与分支同步不等于创建 Release |
| 2026-12-02，共同操作与文案 | [专项 1＋3 设计](superpowers/specs/2026-12-02-common-operations-copy-consistency-design.md)、[结项与计划](superpowers/plans/2026-12-02-common-operations-copy-consistency.md)；[专项 2](special-2-closeout-2026-12-02.md)及[专项 5](special-5-closeout-2026-12-02.md)记录此前执行、协议和 OJ 收敛 |
| 2026-12-01，2.2.1 Get Problem 修正 | [设计](superpowers/specs/2026-12-01-oj-connect-workflow-correction-design.md)、[审查](oj-connect/review-2026-12-01-workflow-correction.md)；版本发行以对应 Release 和工作流实际结果为准 |
| 2026-11-30，2.2.0 准备 | [准备快照](release-2.2.0-readiness-2026-11-30.md)、[首轮审查](release-2.2.0-review-2026-11-30.md)、[第二轮审查](release-2.2.0-review-round2-2026-11-30.md)；固定提交的云构建不证明后续代码 |
| 2026-11-20，2.1.0 | [交付与验收](oj-connect/release-2.1.0-regression.md)、[执行审查](oj-connect/release-2.1.0-review.md)、[性能复核](oj-connect/release-2.1.0-performance.md) |

更早的版本范围与发行过程可按 Git 历史追溯。旧包、旧 Setup 和历史模型访谈不作为新源码的检查或验收结果。

## 模块调查与评估

- [OJ Connect 历史与证据](oj-connect/history.md)、[历史架构快照](oj-connect/architecture-history.md)：接入过程、站点协议、性能、真实记录与各轮限制。
- [Beacon 实现与历史验证](beacon/implementation-status.md)、[来源索引](beacon/sources.md)：当前缺口与历史观察分别保留，完整问答和失败不改写。
- [设置本地化审查](settings-localization-review-2026-11-27.md)、[工具栏与 Notebook 调整](toolbar-notebook-ui-review-2026-11-27.md)。
- [内置浏览器导航白闪](browser-navigation-flash-withdrawn-2026-11-28.md)：需求已撤回，问题未修复，不列为当前待办。
