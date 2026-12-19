# BeCoder 2.4.0 · A 运行时与 npm 构建 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 在隔离检出以 Electron 43.8.13 跑通可复现的 npm 构建和 Windows 原生依赖。

**Architecture:** 保留 BeCoder 的归档校验与依赖安装入口，只引入上游保留能力所需的变化。与 G1 的最终发行锁定使用同一验证路径。

**Tech Stack:** Node 24.22.3、npm 11、Electron、Gulp、node-gyp、Windows x64。

**Spec:** [已批准设计](../specs/2026-12-18-becoder-240-design.md) · [总计划与验证约定](2026-12-18-becoder-240-kernel.md) · [路径表 · A](2026-12-18-becoder-240-paths.csv)

## Global Constraints

- 依赖 G0。开发 Node、Electron 内置 Node 和 build 子项目原生编译目标分开。保持 build/.npmrc 的 22.22.1 约束。
- 基线有 29 份 npm 锁；不引入 pnpm、全局安装、未经核验的归档或开发者专用发布流程。
- 适用总计划的基线、排除项、回退和验证约定；本文的提交标题仅供获授权后使用。

## Review Focus

1. A1：错误版本的缓存不能被文件名掩盖。
2. A1：相同文件名但哈希错误的归档要拒绝。
3. A1：自定义归档是目录或链接时，不能当成普通文件。
4. A2：开发 Node 能加载不证明 Electron ABI 正确。
5. A2：xterm 插件与主包升级不齐会造成终端不可用。

---

### A1：对齐安装与归档校验

**文件：** 改 `.nvmrc`、`.npmrc`、`package.json`、`package-lock.json`、`build/checksums/electron.txt`、`build/lib/electronVersion.ts`、`build/lib/electron.ts`、`build/npm/preinstall.ts`、`build/npm/postinstall.ts`；适配新增 `build/lib/electronVersion.test.ts`，保留 `build/lib/test/electronLocales.test.ts`。

**接口：** 沿用 `getElectronVersion(): Record<string, string>` 返回 `electronVersion`、`msBuildId`；`getValidatedLocalElectronArchive(): Promise<Buffer>` 只读本次版本归档。

- [ ] 在所列测试中固定 `A1 对齐安装与归档校验`：`assert.strictEqual(getElectronVersion().electronVersion, packageJson.devDependencies.electron)`；构造错版本、错摘要、目录、链接和正确归档，前四者拒绝，最后一项字节一致。
- [ ] 先用现有版本核对归档保护断言，版本目标另断言 `electronVersion === "43.8.13"`。在已具备依赖的隔离基线运行单测，未安装则先完成本任务的安装预检。
- [ ] 按 npmrc 实际字段取值；保持 `electronArtifactFeed` 为空，`16141353` 只关联 43.8.13。检查当前版本实际下载来源与对应 Windows x64 哈希，不跨分发渠道套用摘要。
- [ ] 仅在工作树子进程使用指定 Node/npm；`BECODER_ELECTRON_ARCHIVE` 仅可指向已验证同版本普通文件。不沿用上游 `nativeBuild` / pnpm 配置。同步 Electron 的 npm 锁与对应 `allowScripts`，在本批首个干净检出运行 `npm ci`。A2 更新其余原生包后对新锁另做一次干净安装。
- [ ] 重建后逐条执行：`node --test build/lib/electronVersion.test.ts build/lib/test/electronLocales.test.ts`、`npm run electron`。预期：版本、哈希、文件类型和区域资源断言通过，开发运行时版本与目标一致。
- [ ] 复核本任务路径、差异和检查点：`build(runtime): align Electron archive and npm toolchain`。

### A2：重建并验证原生模块

**文件：** 改根清单与受影响的子项目锁，复核 `build/npm/dirs.ts`、`build/lib/extensions.ts`、`build/gulpfile.extensions.ts`、`build/gulpfile.vscode.ts`、`build/gulpfile.vscode.win32.ts`。新增 `scripts/test-becoder-native.cts`，参考 `scripts/test-browser-session.cts` 及 `scripts/run-browser-session-tests.mts`。

**接口：** 新探针由控制台 Node 启动，在目标 Electron 主进程执行，读取 `process.versions.electron` 与 `process.versions.modules`，使用临时 profile；成功退出 0，加载或 PTY 失败退出非零。

- [ ] 在所列测试中固定 `A2 重建并验证原生模块`：实际装载项目使用的 SQLite、spdlog、watcher、native-keymap、policy-watcher、windows-registry、node-pty；启动测试 PTY，核对中文回显、退出和资源释放。
- [ ] 先在 A1 的开发运行时运行探针，保存实际模块版本和回显。对新目标增加逐包版本断言，确认旧包不会混过去。
- [ ] 按 1.150 锁对齐 `node-pty@1.2.0-beta.19`、`@xterm/xterm@6.1.0-beta.337` 及配套插件、`native-keymap@3.5.0`、`@vscode/policy-watcher@1.7.0`、`@vscode/windows-registry@1.3.0`。保留根 KaTeX 0.18.10、undici 7.30.1 和 zod 4.6.5；同步 B、E 的依赖时重跑受影响的安装和探针。
- [ ] 按当前各安装根定向核锁并检查差异，保留 GCC/clangd、原生包解包和离线资源入口。逐项复核清单 `allowScripts` 的精确包名和版本，只授权确需的原生安装脚本。用本次最终锁在隔离安装根验证，不重装主检出。
- [ ] 重建后逐条执行：`npm ci`、`node build/npm/check-allow-scripts.ts`、`npm run electron`、`npm ls --depth=0`、`node scripts/test-becoder-native.cts`、`npm run typecheck-client`、`npm run compile-oi-extensions`。预期：干净安装可重复，实际模块与锁一致，探针、类型及 OI 编译通过。原生库不兼容时停在 A，不能跳过探针。
- [ ] 复核本任务路径、差异和检查点：`build(native): refresh desktop bindings and terminal dependencies`。
