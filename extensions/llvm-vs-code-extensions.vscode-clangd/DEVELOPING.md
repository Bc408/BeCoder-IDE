# BeCoder clangd 扩展开发

先读[扩展贡献指南](../CONTRIBUTING.md)及[当前功能与设置](README.md)。本目录是修改后的随包组件，上游独立扩展的市场发布流程不作为 BeCoder 的发行方式。

在本扩展目录使用现有 scripts：

```powershell
pnpm run check-ts
pnpm run vscode:prepublish
```

`check-ts` 做 TypeScript 检查，`vscode:prepublish` 先检查再用 esbuild 生成生产 bundle；`pnpm run compile` 只生成带 source map 的 bundle，既不 typecheck，也不启动 watch。不要为修改此扩展自动运行 `pnpm install` 或重写 lock。

`pnpm run test:node` 先检查类型并构建当前测试，运行共享配置、文档身份、单服务生命周期和完整编辑范围测试。`pnpm run test-compile` 构建原生测试与开发 bundle，不清理既有 `out`。

只有已授权的原生验证才启动测试宿主。从仓库根执行：

```powershell
npm --prefix extensions/llvm-vs-code-extensions.vscode-clangd run test-compile
node extensions/llvm-vs-code-extensions.vscode-clangd/test/runEditorIntegration.cts --stage ../VSCode-win32-x64
```

该入口要求实际存在的本地 staged BeCoder，复制应用到计划专属临时目录并使用独立 data，仅共享随包工具链；无下载回退，不使用日常安装。它验证当前开发扩展的真实提供器、单元映射、动作与原生撤销，不能代替最终 staged 核心或负责人界面验收。追加 `--extension-suite` 在相同隔离宿主运行原有 Mocha suite。

`test:current-document` 是真实随包 clangd 的协议门槛；`--current-lifetime --canonical-document` 验证生产采用的每当前程序独立生命周期与内部 URI，报告和原始响应保存在计划目录。旧共享实例失败保留，不因本轮收缩产品范围而改成通过。

原有 `npm test` 入口仍通过 `out/test/index.js` 选择 Electron 测试宿主；未指定本地执行文件时可能下载其他 VS Code，不作为本轮 BeCoder 原生验收入口。普通源码检查不需要启动该测试。

项目整体构建、打包及验收边界见[开发指南](../../docs/development.md)。保留原始版权及上游历史 CHANGELOG；当前产品行为由 README 和源码维护。
