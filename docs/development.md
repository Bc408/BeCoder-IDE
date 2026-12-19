# 开发指南

[文档目录](README.md) · [仓库规则](../AGENTS.md)

## 工程入口

BeCoder 是 Code - OSS 的 Windows 产品分支。核心 TypeScript 位于 `src/vs/`；内置扩展位于 `extensions/`；构建脚本位于 `build/` 与 `scripts/`；发行资产位于 `resources/`。产品版本以根 `package.json` 为准，扩展 API 版本以 `product.json` 为准，不将内核版本当作 BeCoder 发行版本。

开始前完整阅读 [AGENTS.md](../AGENTS.md) 与 [VISION.md](../VISION.md)。按任务阅读当前归属模块的源码和使用说明。负责人最新决定优先；当前代码、正式需求与运行验收分别记录。

Beacon工作从[统一入口](beacon/README.md)继续，按完整需求、架构、工具合同、底层设计和实现状态阅读；新阶段再按适用的已批准计划实施，完成的旧计划从Git追溯。软件采集scope只绑定正常所选根及其选择代数，模式／聊天变化不使其失效；模型消费scope继续包含mode／epoch／activeId。现行源码、检查、staged和负责人验收分别记录，旧稿和历史评估不作本轮证据。

OJ Connect 工作先阅读[产品与开发入口](oj-connect/README.md)和[技术架构](oj-connect/architecture.md)。扩展负责识题、源码快照、编译器偏好、题面与评测界面，核心宿主负责真实浏览器 Session 和受限官网事务，BeCoder IDE 负责共享源码准备，CPH 负责显式样例关联与本地测试。保留各站协议及一次发送、受理不明只读核对的边界；不能用更广的 CPH 解析范围推断交题支持。当前交付规则见[发行维护](distribution.md)，各轮交付与专项证据见[维护与历史记录](maintenance-history.md)。

C/C++ 编辑与导航先读[当前能力说明](../extensions/llvm-vs-code-extensions.vscode-clangd/README.md)及[共享编译设置](../extensions/danielpinto8zz6.c-cpp-compile-run/docs/COMPILER_SETUP.md)。服务范围是当前独立源码或当前 Notebook 程序块，引用和修改仅限当前真实文档；实际包含的头文件可以查看和导航。Notebook 单元彼此独立，原生结构大纲与当前单元语义符号分开。

## 准备环境

在 Windows 上使用 PowerShell，安装与 [.nvmrc](../.nvmrc) 一致的 Node.js（当前为 24.22.3，使用 npm 11）。原生模块编译需要 Python 与 Visual Studio C++ 构建工具；Electron 目标由 [.npmrc](../.npmrc) 固定，不随意切换为系统 Node ABI。

```powershell
npm ci
```

工具链归档由 Git LFS 管理，获取源码时应一并取回；保留 [resources/oi-defaults](../resources/oi-defaults/BUNDLED-COMPONENTS.json) 中的版本、来源、哈希及许可证记录。不要把本机解压工具链当作源文件提交。

## 修改与检查

优先运行归属模块的检查，使用根 `package.json` 或扩展 `package.json` 已定义的命令。测试通过不代表完整桌面验收通过。修改 UI 时应检查渲染截图；修改后按影响重跑对应检查。

完整 Windows 源码验证与 staged 应用构建按以下顺序进行：

```powershell
npm run typecheck-client
npm run compile-oi-extensions
npm run gulp vscode-win32-x64-min
```

类型检查与扩展编译的单次外部超时为 120 秒，staged 构建为 300 秒。构建将写入仓库同级的 `VSCode-win32-x64` 目录，先保存并关闭在该目录运行的 BeCoder。只做文档修改时，使用文档检查即可，不为此默认重建应用。

不要用 `npm run compile` 代替类型检查。失败或超时的命令必须查明并记录，修复后重跑受影响检查；旧结果不能替代新源码的验证。生成目录（如 `out/`、`.build/`）由构建维护，不直接编辑或提交。

## 本地调试与打包

Windows 开发入口为 `scripts/code.bat`。确需桌面验证时使用独立用户数据目录，避免影响日常实例；启动前确认所需编译输出已准备好。

staged 应用构建、包内容验证、Setup 构建和真实运行验收是不同步骤。仅请求构建时，成功后交付产物，不自动扩展到清理、Setup、启动应用或 Git 发布。完整发行的命令与边界见[发行维护](distribution.md)及 [AGENTS.md](../AGENTS.md)。

## 文档与贡献

默认入口为中文 [README.md](../README.md)，英文入口为 [README.en.md](../README.en.md)。使用细节写在归属指南，功能状态写在实现状态，正式需求写在对应规范；不要在多个入口复制实施日志。

修改文档后运行：

```powershell
powershell -NoProfile -File .agents/skills/develop-becoder/scripts/validate-project-docs.ps1
```

同时检查本地链接、已删除文档的引用及 `git diff --check`。结构检查不代替语义核对。

通过 [GitHub Issues](https://github.com/Bc408/BeCoder-IDE/issues) 提交问题或建议。提交代码时保持改动聚焦，使用 Conventional Commit 风格主题；PR 说明行为变化、验证结果与限制，UI 变更附截图。许可证和原作者声明随组件保留，新增素材应记录来源与许可。
