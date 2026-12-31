# BeCoder Dictionary · 数据署名与许可核对

2026-12-27 · D1.2 历史样本与 D9.2-r3 正式入库数据 · [词卡审阅稿](offline-dictionary-samples.md) · [来源、原页修订和贡献历史](offline-dictionary-sources.md) · [仓库许可索引](../../../licenses/README.md)

**负责人分别批准 D9.2-r3 随 BeCoder 2.5.0、2.5.1、2.5.2、2.5.3 和 2.5.4 分发。** 负责人选择独立开放词典方案。BeCoder 有权授权的词典自编和改编内容采用 [CC BY-SA 4.0](https://creativecommons.org/licenses/by-sa/4.0/legalcode.en)。原始材料分别保留各自的许可、署名、修改说明及免责要求。该决定不改变 BeCoder 编辑器、查词引擎或 Beacon 扩展的源码许可，也不表示第三方材料已获重新授权。

## 现行批次 D9.2-r3：从字段追溯原件

[正式来源表](../../../extensions/becoder.beacon/dictionary-src/sources.json)有 2348 条记录。下表按来源 ID 计数，不是词头数。词卡中的 `sourceIds` 等字段指向这些 ID；`licenseFiles` 是[许可原文表](../../../extensions/becoder.beacon/dictionary-src/licenses.json)中的键。离线查阅路径和复核命令见[词典维护指南](../offline-dictionary.md)。

| 标识 | 采用范围与修改 | 随附声明与限制 |
| --- | --- | --- |
| B · 1 | BeCoder（AI 辅助起草）编写中文详释、竞赛义、搭配、辨析、算例和双语例句，整理词形与音标 | 对有权授权的部分适用 CC BY-SA 4.0；保留所依据的上游声明 |
| E · 1547 | [Open English Wordnet 2026 固定版本](https://github.com/globalwordnet/english-wordnet/tree/31eff7383c1e4e23e795047ee6ffa5299cc21155)：筛选义项并用中文改写，核对拼写和地域音标 | 署名 Open English Wordnet team 与 Princeton University。保留 `OEWN/LICENSE.md`、`OEWN/WNDB_License.txt`、`CC/BY-4.0.txt`；保留免责与名称使用限制，不能以校名宣传 |
| W · 658 | 英文 Wiktionary 贡献者；按 `oldid` 固定 English 节，按字段记录取用和改写，不收录原例句、音频或插图 | `CC/BY-SA-4.0.txt`，修订链接与 `history` 并列；另保留数学条件义的 Wikipedia 署名 |
| O · 120，A · 22 | OI Wiki 各页贡献者、AtCoder 及相应权利人；仅核对术语、条件和题面语境 | 不收入文章、题面、题解、样例、图或代码。`licenseFiles: []` 表示仅参考，并非公有领域或可自由转载 |

**逐页核对的范围。** 658 条 W 记录对应 476 个不同修订：448 条词形、192 条音标、12 条语义及 6 条反查。按修订去重，279 页仅取常规词形，25 页仅取音标，162 页同时取两者且无其他字段，另 10 页涉及语义或反查。这 10 页是 `chosen`、`constraint`、`distinct`、`heap`、`leave`、`leaves`、`path`、`permutation`、`queries`、`query`。一项记录的结论不覆盖同页其他义项。

### 核定结论

[逐修订台账](offline-dictionary-revisions.json)覆盖 476 页、658 条来源 ID，记录 1,163 处字段引用。按实际采用的字段作结论，不给整页签发许可。Kaikki 只用于历史对照。

| 处置 | 记录数 | 适用范围 |
| --- | ---: | --- |
| `standard` | 657 | 在所查公开材料中未发现适用于所选字段的额外声明。保留 Wiktionary 贡献者、指定修订、贡献历史、修改说明与 CC BY-SA 4.0。不是对所有历史版本或未公开材料的保证。 |
| `credit` | 1 | `W.constraint.condition` 已补第二层署名。它不是另一条独立的词卡来源。 |

**追加署名。** `constraint.c1` 只参考解须满足的条件，未收入英文正文。[Wiktionary 4696508](https://en.wiktionary.org/w/index.php?title=constraint&diff=4696508&oldid=4696497) 明示数学义来自 Wikipedia。导入时间为 2008-06-06，当时可核对的对应文本见 [English Wikipedia contributors · Constraint (mathematics) · 193740827](https://en.wikipedia.org/w/index.php?title=Constraint_(mathematics)&oldid=193740827)。原摘要未指定版号，不能断言编辑者实际打开的是该版。对照了[贡献历史](https://en.wikipedia.org/w/index.php?title=Constraint_(mathematics)&action=history)的 148 条记录及[讨论页](https://en.wikipedia.org/w/index.php?title=Talk:Constraint_(mathematics)&oldid=1327073567)。保留修订、贡献者与历史链接，按 CC BY-SA 4.0 路径注明改动；输入保证、判断与构造的对照为 BeCoder 自编。

**D9.2-r2 的两条阻断已通过移除解决。** D9.2-r3 按负责人决定删除 `W.consecutive.ipa` 和 `W.transition.ipa` 及两地音标字段，不影响两张卡的释义或 `transition` 的词形。下列记录仅解释移除原因，不再作为词卡来源。

- `consecutive`：[64164246](https://en.wiktionary.org/w/index.php?title=consecutive&diff=64164246&oldid=63946652) 明示依据音频和 Oxford English Dictionary 更改为所用转写。旧版不同，固定 OEWN 条目也不能支持这组地区标注。没有把 OEWN 列为替代依据。
- `transition`：[65531235](https://en.wiktionary.org/w/index.php?title=transition&diff=65531235&oldid=65413472) 将英国和美国读音分别关联到 Chambers、Lexico、Longman 和 American Heritage 等材料。此前已有不分地区的近似转写；[81408179](https://en.wiktionary.org/w/index.php?title=transition&oldid=81408179) 和 [91548601](https://en.wiktionary.org/w/index.php?title=transition&oldid=91548601) 又调整转写和分音节，不足以独立证明两地标注的依据。更早的 195031 清空旧正文是另一事件。

**未采用的材料。** 例如 `permutation` 的[异议](https://en.wiktionary.org/w/index.php?title=permutation&oldid=2810275)涉及音乐义，不是 L21 的排列义。`scope`、`parameter`、`variable` 的 FOLDOC 定义、`data` 的 Tatoeba 例句、`dimension` 的图片等均未收入。`array` 的所选音标在 58516478 前已有美音记录，编辑者对照本人读音补英音；`symmetry` 的旧英音线索不用于本批 W 美音。`plane` 两行只取 `audio` 的显式 IPA 与地区文字，`push` 一行取 US 标签和并列 IPA，不含媒体。其他定向线索见台账 `signals` 与 `finding`。

### 核对范围与复查方法

1. 从 `sources.json` 的 `url`、`history`、`version` 还原作者入口、修订和日期。逐页对照指定修订源文、API 许可声明、所用字段与讨论页。按[使用条款第 7 节](https://foundation.wikimedia.org/w/index.php?title=Policy:Terms_of_Use&oldid=554852#7._Licensing_of_Content)核对导入和附加署名；[站内旧版权说明](https://en.wiktionary.org/w/index.php?title=Wiktionary:Copyrights&oldid=87545419)自述部分过时，仅作线索。未逐页重建历史网页的原始页脚。
2. `pages[].fields` 的键对应来源 ID，`uses` 中 `g:`、`c:` 分别指通用、竞赛文件的词头，数组下标从 0 开始。`lines` 从 `==English==` 所在行算 L1，音标按 `uk`、`us` 记录，必要时同时列上层标签行。词形行是能支持相应关系的模板位置，不要求是唯一位置。共 912 个不同源行，核对了 1,316 项词形关系、359 个 W 地区音标字段和 18 条语义或反查记录。另有 9 个混合来源的地区字段由 OEWN 支持，不计入 W。
3. `talk` 是取证时讨论页的修订 ID（381 页），`404` 表示当时明确未建页（95 页），不是请求失败。`history` 按公开 API 的 `older` 游标取到末页，含指定修订及可能较新的提示。按时间序检查、页内去重，不按修订号大小推断先后。共 236,166 条记录，其中 17,960 条为空摘要，86 页共 205 条摘要不可见或缺失，ID 见 `unavailable`。`sha256` 对从新到旧的 `[修订号, 摘要或 null]` 数组以紧凑 JSON、UTF-8 计算；不是历史正文摘要。按导入、许可与字段来源线索筛查可见摘要，再定向对照相关版本；不是逐版人工通读，也未还原被隐藏的内容。`signals` 可通过 `Special:Diff/修订号` 在英文 Wiktionary 定位。
4. `templates` 收录选用行中出现的 17 种模板及相关重定向、模块，共 36 个核对快照、4,122 条历史记录，2 条摘要不可见。模板和模块按取证版解释字段，并非复原全部历史依赖。依据 [Module:en-headword 的说明](https://en.wiktionary.org/w/index.php?title=Module:en-headword&oldid=93665397)保留 Benwing2、Theknightwho、Rua、Erutuon 等及[完整历史](https://en.wiktionary.org/w/index.php?title=Module:en-headword&action=history)。`reference-only` 表示不打包模板、Lua、讨论、上游整页或声音文件。

## 历史样本

**历史基准 `D1.2-r1`。** 内容 SHA-256：`840428a31b405aeffcf0f5cb378ceab16a9fd901c40f65bde669c57727785e21`。计算顺序见[来源核对第 4 节](offline-dictionary-sources.md)。[来源表](../../../extensions/becoder.beacon/test/fixtures/dictionary/sources.json)中 138 条记录仍为「待复核」。计数按来源 ID 去重，不是词条数或许可数。

### D1.2 的署名和实际取材路径

**BeCoder Dictionary（B，1 条）。** 中文释义、竞赛讲解、搭配、辨析、算例和双语例句由 BeCoder 编写，AI 辅助起草。英文词义经筛选、归并并用中文改写；词形按词头和语法关系组织；音标只保留有英美地域依据的标注。本稿的实际权利范围和第三方条件仍须逐项核实，不能用源码许可覆盖词典内容。

**Open English Wordnet 与 Princeton WordNet（E，78 条）。** 英文义项、部分词形及英美音标以 [Open English Wordnet](https://en-word.net/downloads) 为依据，对照 [2026-edition 固定提交](https://github.com/globalwordnet/english-wordnet/tree/31eff7383c1e4e23e795047ee6ffa5299cc21155)。署名 Open English Wordnet team 与 Princeton University。保留上游两份完整声明，包括 Open English Wordnet 的 CC BY 4.0 声明及底层 WordNet **3.1**（Princeton University，**2011**）的版权、许可、免责和名称使用限制。中文改写和讲解不代表上游观点，不以校名宣传。

**英文 Wiktionary 与 Kaikki（K，41 条）。** 原条目署名 Wiktionary contributors；[原页、对照修订及逐页作者历史](offline-dictionary-sources.md)见第 4 节。提取记录：Tatu Ylönen / [Kaikki.org](https://kaikki.org/dictionary/English/)，英文 Wiktionary 转储标注 2026-10-01，提取标注 2026-10-30。选用部分义项、语域、词形与英美音标，不采用原例句或音频。对照修订不等于转储所含的确切版次，Wiktextract 的源码许可不替代数据许可。

**专业参考（O，12 条；A，6 条）。** OI Wiki 各页贡献者、AtCoder 及相应权利人。按[来源核对第 3 节](offline-dictionary-sources.md)定位概念、术语和题面语境。本批没有收录这些站点的正文、题解、图、代码或原样例。OI Wiki 的[声明](https://github.com/OI-wiki/OI-wiki/blob/491e4efd85c8169f376afe351257de132caf5ffd/README.md)涉及 CC BY-SA 4.0 与 SATA；[AtCoder 条款](https://atcoder.jp/tos?lang=en)不作为题面再分发授权。若以后直接采用内容，须另审，不能沿用本次参考结论。

### D1.2 中经 Kaikki 查阅的字段

D1.2 测试数据保留原始的 K 标记，不用新批的 W 取代历史来源。下表不计中文改写的 B；同一字段可以同时引用 E 与 K。

| 字段 | D1.2 的依据 | D1.3 的核对方式 |
| --- | --- | --- |
| 59 个通用义 | 49 个只引 E；5 个只引 K：`constraint.g1`、`path.g3`、`query.g3`、`chosen.g1`、`chosen.g2` | 分别定位原页的限制、文件路径、质疑和两个形容词义；不以词头命中代替义项核实 |
| 上述 59 义中的另 5 个 | E、K 并用：`permutation.g1`、`distinct.g1`、`query.g2`、`leave.g4`、`leave.g5` | 保留 E，原页补充词义和用法。例如 `leave.g5` 的语域另见[英文原页对照](https://en.wiktionary.org/w/index.php?title=leave&oldid=92955413#English) |
| 竞赛解释和辨析 | `constraint.c1` 正文、`heap.c1` 的辨析另引 K | 分别核对解应满足的数学条件、动态分配的内存，不挪用相邻义项 |
| 49 条词形记录、67 项关系 | 43 条只引 K，6 条兼引 E | 逐关系核对，包括同形的复数和动词三单。不能把一个词形的依据推广到另一个拼写 |
| 19 组英美音标 | 14 组引 K；5 组引 E：`graph`、`algorithm`、`queue`、`vertex`、`query` | 缺少可靠地域证据时省略，不从通用读音或音频推断；`heap`、`relax`、`leave` 本就未列 |

## 许可原件与校验值

按下载原始字节计算 SHA-256。GitHub Contents 响应先解码 `content`，不改换行、行号或空白。CC 文本为英文原件，不能把某一份许可的存在理解为它已适用于整个批次。

| 对照原件 | SHA-256 |
| --- | --- |
| [OEWN · LICENSE.md](https://github.com/globalwordnet/english-wordnet/blob/31eff7383c1e4e23e795047ee6ffa5299cc21155/LICENSE.md) | `672cc8b5663e8dc74c4b07a9dcf477193853575b119908fd3dc0aeeb60a9dbbb` |
| [OEWN · WNDB_License.txt](https://github.com/globalwordnet/english-wordnet/blob/31eff7383c1e4e23e795047ee6ffa5299cc21155/WNDB_License.txt) | `88104f5168235f4d74eda694e9970a30554fa517acfc2b223cc213436c0375c7` |
| [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/legalcode.txt) | `9ba9550ad48438d0836ddab3da480b3b69ffa0aac7b7878b5a0039e7ab429411` |
| [CC BY-SA 4.0](https://creativecommons.org/licenses/by-sa/4.0/legalcode.txt) | `28a9529c7d0bb4dc51f4bf5c116a3d16ef247a052f7591466768ddf563fd1cf5` |

## 共享范围与分发条件

按 [CC BY-SA 4.0 第 3、4 节](https://creativecommons.org/licenses/by-sa/4.0/legalcode.en)及[随附原文](../../../extensions/becoder.beacon/dictionary-src/licenses.json)核对：

- **词典作为独立数据集。** 对 BeCoder 有权授权的自编、改编、选编以及适用的数据库权利，统一采用 CC BY-SA 4.0。若存在适用的特殊数据库权利且纳入上游数据库的全部或实质部分，按改编材料处理该数据库整体；并不因此将各条上游原件、应用源码或参考网页改授同一许可。不以拆分索引和分片缩小共享范围。
- **署名随数据保留。** 分发词库时一并提供对应版本的来源、作者、指定修订、贡献历史、已有和本次修改说明、原许可与免责。按来源保留 OEWN、Princeton 和 Wiktionary 声明及上述 Wikipedia 补充署名。扩展声明中的 `Dictionary source notices` 和四份 `Dictionary license` 原文承担这一职责，根声明仅作索引。不得对适用的改编材料附加妨碍行使许可权利的条款或技术措施。
- **工程审批与许可分开。** `development-only` 是项目内部交付状态，不限制上游许可已经授予的权利。本批次没有待核字段，负责人对版本和两份摘要的[分发批准](../offline-dictionary.md)只适用于各次批准指定的产品版本。实际发行载荷仍须验证。该记录不替代第三方授权，也不声称已排除不可见历史中的全部风险。
