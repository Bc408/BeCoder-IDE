# Beacon component provenance

Beacon host, session, provider, application shell and styling are BeCoder code (MIT).

Product hover descriptions use BeCoder's framework-independent module under
`../becoder.shared/browser` (MIT). Its compact typography and theme parameters
match Code - OSS 1.140 workbench hovers; the previous code-toolbar pseudo-element
tooltip is replaced. The full helper license is shipped in `dist/HoverLicense.txt`.

`src/requestRecovery.ts` independently implements structured provider-error classification
and category-specific retry delays with reference to Captain Who's `provider_error.rs`
and `transport.rs` at commit `1c66395882e17a8023315e2dd4ec9fd4d1c2688e`
(https://github.com/Tiga001/Captain_Who). No Captain Who
transport, stream rollback or provider cooldown service is imported.

`webview/elements.tsx` adapts selected Conversation and MessageResponse components from Vercel AI Elements, retrieved 2026-09-23:

- https://github.com/vercel/ai-elements/blob/main/packages/elements/src/conversation.tsx
- https://github.com/vercel/ai-elements/blob/main/packages/elements/src/message.tsx
- Copyright 2023 Vercel, Inc.; Apache-2.0 (full notice in `licenses/ai-elements.txt`).

Modifications: replaced Tailwind/shadcn styling and buttons with the BeCoder Webview theme, localized scroll control, omitted downloads, message branches and Mermaid; replaced StickToBottom with a native bottom-origin scroll container and replaced Streamdown's renderer composition with the shared unified/remark/rehype content pipeline. The composer is a BeCoder textarea with IME handling, not the upstream rich composer.

Pinned npm sources and integrity hashes are in `package-lock.json`. `build.mjs` bundles the extension and generates `dist/ThirdPartyNotices.txt` from licenses of all bundled dependency packages, with exact package versions and source tarball URLs. React, AI SDK, its DeepSeek and OpenAI-compatible providers, unified/remark/rehype, KaTeX and their bundled transitive dependencies retain their own licenses.

The custom provider uses the pinned `@ai-sdk/openai` native Responses implementation
for request conversion and stream parsing. BeCoder configures the endpoint, optional
explicit credentials and local-history replay (`store: false`); it does not copy an
OpenAI transport implementation. This Apache-2.0 dependency and its transitive notices
are emitted by the existing notice generator. Model-specific reasoning controls are
not overridden for custom connections.

No Codex or Trae proprietary code or assets are included.

`webview/ImagePreview.tsx` and the clipboard paste route independently implement
the image overlay and explicit-input behavior observed in Captain Who's
`ImagePreview.tsx` and `ChatComposer.tsx` at commit
`1c66395882e17a8023315e2dd4ec9fd4d1c2688e` (https://github.com/Tiga001/Captain_Who).
No Captain Who storage, Electron service or dependency is imported.

Chat activity behavior and streaming code snapshots reference Captain Who at commit
`4fabf0b2a24ed1a92cafa9988a49d8abae507332` (https://github.com/Tiga001/Captain_Who).
The text shimmer and typing indicator CSS in `webview/beacon.css` adapt
`ChatConversationPage.agent.css` and `ConversationScrollToBottomButton.css` under Apache-2.0.
The original license is in `licenses/captain-who.txt`; modifications map colors to VS Code
theme tokens and keep Beacon's control placement. `ResponseActivity.tsx` adapts the referenced
activity presentation. The shared parser retains Luogu renderer MIT provenance in
LICENSE.luogu-markdown.txt. `CodeBlock.tsx` adapts Captain Who's
code-card layout, wrapping/copy controls and stable streaming-highlight behavior while using
BeCoder's shared incremental TextMate Worker. No Electron/Rust services are imported.

Beacon uses its own entry into the shared content pipeline, retaining its sanitization,
streaming math and code presentation rules. Current behavior is documented in [README.md](README.md);
the [Beacon design entry](../../docs/beacon/README.md) separates requirements from implementation gaps.

Some npm packages omit their repository license file. The notice generator uses the Vercel AI repository Apache-2.0 license for `@ai-sdk/provider-utils`, and `licenses/remark-math.txt` for `remark-math` (source: https://github.com/remarkjs/remark-math/blob/main/license, retrieved 2026-09-23).

Bundled syntax resources come from the pinned root `vscode-textmate`, `vscode-oniguruma` and its WASM, repository language grammars (including Better C++ Syntax, MagicPython and embedded/injection grammars), and the directly pinned `@shikijs/langs` grammar assets. Shiki rendering engines and themes are not dependencies. Built-in grammar upstream notices, additional LaTeX licenses, @shikijs/langs and Better C++ Syntax/One Monokai licenses ship in ThirdPartyNotices.

## DeepSeek provider mark

resources/deepseek.svg comes from LobeHub lobe-icons, MIT, Copyright (c) 2023 LobeHub. Source: https://github.com/lobehub/lobe-icons/blob/master/packages/static-svg/icons/deepseek-color.svg (retrieved 2026-10-20). Full license is licenses/lobe-icons.txt and is included in bundled notices. The logo identifies the service and does not imply affiliation.

## Additional provider marks

`resources/bailian-color.svg`, `resources/moonshot.svg` and `resources/ollama.svg` are unmodified LobeHub lobe-icons assets from commit `453719ea68e6d480d0109a598c5a4cf80cda6a84` (retrieved 2026-10-23). Source directory: https://github.com/lobehub/lobe-icons/tree/453719ea68e6d480d0109a598c5a4cf80cda6a84/packages/static-svg/icons . The MIT license is retained in `licenses/lobe-icons.txt` and bundled by `build.mjs`. These marks identify Alibaba Cloud Bailian, Moonshot and Ollama; they do not imply affiliation or trademark ownership. Monochrome marks receive a white CSS backing for visibility in both themes; SVG geometry is unchanged.

## Settings icons

`resources/openai.svg` is copied without geometry changes from the locally pinned
`@vscode/codicons` 0.0.46-43, `src/icons/openai.svg` (Microsoft, CC-BY-4.0;
https://github.com/microsoft/vscode-codicons). The complete license is retained in
`licenses/codicons.txt` and included in bundled notices. A CSS mask supplies the
current theme color. This mark identifies the custom Responses connection and
does not imply affiliation or trademark ownership.

The translation navigation uses Lucide `Languages` from `lucide-static` 0.545.0,
the same icon family and version used by the inspected local Cherry Studio UI.
Source: https://github.com/lucide-icons/lucide/blob/0.545.0/icons/languages.svg .
The SVG paths are combined into `webview/Icon.tsx` without geometry changes and
use Beacon's shared stroke styling. Its original ISC notice is retained in
`licenses/lucide-languages.txt` and bundled by `build.mjs`.

## Problem translation prompt reference

The independently authored competitive-programming translation prompt and its format-protection tests reference the ideas in immersive-translate/prompts `programming-docs.yml` and its sidecar tests at `76daffe489fa5dfc929eb4da7c6b69a82992c5cc` (https://github.com/immersive-translate/prompts). No upstream translation runtime, YAML plugin or code is bundled. The prompt preserves task meaning, code, formulas, values and document structure, and uses BeCoder's own numbered response contract. Reference checkout inspected 2026-11-28.

## BeCoder Dictionary

BeCoder Dictionary is a separate data asset. BeCoder has chosen [CC BY-SA 4.0](https://creativecommons.org/licenses/by-sa/4.0/legalcode.en) for original dictionary content, adaptations, selection, arrangement and any applicable database rights to the extent BeCoder can license them. Upstream materials retain their own terms, credits and disclaimers. This does not change the editor, lookup engine or Beacon extension code licenses.

BeCoder 2.5.4 includes `D9.2-r3` (521 headwords, 518 with competitive programming meanings). It preserves the 75 entries from `D9.1-r1` and adds 446. It uses pinned Open English Wordnet sources and specific English Wiktionary revisions, with links to contributor histories. Kaikki was used only for comparison. OI Wiki and AtCoder provided context, not redistributed articles or tasks. The D1.2 fixtures in `test/fixtures/dictionary/` keep their original provenance. Neither tests nor `dictionary-src/` are packaged.

[Source IDs](dictionary-src/sources.json) link each field to the materials used. `B` identifies BeCoder’s own writing and adaptations. `E` retains the [Open English Wordnet team’s notice](https://github.com/globalwordnet/english-wordnet/blob/31eff7383c1e4e23e795047ee6ffa5299cc21155/LICENSE.md) (CC BY 4.0) and the original [Princeton WordNet 3.1 terms](https://github.com/globalwordnet/english-wordnet/blob/31eff7383c1e4e23e795047ee6ffa5299cc21155/WNDB_License.txt). `W` credits English Wiktionary contributors by revision and history link; the [revision ledger](../../docs/beacon/review/offline-dictionary-revisions.json) records all 476 retained revisions and 36 supporting templates/modules. The mathematical sense of `constraint` also credits English Wikipedia contributors. The IPA records for `consecutive` and `transition` were removed; their meanings and the inflections of `transition` remain. `O` and `A` are references only. Each `licenseFiles` key refers to a retained text in [licenses.json](dictionary-src/licenses.json), not a path to fetch during a build.

`dictionary-src/review.json` records the project owner's batch authorization, date, version, scope and digests for the content (`general.json`, `contest.json`, `sources.json`) and license texts (`licenses.json`). It does not claim individual reviews. The compiler generates `resources/dictionary/` and adds the manifest digest, source credits, changes and deduplicated license texts to `dist/ThirdPartyNotices.txt`.

The owner approved this snapshot separately for BeCoder 2.5.0, 2.5.1, 2.5.2, 2.5.3, and 2.5.4. None of these approvals covers a standalone dictionary release. Release builds check the product version, data version and both digests. See the [credits and license texts](../../docs/beacon/review/offline-dictionary-attribution.md). [UApiPro](https://uapis.cn/docs/getting-started/privacy-policy) is a separate online service. Responses are not bundled or licensed as part of this dictionary.
