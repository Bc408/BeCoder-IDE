# Beacon 文档入口

Beacon 是可选的算法与编程学习助手。配置与操作见[使用说明](../../extensions/becoder.beacon/README.md)，开发版本见[发行维护](../distribution.md)。

先读根目录[仓库规则](../../AGENTS.md)与[产品方向](../../VISION.md)，再按以下职责阅读。负责人最新决定优先，正式需求、实现及验证分别维护。

| 文档 | 职责 |
| --- | --- |
| [使用说明](../../extensions/becoder.beacon/README.md) | 当前模型配置、对话、工作区、模式与可用能力 |
| [能力需求](prd.md) | 完整需求、稳定需求 ID 和后续能力；需求不等于已交付 |
| [总体架构](architecture.md) | 模块所有者、数据流、模型与 harness 分工 |
| [工具合同](tool-contract.md) | 九工具参数、结果、执行记录字段与示例 |
| [底层设计](foundation-design.md) | 采集资格、队列、存储、执行解耦与旧数据边界 |
| [上下文压缩](context-compaction.md) | 输入预算、同步摘要、有效分支与有界恢复 |
| [实现状态](implementation-status.md) | 当前源码、已知缺口，以及按日期保留的验证与验收 |
| [划词翻译 D2 设计](../superpowers/specs/2026-12-27-beacon-online-dictionary-design.md) | 本地竞赛义与在线通用义的分工、访客与个人密钥；[UApiPro 使用范围核定](review/2026-12-27-uapipro-dictionary-authorization.md)与发行审批独立 |
| [离线词典维护](offline-dictionary.md) | 正式词条、来源和许可、编制与查词验证、分发边界 |

工作区决定软件采集资格，模式决定模型消费权限。有效根下 Blackout 仍采集用户业务记录，但模型不能列出或读取持久行为来源；当前可见 C/C++、BeCoder Notebook 内容及五站 `fetchProblem` 按各自权限可用。采集保存不占运行槽，发送门禁保留草稿，不排队或自动发送。完整规则见合同与底层设计，不在入口重复字段清单。

2.3.0 专项 C 的日常对话、工具读取与压缩稳定性修正已获负责人验收，范围见[结项记录](evaluation/2026-12-04-beacon-stability-closeout.md)，不代表后续版本已完成相同验收。

历史审查、提示词版本、模型问答和构建从[实现状态](implementation-status.md)及[来源索引](sources.md)追溯；原始材料分别保存在 [review](review/)、[evaluation](evaluation/) 与 [research](research/)。这些记录中的“本轮”和“待验收”仅对应所在日期，旧结果不证明当前模型质量或新构建。

教学记忆、学习资产写入、完整视觉、本人同题历史增强及完整工具可视化等后续需求继续保留在 PRD，不因文档精简被撤回。当前模型提示与产品知识正文使用英文，回答跟随用户语言；中文语义对照和质量判据保留在审阅、评估材料中。
