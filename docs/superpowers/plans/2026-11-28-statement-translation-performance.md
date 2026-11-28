# 题面翻译性能优化 Implementation Plan

> **For agentic workers:** Use subagent-driven-development for independent ownership slices; primary agent implements integration and performs final review. Steps use checkbox tracking.

**Goal:** 加速完整题面翻译并明确等待、失败和取消。
**Architecture:** 沿现有OJ Connect → Beacon独立任务 → Provider → 原生缓存链路，缩小载荷、隔离思考参数、以2并发处理长题，完整发布。
**Tech Stack:** TypeScript、现有AI SDK、remark/HAST、React、Node测试。
**Spec:** ../specs/2026-11-28-statement-translation-performance-design.md

## Global Constraints

保留已有工作树修改；不改聊天/提交/采集，不安装依赖，不Git提交/推送。使用当前checkout维护用户工作，不为隔离丢失现有未提交UI改动。无额外审批。无自动重试或模型切换。完整校验与原子发布继续保留。

## Review Focus

1. 关闭思考的模型与自定义服务默认不能误报；聊天配置和活动任务固定快照。
2. 源正文含类似短占位符、混合HTML/Markdown和保护token错位时仍严格可逆或拒收。
3. 双向翻译和低容量模型的实际输出预算，不能用软批量阈值静默截断。
4. 多批一项失败/用户取消时释放全部请求与计时器，不误发布或重放。
5. 真实SDK空流、错误、429/401/5xx、网络断流和超时必须可辨；诊断不得泄露内容。

### Task 1: 内容与预算

Files: Beacon translationContent.ts、translationPrompts.ts及translationContent.test.ts。
Produces: TranslationBatch.maxOutputTokens:number；estimateTranslationTokens(text:string):number；已有prepare/apply接口保持。
- [x] 写并运行短标识碰撞、未知/重复/乱序、双向预算及软/硬容量失败回归。
- [x] 实现短占位符、保守估算与完整片段分批，回归GREEN。

### Task 2: 独立思考策略

Files: Beacon connection.ts、models.ts、modelConfiguration.ts、connections.ts、TranslationSettings.tsx、settings.test.ts与manifest属性。
Produces: translationThinking?:'disabled'|'model-default'；translationModelSettings(provider,settings,thinking='disabled'):ModelSettings。
- [x] 写并运行旧配置兼容、非法值、共享设置不变、custom默认及冻结快照失败回归。
- [x] 实现派生参数和可选兼容模式，回归GREEN。

### Task 3: 请求、并发、进度与交付

Files: Beacon provider.ts、translation.ts、extension.ts、translation.test.ts；OJ Connect进度桥/面板/错误/语言包/相关测试；公共题面typings；当前README与实现状态。
Consumes: Task 1预算、Task 2思考策略。
Produces: 至多2并发；阶段回调第三参数可选；响应/流停滞超时；内容无关诊断。
- [x] 写并实际运行默认关闭思考的SDK出站参数、ID乱序、2并发及失败取消、超时/分类与进度保护的RED回归。
- [x] 实现请求与调度，保持截断拒收和完整发布；GREEN。
- [x] 更新当前使用说明和验证边界，作独立只读review并修正具体问题。
- [ ] 最终两扩展类型/生产bundle/测试、lint及分层通过后按顺序client typecheck、OI编译、一次stage；交付人工体验。

## Validation

完整命令和外部超时固定在 `.superpowers/sdd/2026-11-28-translation-performance/validate.cjs`，每次输出及退出码记录为独立log与ledger.jsonl。focused bundle使用仓库已有esbuild API和真实测试入口；不以旧bundle证明新源码。失败保留输出、分类和重跑记录。stage成功后停止，不运行Setup/GUI/Git操作。
