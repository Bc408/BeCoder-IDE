# OJ 比赛目录与关联实施计划

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task; independent ownership slices may be delegated. Steps use checkbox syntax for tracking.

**Goal:** 将已确认的命名、唯一路径和首次目录固定规则接入两个浏览器导入入口，完成额外 review／修复、正式提交推送以及干净 stage。

**Architecture:** OJ Connect 持有命名、项目目录记录和不可变导入设置快照；CPH 在共享根租约内消费精确目标，按源码路径管理样例。原有源码快捷键、面板绑定和提交权限保持。

**Tech Stack:** 既有 TypeScript、Node fs、VS Code 扩展 API、原生浏览器 bridge、现有 Windows kernel lease；不新增依赖。

**Spec:** [已确认设计](../specs/2026-11-30-oj-contest-directories-design.md)。负责人已明确允许直接实施，无需额外授权，要求完成后额外 review／修复，再本地 commit、推送对应分支，最后构建新 stage。

## Global Constraints

- 浏览器 Get／Import 以本次开关与配置计算唯一目标；不跨平铺／比赛目录认领，不复制旧代码和样例，不迁移旧日期目录。
- 设置默认开启，已有显式 false 保留；侧栏 ACM 下方同款复选框，中英同步，宿主配置为唯一真值。
- 新规则首次目录固定，即使首次只有 ID、之后名称恢复也不改名；只保存比赛—目录记录，不建立源码—题目绑定库。
- CF `cf1060_d2`／`cf1060_d12`、`cfedu<轮次>_d2`、`cfglobal<轮次>`、其余 `cf_<官网ID>`；AtCoder 取官网标识小写；LGR `lgr310_d2`；自建中文清理日期后加 ID。
- 保留完整题号、小写文件名、洛谷 @ 比赛上下文、当前源码快捷键与题面内按钮绑定。
- 复用规范根共享租约；并发直接拒绝，无队列／重放；取消、根替换和发布失败不得绕过唯一目标规则。
- 保留会话内既有未提交修改；最后统一正式 commit 到 Beacon_Persona 并推送 origin/Beacon_Persona；不新建 PR／Release／Setup。
- stage 使用全新默认用户数据，不备份恢复旧 stage 数据，不清依赖与缓存，不启动 GUI 冒充负责人验收。

## Review Focus

- 从普通题库题误推比赛身份，或两个入口取到不同标题导致路径分叉：由明确 route + 可选匹配元数据测试约束。
- 设置在异步解析／选工作区／模板读取中变化：从 browser run 起固定快照，贯穿 Get／CPH。
- 标题缺失、规则升级、应用用户数据重置：项目记录固定首次目录；损坏、身份碰撞拒绝而非重新选址。
- 元数据发布前后取消及根／祖先替换：确定性屏障证明无逃逸、无盲删、可安全重试。
- 同 URL 两份源码及已打开旧题面：CPH 按精确路径独立，旧面板不重绑，快捷键不查目录记录。

## Task 1: 命名与持久目录记录（独立切片）

Files: 新增 `extensions/becoder.oj-connect/src/contestNaming.ts`、`contestDirectoryStore.ts` 及同名 tests。

Interfaces: `contestIdentity(problem: ProblemRef): string | undefined`；`contestDirectoryName(problem: ProblemRef, title?: string): string | undefined`；`resolveContestDirectory(root: string, directory: string, problem: ProblemRef, title: string | undefined, signal: AbortSignal): string | undefined`。最后一个接口同步执行且仅在调用者持有根租约时使用，返回已固定的单级比赛目录名。

- [x] 写并观察失败：各系列、日期／非日期、名称缺失、Windows字符、Unicode、首名固定、旧目录不认领、不同比赛短名冲突、记录损坏／链接／祖先替换／发布失败。
- [x] 最小实现确定性命名与站点目录 `.oj-connect/contests.json` 的有界校验／原子发布；无源码路径与题面存储，记录成功前不创建源码。
- [x] 运行拥有者类型与 focused tests；报告 RED→GREEN、精确文件、限制与剩余风险，随后只读切片 review。

## Task 2: 默认开启与侧栏选项（独立切片）

Files: `package.json`、`package.nls*.json`、`src/views/loginView.ts`／`loginContent.ts`、`test/loginView.test.ts`／`settings.test.ts`、必要局部 l10n。

- [x] 写并观察失败：默认开启／显式关闭、ACM下方控件、严格消息验证、外部配置变更、写入失败恢复与中英文案。
- [x] 接入单一宿主设置；复用已有样式，不重建正在聚焦的控件。
- [x] focused tests 与拥有者检查通过，提供切片 review。

## Task 3: 唯一目标与导入快照（主实现）

Files: `src/importTarget.ts`／`importController.ts`／`settings.ts`／`extension.ts`、`browserProblemFeature.ts`、CPH `importController.ts`／`extension.ts`／`problemStore.ts` 及相关 tests；必要共享 DTO。

Interfaces: `ImportSettingsSnapshot = { byContest: boolean; directories: SiteDirectories }`。浏览器触发时捕获并校验快照；Get 将其传入 importFromBrowser，CPH 将其附在固定 destination 后由根内 resolveDestination 使用，均不得重新读取当前配置。

- [x] 写并观察失败：开关两路径独立、旧日期忽略、首目录固定、两入口一致、设置中途改变、模板和样例路径独立、不同题元数据拒绝。
- [x] `problemImportTarget` 变为只计算本次精确路径，不做跨目录搜索；根租约内调用 Task 1 记录函数，在 source 创建之前固定子目录。
- [x] 保留 CPH 精确目标冲突校验、源码未保存内容和当前绑定；根身份在任何异步等待前捕获并复查，release 失败仍清 active。
- [x] focused 跨扩展、原生浏览器快照与生命周期 tests 通过；独立检查入口调用是否完全消费快照。

## Task 4: 洛谷名称一致性与回归（主实现或独立切片）

Files: `src/vs/platform/browserView/common/luoguProtocol.ts`、CPH `LuoguProblemParser.ts`、对应 tests。

- [x] 写并观察失败：显式 contestId 与响应比赛 ID 匹配时传可选 contestTitle；无上下文、foreign contest、不完整元数据均不授予比赛名称。
- [x] 两入口使用同一身份校验条件，普通题库与已有 read／submit 权限不变，不为取名新增网站调用。
- [x] 覆盖 Get／CPH 元数据一致、LGR 与通用回退；当前页面证据不足时按已确认 ID 兜底并如实记录实测限制。

## Task 5: 集成、额外 review 与交付

- [x] 更新使用说明与设计状态，区分当前实现和真实 GUI 验收；补齐中英、来源许可（若受影响）。
- [x] preflight 固定命令、输入、120秒源码检查和300秒 stage时限；保存快照、ledger与日志。
- [x] 最终矩阵：OJ typecheck／完整 test、CPH compile／parser／webview／完整 test、相关原生协议与browser命令、生产 Webview 渲染、ESLint、hygiene、stylelint（涉及CSS时）、layers、client、OI compile、diff。
- [x] 额外独立整轮 code review，主实现另作只读检查；修复具体问题并重跑受影响检查，未解决阻塞不得提交。
- [ ] 检查全部会话改动与新文件，正式本地 Conventional Commit；正常 hooks 不绕过。推送当前对应分支并核对完整远端 SHA，网络失败可用本地命令级 schannel 重试，不改全局配置。
- [ ] 用已验证缓存运行标准三步 stage，确认无占用／重定向并使用全新默认用户数据；成功立即交付停止，不额外 Setup／GUI／清理。
## 提交前验证记录

2026-11-30 已完成实现及额外独立 review／修复。OJ 完整测试272/272，CPH完整测试129通过、1项预期PCH缓存跳过；相关浏览器命令18项、洛谷和牛客原生协议各15项、五站生产Webview渲染通过。240／320宽度侧栏截图已检查，仍待负责人实际应用验收。

复审修复了保存的CPH关联与提交题号不一致、CPH浏览器导入沿工作区链接选址，以及比赛目录与站点目录撞名三个问题。普通源码及样例保持，模糊目录归属要求输入官网链接，原题面显式绑定不变。根目录／取消／Windows大小写别名等前轮发现也已回归与复审。主代理另作只读检查；独立审查结论不替代最终构建或GUI验收。

验证失败尝试均保留：CPH既有真实运行测试曾在超时清理时遇Windows EPERM，确切占用者未确认，定向及完整重跑通过；新增工作区API缺失的测试模拟导致一次完整OJ测试外部超时，补齐模拟后定向90项及最终272项通过。其他RED测试与修复中的测试夹具类型／回执错误见各切片台账。精确命令、输入、退出码及日志保存在本地 `tmp/oj-contest-20261130/`；后续Git交付和stage结果分别记录，未执行的交付步骤不在本提交前记录中标为完成。
