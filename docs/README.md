# BeCoder 文档

[项目首页](../README.md) · [English](../README.en.md)

使用说明描述当前源码，正式需求说明产品边界，验证记录说明某次检查与验收；已发布安装包的能力以对应版本为准。负责人最新决定优先。

[下载正式版](https://github.com/Bc408/BeCoder-IDE/releases/latest) · [源码版本与发行规则](distribution.md) · [历次发布与验收记录](maintenance-history.md)

## 使用 BeCoder

| 文档 | 内容 |
| --- | --- |
| [使用指南](getting-started.md) | 安装、拿题、运行、样例测试、提交、布局与数据管理 |
| [C/C++ 智能服务](../extensions/llvm-vs-code-extensions.vscode-clangd/README.md) | 补全、符号导航、格式化与单文档编辑范围 |
| [Runner 与 BC 面板](../extensions/danielpinto8zz6.c-cpp-compile-run/README.md) | 编译运行、交互输入、输入文件与停止 |
| [共享编译设置与 gch](../extensions/danielpinto8zz6.c-cpp-compile-run/docs/COMPILER_SETUP.md) | 个人编译设置、Runner 提示及可选缓存 |
| [OJ Connect](../extensions/becoder.oj-connect/README.md) | 五站题面与翻译、登录核对、主动提交与评测跟踪 |
| [Notebook](../extensions/becoder.notebook/README.md) | 独立笔记、源码关联、行号、程序块与 input 运行 |
| [Beacon](../extensions/becoder.beacon/README.md) | 模型配置、对话、工作区、模式与可用上下文 |
| [CPH 题目解析覆盖](../extensions/becoder.cph/test/fixtures/OJ-SOURCES.md) | 样例导入站点、解析证据与限制；不代表交题范围 |
| [CodeSnap](../extensions/aadityanarayan.code-snap/README.md) | 代码截图、复制与保存 |
| [PDF 阅读器](../extensions/becoder.pdf/README.md) | 跳页、章节面包屑、全文搜索、文字选区与 Beacon 读取边界 |

## 开发与维护

| 文档 | 职责 |
| --- | --- |
| [产品方向](../VISION.md) | 产品目的、体验目标与模块职责 |
| [仓库规则](../AGENTS.md) · [开发指南](development.md) | 开发授权、检查、构建与贡献 |
| [发行与安装维护](distribution.md) | 当前安装规则、数据所有权、载荷与发行入口 |
| [C/C++ 语言服务决策](c-cpp-language-services-decisions.md) | clangd 进程的保留与释放、GCC 实时诊断的触发与复用、验证边界 |
| [Beacon 需求与架构](beacon/README.md) | 需求、工具合同、架构及实现／验证状态 |
| [离线词典维护](beacon/offline-dictionary.md) | 词条与来源、许可核对、编制、查词和分发审批 |
| [OJ Connect 产品与开发](oj-connect/README.md) | 当前五站范围、扩展与宿主职责及技术依据 |
| [维护与历史记录](maintenance-history.md) | 专项结项、历次交付、设计与审查证据索引 |
| [许可与来源](../licenses/README.md) | 主产品、内置组件、第三方素材与对应源码 |
| [安全问题](../SECURITY.md) | 安全报告方式 |

已完成的设计、实施计划和评估按记录时点追溯，不作为下一阶段的默认任务。上游模块文档、变更日志和许可证保留各自归属，不作为 BeCoder 功能清单。
