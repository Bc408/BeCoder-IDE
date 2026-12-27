# 开发指南

[文档目录](README.md) · [仓库规则](../AGENTS.md)

## 工程入口

BeCoder 是 Code - OSS 的 Windows 产品分支。核心 TypeScript 位于 `src/vs/`；内置扩展位于 `extensions/`；构建脚本位于 `build/` 与 `scripts/`；发行资产位于 `resources/`。产品版本以根 `package.json` 为准，扩展 API 版本以 `product.json` 为准，不将内核版本当作 BeCoder 发行版本。

开始前完整阅读 [AGENTS.md](../AGENTS.md) 与 [VISION.md](../VISION.md)。按任务阅读当前归属模块的源码和使用说明。负责人最新决定优先；当前代码、正式需求与运行验收分别记录。

Beacon 工作从[统一入口](beacon/README.md)开始，依次核对需求、架构、工具合同、底层设计和实现状态。采集以发起窗口、所选根及其选择代数为准；切换模式或对话不会使合法采集失效。模型读取还要检查模式、权限代数和当前会话。已完成的计划和历史评估不代表新任务的授权或验收。

OJ Connect 工作先阅读[产品与开发入口](oj-connect/README.md)和[技术架构](oj-connect/architecture.md)。扩展负责识题、源码快照、编译器偏好、题面与评测界面，核心宿主负责真实浏览器 Session 和受限官网事务，BeCoder IDE 负责共享源码准备，CPH 负责显式样例关联与本地测试。保留各站协议及一次发送、受理不明只读核对的边界；不能用更广的 CPH 解析范围推断交题支持。当前交付规则见[发行维护](distribution.md)，各轮交付与专项证据见[维护与历史记录](maintenance-history.md)。

C/C++ 编辑与导航先读[当前能力说明](../extensions/llvm-vs-code-extensions.vscode-clangd/README.md)及[共享编译设置](../extensions/danielpinto8zz6.c-cpp-compile-run/docs/COMPILER_SETUP.md)。服务范围是当前独立源码或当前 Notebook 程序块，引用和修改仅限当前真实文档；实际包含的头文件可以查看和导航。Notebook 单元彼此独立，原生结构大纲与当前单元语义符号分开。

## 准备环境

在 Windows 上使用 PowerShell，安装与 [.nvmrc](../.nvmrc) 一致的 Node.js（当前为 24.22.3）、Python 和 Visual Studio C++ 构建工具。使用根 [package.json](../package.json) 的 `packageManager` 固定的 pnpm（当前为 12.16.0）。首次安装 pnpm 时可执行 `npm install --global pnpm@12.16.0`，允许该包的安装脚本创建 Windows 启动器。

```powershell
pnpm --version
pnpm run preinstall
pnpm ci
```

`pnpm run preinstall` 预先准备 Electron 头文件和 Windows 链接库。`pnpm ci` 根据根目录与 `build/` 的两份 `pnpm-lock.yaml` 冻结安装，根安装会自动安装构建工具。主工作区的原生模块面向根 `package.json` 的 `nativeBuild.target`（Electron），`build/` 的原生模块面向运行构建脚本的 Node.js。切换旧 npm 检出时，不复用旧 `node_modules`；保留本地改动，在干净的检出中安装。开发启动脚本仅在依赖目录不存在时自动安装。若已有依赖不完整或已过期，先保存本地依赖改动，再执行 `node build/npm/fast-install.ts` 按锁文件重新安装。

工具链归档由 Git LFS 管理，获取源码时应一并取回；保留 [resources/oi-defaults](../resources/oi-defaults/BUNDLED-COMPONENTS.json) 中的版本、来源、哈希及许可证记录。不要把本机解压工具链当作源文件提交。

## 修改与检查

优先运行归属模块的检查，使用根 `package.json` 或扩展 `package.json` 已定义的命令。测试通过不代表完整桌面验收通过。修改 UI 时应检查渲染截图；修改后按影响重跑对应检查。

Windows 桌面应用的基础检查与 Stage 构建按以下顺序进行。模块测试和发行验证按任务另行执行：

```powershell
pnpm run typecheck-client
pnpm run compile-oi-extensions
pnpm run gulp vscode-win32-x64-min
```

类型检查与扩展编译的单次外部超时各为 120 秒，Stage 构建为 300 秒。只改文档时默认只做文档检查。

**构建前先检查输出目录。** [Windows 打包任务](../build/gulpfile.vscode.ts)会先删除仓库同级的 `VSCode-win32-x64`，再生成新应用。请先保存工作并关闭该目录中的 BeCoder。如果曾在这里运行应用，先将需要保留的 `data`、`coding` 和其他资料备份到目录之外。构建不会迁移这些文件。

不要用 `pnpm run compile` 代替类型检查。失败或超时的命令必须查明并记录，修复后重跑受影响检查；旧结果不能替代新源码的验证。生成目录（如 `out/`、`.build/`）由构建维护，不直接编辑或提交。

### Beacon 离线词典

维护词条、来源或声明时，参见[词典维护指南](beacon/offline-dictionary.md)。`compile-oi-extensions` 会编制词库并生成 Beacon 第三方声明，不需要在线下载词典。请勿手改 `resources/dictionary/` 或 `dist/ThirdPartyNotices.txt`。词典版本与产品版本分别维护。开发构建可包含仅获入库批准的数据，但同样拒绝待复核的来源；[正式发行](distribution.md)需要独立核实分发范围。

## 本地调试与打包

Windows 开发入口为 `scripts/code.bat`。确需桌面验证时使用独立用户数据目录，避免影响日常实例；启动前确认所需编译输出已准备好。

Stage 应用构建、包内容验证、Setup 构建和真实运行验收是不同步骤。仅请求构建时，成功后交付产物，不自动扩展到清理、Setup、启动应用或 Git 发布。完整发行的命令与边界见[发行维护](distribution.md)及 [AGENTS.md](../AGENTS.md)。

## 文档与贡献

默认入口为中文 [README.md](../README.md)，英文入口为 [README.en.md](../README.en.md)。使用细节写在归属指南，功能状态写在实现状态，正式需求写在对应规范；不要在多个入口复制实施日志。

修改文档后运行：

```powershell
powershell -NoProfile -File .agents/skills/develop-becoder/scripts/validate-project-docs.ps1
```

同时检查本地链接、已删除文档的引用及 `git diff --check`。结构检查不代替语义核对。

通过 [GitHub Issues](https://github.com/Bc408/BeCoder-IDE/issues) 提交问题或建议。提交代码时保持改动聚焦，使用 Conventional Commit 风格主题；PR 说明行为变化、验证结果与限制，UI 变更附截图。许可证和原作者声明随组件保留，新增素材应记录来源与许可。
