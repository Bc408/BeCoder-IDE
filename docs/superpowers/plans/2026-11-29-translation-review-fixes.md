# Translation review fixes Implementation Plan

> **For agentic workers:** Use subagent-driven-development for independent content and Provider ownership, primary agent integrates OJ/UI; all slices require RED→GREEN and final fresh review.

**Goal:** 修复审查确认的内容保真、恢复和设置竞态，并收敛翻译视觉。
**Architecture:** 沿既有任务／缓存链路局部修复，不引入新翻译服务、存储或半篇发布。
**Tech Stack:** TypeScript、当前remark/HAST与AI SDK、React、Node、Playwright。
**Spec:** ../specs/2026-11-29-translation-review-fixes-design.md

## Global Constraints

继续现有checkout，保留上轮未提交内容与已有用户改动；不提交／推送、不装依赖、不手改生成目录。无需额外审批。保留完整发布、取消、源版本、独立聊天参数及无自动重试。

## Review Focus

- 保护规则与真实Luogu方言、混合HTML、已转义文字和中文强调都一致；以实际渲染输出判定。
- 数值检查拒绝新增数值或拼接，却允许正常语言重排；代码／公式／样例不经过模型改写。
- model-default省略字段恢复兼容端点，不改变聊天既有SDK推理默认抑制规则；结构化错误不泄漏正文。
- AtCoder偏好保存失败、配置刷新／取消／迟到结果不能混淆已完成译文与当前任务。
- 窄栏和键盘操作可读可达，spinner减少动画，旧设置回包不能解锁新操作。

### Task 1: Content fidelity

Files: Beacon src/translationContent.ts、translationPrompts.ts及test/translationContent.test.ts；必要时新增同目录测试且同步build注册须先协调。
Interface: prepareStatementTranslation/translationBatches/applyStatementTranslation与maxOutputTokens保持兼容。
- [x] 添加directive、混合HTML、已有转义、中文强调、数值拼接的真实渲染失败回归并运行RED。
- [x] 实现有限修复；全部现有与新内容回归GREEN，类型／lint。独立review追加四类callout可见title属性漏译回归，29/29通过。

### Task 2: Provider recovery

Files: Beacon src/provider.ts、models.ts、test/translation.test.ts。
Interface: generateTranslationBatch与translationModelSettings/Connection不破坏现有调用；仅翻译策略可抑制显式thinking字段。
- [x] SDK实际请求回归model-default+reasoning:false字段省略，Responses／compatible SSE错误码分类RED。
- [x] 修复并GREEN，保留默认禁思考与聊天合同。

### Task 3: OJ and settings UI

Files: OJ ProblemPanel、problem.tsx、styles.css、labels/l10n和相关test/render；Beacon TranslationSettings.tsx、beacon.css和render。
- [x] AtCoder首次译文偏好、保存失败及刷新回归RED；实现语种一致性。
- [x] 设置回包严格身份匹配回归RED；接入主设置请求表。独立review追加不同类别错误串页RED/GREEN，保留请求身份与草稿。
- [x] 窄栏改上下排列，译文来源独立标记，进度使用spinner与阶段/批次分层；中英浅深窄宽渲染，窄屏取消另起一行。
- [x] 更新当前文档，集成最终源码矩阵，独立review及修复，准备完整stage入口；stage执行结果以本轮ledger为准，静态文档不预填构建成功。

## Validation ledger

`.superpowers/sdd/2026-11-29-translation-review-fixes/` 保存精确命令、日志、退出码、失败层级及重跑。入口从AGENTS/package与真实文件预检；两扩展/client/OI限120秒，整组分层限300秒，stage限300秒。无CSS变化之外的扩展不作额外重构。
