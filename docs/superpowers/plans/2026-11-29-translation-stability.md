# Translation Stability Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox syntax for tracking.

**Goal:** Reduce translation format failures and allow one user-triggered recovery of failed parts without publishing partial output.

**Architecture:** Keep existing extension and native ownership. Validate parts before whole-document application; retain verified parts only within the active call. A private command resolves a pending user-retry decision; no durable recovery store.

**Tech Stack:** Existing TypeScript, AI SDK, React Webview, Node tests and Windows Gulp build.

**Spec:** [approved design](../specs/2026-11-29-translation-stability-design.md).

## Global Constraints

- Retain original statements, protected values, atomic publication and cancellation.
- Concurrency 2; response 30s, idle 20s, task 180s including user wait; one manual recovery maximum.
- No automatic model retry, provider fallback, dependency install, Git operation or Setup build.
- Preserve existing CPH layout and Beacon icon worktree edits.

## Review Focus

- Fenced malformed/truncated JSON must still fail; no bracket repair.
- Blank response with stop and complete response without stop need distinct diagnostics.
- Missing prose cannot pass because protected markers survive; symbol-only source remains valid.
- Cancellation during manual wait must release listeners and prevent a late retry.
- Retried subsets must preserve original source identity, model snapshot, protected ownership and full final validation.

### Task 1: Format and content validation

Files: translationContent.ts, translation.ts, translationPrompts.ts; tests in existing translationContent.test.ts and translation.test.ts.

Interfaces: typed validation errors with enum-only details; per-part validation reusable by orchestration; parser returns existing TranslationBatchResult.

- [x] Add failing tests for fenced JSON, multiline ordinary prose, missing prose and structured validation diagnostics.
- [x] Run owning typecheck/build and focused tests; record expected failures.
- [x] Implement exact-wrapper parsing, scoped newline normalization, per-part validation and safe error diagnostics; keep numeric/order/AST protections.
- [x] Rerun focused suites; record results.

### Task 2: Provider request contract

Files: provider.ts and existing translation.test.ts.

Interfaces: request diagnostics add finishReason, maxOutputTokens and output mode; task-only model wrapper sets responseFormat for confirmed official DeepSeek endpoint.

- [x] Capture SDK requests in failing tests; official JSON format and unknown endpoint omission; separate length/empty/unknown finishes.
- [x] Implement capability-scoped JSON and supported translation-only sampling; record usage before rejection.
- [x] Run provider and ordinary chat regressions.

### Task 3: User-triggered recovery and UI

Files: translation.ts, Beacon extension.ts; OJ extension.ts, views/model.ts, views/webview.ts, views/problemPanel.ts, webview/luogu/problem.tsx; shared statement typings and localization.

Interfaces: TranslationOptions.retry(signal): Promise<boolean>; progress phase retry; private retry command targets the active ticket; ProblemActions.retryTranslation(ref,target) handles validated page actions.

- [x] Add failing tests for retained validated parts, no request before user decision, once-only recovery, cancellation and error-scoped UI actions.
- [x] Implement per-round sibling abort, retain valid parts and regenerate only failed subsets after user action. Recheck selected connection before reuse.
- [x] Add retry action and waiting state; hide spinner while awaiting decision; synchronize localization.
- [x] Run both extension tests and production render checks.

### Task 4: Review, validation and staged delivery

- [x] Update current README, architecture and status facts with explicit evidence boundaries.
- [x] Preflight and freeze commands in the local validation workspace; retain failures with classification.
- [x] Run final two-extension tests/types/builds, lint, render, client and unified OI checks.
- [x] Perform primary read-only review and one fresh read-only agent review; close concrete findings and rerun affected checks.
- [ ] Build Windows stage once after required checks pass; stop and hand artifact to owner.

Execution authorization: user explicitly said 允许自行推进 after reading the research and recommendation. Implement inline without another approval checkpoint. Git remains outside scope.
