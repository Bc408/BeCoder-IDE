# Real Corpus Translation Fixes Implementation Plan

> **For agentic workers:** Use executing-plans and test-driven-development. Implementation is explicitly authorized by the project owner after the real-corpus report; no additional approval or Git action is required.

**Goal:** Accept natural Chinese reordering without weakening immutable content or container ownership, and make one explicit recovery useful.

**Architecture:** Retain native ticket/cache ownership and Beacon task isolation. Protect immutable atoms by identity and count; validate paired inline containers and fixed boundaries separately. Host-owned block structure never moves. Recoverable content errors collect sibling results; fatal errors and user cancellation abort promptly.

**Spec:** Owner-approved unified scheme in `tmp/translation-real-corpus/report.md` (2026-11-29 baseline: 40 unique tasks, 112 calls). This plan implements that report, which is retained locally as evidence. Current source facts remain in Beacon architecture/status.

## Constraints and boundaries

- Preserve previous worktree changes, especially CPH layout and Beacon icon edits. Work in the existing checkout because the approved current implementation and corpus depend on its uncommitted state.
- No changes to user programs, site/session acquisition, provider selection, secret storage, partial publication, standard chat, dependencies, Setup or Git.
- Keep task deadline 180s including user wait, provider timeouts, concurrency2, one explicit recovery, snapshot validation and cancellation.
- Real-model verification is authorized as direct validation of this implementation: at most180 additional generation requests in separate candidate directories, public statements only, credentials in memory, stop for auth/quota/rate-limit. Preserve baseline112calls separately. The original160 engineering cap was revised to180 after v2's42calls exposed the English word-hyphen false rejection; this allows three complete final40case rounds without discarding the failed candidate evidence.
- Target at least95% first technical acceptance and complete acquired corpus after one explicit correction. Report actual outcomes even if below target; technical acceptance never certifies semantics.

## Review focus

- Identical display values must retain distinct IDs; cross-container atom movement still fails.
- HTML or Markdown paired containers can move whole, but cannot cross, steal a protected child or cross source hard breaks.
- Signed, decimal and exponent numbers cannot be mutated, concatenated or extended.
- Mixed inline/block lists retain complete inline runs; no overlapping source replacements.
- Fatal sibling errors, cancellation, settings changes and deadlines must not wait for content correction or publish a partial result.

### Task1: Content contract and segmentation

Files: `translationContent.ts`, `translationContent.test.ts`, `translationPrompts.ts`.

- [ ] Add RED regressions from Ice Baby arrays/length/index ordering, ABC460B code/var ordering, ABC473E movable emphasis, and CF2237A mixed list content.
- [ ] Split protected gaps into typed atoms, paired delimiters and fixed boundaries; retain source positions and exact bytes.
- [ ] Validate exactly-once identity, pair nesting, parent ownership and fixed boundary zones, then permit legal same-owner reordering.
- [ ] Compare document block topology independently of legal inline child order; keep escaping and missing-prose checks.
- [ ] Keep numeric sign/decimal/exponent adjacency protection while removing incidental numeric sequence order.
- [ ] Add negative tests for cross-part/container/line movement, unknown/duplicate/missing IDs, crossed pairs and numeric mutations; run existing suites.

### Task2: Recovery and concurrency

Files: `translation.ts`, `translation.test.ts` (delegated exclusive ownership).

Interface: `TranslationRepair { previous: string; failures: readonly TranslationFailureDetail[] }`; optional third parameter to `translationPayload(batch,source,repair)`.

- [ ] RED: short recoverable content failure waits for sibling and next batches, retains their verified results; fatal error still aborts.
- [ ] Send structured local error details and prior failed response only for pending parts on the one explicit retry; obey actual input/context limits.
- [ ] Keep original stop/cancel/deadline/model snapshot and atomic completion behavior.
- [ ] Run focused tests from isolated scratch bundles to avoid shared dist build races.

### Task3: Real output and service verification

- [ ] Rebuild candidate test harness separately; preserve source documents and baseline evidence.
- [ ] Offline actual-response replay checks legal reorder and damaged-content counterexamples.
- [ ] Three full40case runs within180additionalrequestcap, one simulated explicit recovery maximum per task, no provider auto retry. Record provider/validator/semantic outcomes separately.
- [ ] Inspect changed/failing translations, including ABC485B condition ownership and ABC458E absolute difference. Avoid task-specific hardcoded translation substitutions.

### Task4: Review, source checks and delivery

- [ ] Update current docs to describe the final protocol and evidence, with actual limitations.
- [ ] Primary read-only review plus fresh independent read-only review; fix concrete findings and revalidate.
- [ ] Final Beacon typecheck/build/full tests/lint, OJ compatibility tests/types, client typecheck, OI compilation, relevant layers/render checks.
- [ ] Build Windows stage with300s external timeout after all required checks pass. Stop with artifact and evidence; GUI acceptance remains separate.

## Validation ledger

Full commands, preflight and results are maintained under `tmp/translation-real-corpus/implementation-validation/`. Baseline failures in scratch acquisition/packaging are research orchestration evidence; do not relabel them as product-source failures.
