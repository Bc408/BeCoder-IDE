# 专项 D：编辑体验细节补齐结项

日期：2026-12-04。状态：负责人已验收，包括 CodeSnap 默认内边距与追加代码审查修正，授权正式提交并推送至 `BeCoder_Perf`。

[文档目录](README.md) · [设计](superpowers/specs/2026-12-04-c-cpp-editing-navigation-design.md) · [实施计划](superpowers/plans/2026-12-04-c-cpp-editing-navigation.md)

## 已交付范围

- C/C++ 编辑与导航围绕当前独立源码或当前真实 Notebook 程序块：悬浮、签名、补全、文档符号、当前程序导航、格式化及仅当前文档的引用与自动编辑。实际包含的头文件可查看和导航；越界编辑完整拒绝，使用原生编辑和撤销。
- 使用单个当前程序的 clangd 生命周期，确认旧进程关闭后再切换；不建设实例池、工作区语义扫描、跨题解索引、跨文档重构或层级查询。共享实例污染及撤回的整本后台语义符号门槛保留原始失败记录。
- BeCoder IDE 继续持有四个 application 级编译设置，Runner、CPH、Notebook、GCC 诊断和 clangd 按职责消费；GCC 为唯一可见编译错误来源。自动 include 与 clang-tidy 保持关闭。
- Notebook 默认显示原生行号，保留显式设置与单元控制；语义符号仅服务当前程序块，保留原生结构条目。修正编译输出的 ANSI 复位，颜色与 Runner 对齐。
- CodeSnap 的 `codesnap.containerPadding` 注册默认及 CSS 回退由 `3em` 调整为 `2em`，用户显式配置仍生效。
- 追加审查修正普通文件切换语言未启动语义服务、Notebook 提前读取吞掉失效通知、clangd 正常退出被误判为退役失败三项 P2；移除重复全文快照及零生产调用的 `forget()`，保留身份、版本、代次和完整编辑检查。

不改变 Runner／CPH／Notebook 的执行、Stop、input、输出及 Beacon 边界，不恢复工程配置、外部工具链或运行等待队列。

## 检查、构建与验收

本地证据目录为 `.superpowers/sdd/2026-12-04-c-cpp-editing-navigation/`，每轮命令、退出码、耗时和失败输出分别保存，不累计重叠套件为独立总数。

| 层次 | 本轮最终记录 |
| --- | --- |
| clangd 所属构建与回归 | `d-followup-clangd-final-build` 退出 0；Node 18／18，Mocha 12／12 |
| Notebook 回归 | `d-followup-notebook-green` 68／68，先完成所属类型检查与构建 |
| 原生语义与编辑 | `d-followup-native-final` 退出 0，60.33 秒；覆盖同名源码／单元、实际 include、完整编辑拒绝、原生撤销、配置变化、删除重建、服务恢复和跨笔记 GCC 诊断保留 |
| 源码收尾 | lint、边界与本地化 43 项、文档结构、85 个普通内容输入及 diff 检查通过 |
| 客户端类型 | `d-followup-final-client` 退出 0，11.98 秒 |
| OI 扩展编译 | `d-followup-final-oi` 退出 0，56.67 秒 |
| Windows staged 构建 | `d-followup-final-stage` 退出 0，210.29 秒，未触发 300 秒外部超时 |
| 负责人使用验收 | 负责人明确确认“专项d验收通过”，授权正式提交、云端对应分支推送并进入专项 E |

CodeSnap 的核心样式检查仍报告第三方 CSS 的 13 处既有未知变量和 5 条建议；同一校验器对 HEAD／当前内容的报告一致，仅证明没有新增报告。原生测试使用独立应用副本及当前扩展，不替代负责人对最终 staged 的使用验收。未新增包验证、Setup、真实网站提交或模型测试。

已验收程序为仓库同级 `VSCode-win32-x64/BeCoder.exe`。本次云端发布仅指对应分支提交，不创建标签、Release 或触发云端构建。后续专项 E 先清理当前文档语义与冗余，再构建新 staged，随后讨论双语 README、文案与截图组织。

正式提交检查发现 5 个新增 JavaScript 测试辅助脚本违反仓库规则，首轮提交被拒绝、未生成提交。已将它们改为原生 Node TypeScript `.mts/.cts`，同步脚本和开发说明，明确保留原有 `*.ts` 类型检查范围，不新增 JavaScript 例外。重命名后的所属类型／构建、Node 18 项、当前程序真实协议 164 项及原生编辑宿主检查通过；旧工程路线不重跑，旧报告保留。此调整只影响测试入口，不改变已验收的产品行为。后续新 staged 按专项 E 的构建记录交付。

完整 pre-commit 的后续检查还发现两处空函数体排版，以及 CodeSnap 上游样式、两份组件 NOTICE 和共享编译模块双许可头与通用检查规则不符。两处源码仅作格式修正；沿仓库既有规则为指定上游样式和 NOTICE 保留原格式及归属，双许可头沿用已有匹配规则，其他检查继续执行。最终 `npm run precommit` 退出 0，失败输出分别保留。
