# Beacon 离线词典维护

[Beacon 文档](README.md) · [署名与许可](review/offline-dictionary-attribution.md) · [来源与批次记录](review/offline-dictionary-sources.md) · [开发指南](../development.md)

本页描述保留的 D9.2-r3 输入格式与编制流程，通用义仍是本批数据的必填字段。[英文词卡](implementation-status.md)只从这些数据提取竞赛义、相关来源及词形关联，通用义改由 UApiPro 在线词典提供。只有两路均明确未收录时，才自动翻译原选词。在线返回内容不得入库。

## 维护一张词卡

正式输入位于 [dictionary-src](../../extensions/becoder.beacon/dictionary-src/)。不要把 [D1.2 测试夹具](../../extensions/becoder.beacon/test/fixtures/dictionary/) 或本地审阅稿当作正式数据。以 `graph` 为例：

1. 在 [general.json](../../extensions/becoder.beacon/dictionary-src/general.json) 中以小写词头作为唯一 `id`，按词性组织中文通用义、例句和词形。`graph` 的 `graphs` 既可以是名词复数，也可以是动词第三人称单数，两个关系都要保留。仅在有地区证据时填写对应音标。
2. 在 [contest.json](../../extensions/becoder.beacon/dictionary-src/contest.json) 中用相同 `id` 关联竞赛义。`graph.c1` 是义项，不是新词头。没有竞赛义就不加该行；不得以词形、搭配、义项数量或例句充抵词头数。公式须通过编制器的严格 KaTeX 校验。
3. 在 [sources.json](../../extensions/becoder.beacon/dictionary-src/sources.json) 登记稳定 ID、版本、作者、原件链接、修改和许可；将依据关联到实际字段，包括辨析、搭配、公式、例句、词形和音标。W 记录同时保留指定修订与贡献历史。新增来源类别时先核实许可并检查编制器、包验证器和测试，不能借用其他类别。未使用或找不到的来源都会令编制失败。
4. 仅在原件变更时更新 [licenses.json](../../extensions/becoder.beacon/dictionary-src/licenses.json)，保留原文和换行。按[批次授权记录](../../extensions/becoder.beacon/dictionary-src/review.json)核对版本、日期、入库决定及分发范围；`B.version` 与批次一致。入库授权不等于逐义签名或分发许可。

## 逐页核对第三方来源

更新 W 记录时，同时更新[逐修订台账](review/offline-dictionary-revisions.json)。先固定 `oldid`，按 English 分节核对实际词形关系、地区标签、语义和反查目标，再检查讨论页、历史摘要和相关模板。对导入、引用或版权异议查改动前后的差异，按字段记录[采用、补署名或阻断的依据](review/offline-dictionary-attribution.md)。不能把同词头的一个结论推广到整页，也不能只扫许可关键词。同步修改 `sources.json` 中的署名与修改说明，确保声明能随开发构建带出。

待复核材料只留在审计记录中，不进入正式来源表，即使开发构建也不例外。根据可核对的依据补署名，或移除受影响的字段及其失效引用后再编制。台账不随应用分发，本地词库的编制和读取均不联网取证。

### 入库、源码公开与发行分别记录

负责人分别批准 D9.2-r3 随 BeCoder 2.5.0、2.5.1、2.5.2 和 2.5.3 分发，不单独发布词库。当前批次记录对应 2.5.3，前三版的批准记录分别保留在 `v2.5.0`、`v2.5.1` 和 `v2.5.2` 标签。开发分支源码公开与各版本分发分别记录，见[发行规则](../distribution.md)。

- `review.json` 的 `decision` 只说明入库结果。仅批准入库时使用 `development-only`，不得包含 `distributionApproval`。正式发行时编制器还会核对 `RELEASE_VERSION` 与批准的 `productVersion`。
- 只有负责人明确批准该快照对外分发后，才将 `distribution` 设为 `approved`，并单独记录 `distributionApproval`：`authorization` 为 `project-owner`，`decision` 为 `approved-for-distribution`，`date` 为不早于入库日的批准日期，`version`、`contentSha256`、`licensesSha256` 必须逐项匹配。改动内容或许可后须重新核对并批准，不能沿用旧批准。摘要用来识别快照，不是签名或授权证明。
- 批次分发清单只携带批准日期 `distributionApprovedOn`，不复制审阅记录。包验证器核对清单、声明和许可原文。仅入库的批次无分发批准日期；取消待复核标记、通过测试或更新产品版本都不会放行发行。

## 复核批次

从仓库根目录用 PowerShell 执行。下面的只读检查使用解析后的 JSON，保留数组与对象键顺序，按 UTF-8 计算 SHA-256，不改批准记录。`contentSha256` 绑定三个输入，`licensesSha256` 单独绑定许可原文映射；二者都不是 `manifest.json` 的文件摘要。

```powershell
@'
const { createHash } = require('node:crypto');
const read = name => require('./extensions/becoder.beacon/dictionary-src/' + name + '.json');
const digest = value => createHash('sha256').update(JSON.stringify(value)).digest('hex');
const [general, contest, sources, licenses, review] = ['general', 'contest', 'sources', 'licenses', 'review'].map(read);
const contentSha256 = digest([general, contest, sources]);
const licensesSha256 = digest(licenses);
console.log({ version: review.version, distribution: review.distribution, contentSha256, licensesSha256 });
if (contentSha256 !== review.contentSha256 || licensesSha256 !== review.licensesSha256) {
    process.exitCode = 1;
}
'@ | node -
```

摘要不一致时，先查明改动与授权范围，再更新相应记录。不要只刷新摘要以消除报错。批次变更后同步[来源记录](review/offline-dictionary-sources.md)、[实现状态](implementation-status.md)、[上游说明](../../extensions/becoder.beacon/UPSTREAM.md)、[许可索引](../../licenses/README.md)和[组件清单](../../resources/oi-defaults/BUNDLED-COMPONENTS.json)，检查使用说明与测试中的版本和数量。

## 编制与验证

按[开发指南](../development.md)准备锁定的依赖。在仓库根目录依次执行，任一步失败先排查，不用旧的 `dist-test` 代替本次输出。

```powershell
pnpm --dir extensions/becoder.beacon run vscode:prepublish
pnpm --dir extensions/becoder.beacon run test
pnpm --dir extensions/becoder.beacon run test-render
```

- [编制器](../../extensions/becoder.beacon/dictionary-src/compile.mjs)合并通用义与竞赛义，生成 `resources/dictionary/index.json`、`entries-a.json` 至 `entries-z.json`，最后写 `manifest.json`。`headwordCount` 统计独立词头，`contestCount` 统计有竞赛义的不同词头。索引只包含可查询的单词拼写；多词比较级只展示。遇到非预期文件或损坏的旧产物先保留现场并检查来源，不手改生成物。
- [查词实现](../../extensions/becoder.beacon/src/offlineDictionary.ts)只读清单、索引与候选所在分片。读取时核对候选词卡的全部单词词形与反查索引是否一致。精确词头排在变形候选之前，随后优先有竞赛义的词头，再按字母排序。索引未命中返回 `miss`；候选损坏或校验不符返回 `unavailable`，不展示不完整结果。取消不作为查词失败。
- [编制测试](../../extensions/becoder.beacon/test/dictionary-build.test.mjs)覆盖批次摘要、许可、开发与分发限制；[查词测试](../../extensions/becoder.beacon/test/offlineDictionary.test.ts)检查候选、关系和异常；[辅助窗口渲染测试](../../extensions/becoder.beacon/test/auxiliary-render.mjs)检查词卡和公式。自动验证不等于人工释义审阅、桌面验收或发行许可。

## 在 Stage 中定位

按[标准 Windows 构建顺序](../development.md)构建。先保留旧 Stage 中的用户资料。以 `VSCode-win32-x64/resources/app/extensions/becoder.beacon/` 为起点：

| 位置 | 用途 |
| --- | --- |
| `resources/dictionary/manifest.json` | 数据版本、分发范围、词头数、索引与分片摘要 |
| `dist/ThirdPartyNotices.txt` | 搜索 `BeCoder Dictionary:` 查看清单摘要、按来源列出的作者、修订、贡献历史和修改；搜索 `Dictionary license:` 定位许可原文 |

`dictionary-src/`、`test/` 与 `dist-test/` 不随扩展打包。核验发行候选时按[发行维护](../distribution.md)执行包和 Setup 检查，不能只看文件是否存在。构建结果不代替分发批准。
