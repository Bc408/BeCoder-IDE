---
name: develop-becoder
description: Repository-local workflow for planning, implementing, reviewing, validating, building, accepting, archiving, and handing off BeCoder work. Use whenever working in the BeCoder repository, including continuing a stage, inspecting requirements, changing code or documentation, running checks, building or packaging, reviewing a change, preparing project-owner acceptance, archiving a feature, or transferring work to a new conversation.
---

# Develop BeCoder

Use the repository's authoritative documents and the project owner's latest requirements to reconstruct product context before acting. Keep this skill procedural: never substitute its text for current BeCoder product truth.

## Orient

1. Locate the repository root containing `AGENTS.md`.
2. Read `AGENTS.md` completely.
3. Read `VISION.md` completely.
4. Inspect the current branch, baseline, worktree, and relevant source before relying on a recorded snapshot.

After changing the documentation architecture, run `scripts/validate-project-docs.ps1` from this skill and perform a semantic read-only review. The script checks structure only.


## Prove Understanding

Before proposing or starting implementation for a new stage or nontrivial task, report:

- product understanding;
- relevant ownership boundaries;
- current repository and stage facts;
- requested change and its owner;
- explicitly protected or out-of-scope behavior;
- validation and project-owner acceptance boundary.

Base every item on current documents and repository evidence. If current sources of truth conflict, stop before implementation and present the conflict to the project owner.

Direct implementation authorization does not waive this understanding proof.

## Classify Authorization

Treat requests according to their actual scope:

- **Explain, inspect, review, diagnose, or plan**: perform read-only work and report evidence. Do not implement.
- **Change or build**: implement only the requested scope and its direct verification.
- **Build only**: do not clean, rewrite dependencies, alter environment, launch GUI acceptance, commit, or push.
- **Archive or back up**: require explicit project-owner acceptance and explicit Git authorization.

A roadmap, stage name, or request for a proposal is not implementation authorization. The project owner's latest explicit decision overrides an older plan.

## Plan Before Editing

For substantial work, define:

1. user-visible behavior;
2. owning modules and data/process authorities;
3. required retained behavior;
4. explicit forbidden behavior;
5. cancellation, concurrency, failure, restart, and cleanup boundaries;
6. localization, build, package, and license impact;
7. focused tests and broader regression gates;
8. project-owner runtime acceptance;
9. out-of-scope follow-up.

Wait for plan approval unless the user directly requested implementation.

## Inspect by Dependency Graph

Read beyond the visible entry point. Follow UI and command registration, services and state machines, process/IPC ownership, extension contributions, settings and context keys, localization, build entries, package manifests, tests, and verifiers.

Classify removal by actual consumers and product paths. Do not delete by keyword or because a generic component was once called by a removed feature. Preserve user project assets and unrelated worktree changes.

## Implement Narrowly

- Follow existing repository patterns and focused ownership boundaries.
- Keep unrelated refactors and metadata churn out of scope.
- Preserve user changes in a dirty worktree.
- Do not edit generated output or dependency directories directly.
- Do not modify system VS Code, user environment variables, external references, or project assets.
- Keep visible English and Simplified-Chinese surfaces synchronized unless the project owner's current requirement deliberately fixes protocol text in one language.
- Maintain bundled-component provenance, licenses, notices, and corresponding-source records when affected.
- Update the current user-facing or workflow documentation when implementation changes facts documented there; do not recreate deleted historical stage systems or rewrite archives to hide historical facts.
- Before adding a file, inspect at least two nearby files in the same ownership area for the local copyright header, import style, naming, and test conventions.
- When changing path ownership, installation, publication, deletion, replacement, recovery, or race-sensitive filesystem behavior, read [references/filesystem-safety-review.md](references/filesystem-safety-review.md) before editing and again before review.

## Preflight Validation

Before formal validation, read [references/validation-protocol.md](references/validation-protocol.md) and complete its command-discovery and preflight phases.

- Resolve commands from repository-owned scripts and real tool entry points rather than memory or guessed dependency paths.
- Confirm required modules, configuration files, and every content input exist.
- Distinguish deleted paths from content-bearing changed files.
- Check nontrivial PowerShell parsing, interpolation, quoting, encoding, and Windows paths before using the command as a formal check.
- Freeze the planned command list and maintain a validation ledger throughout execution.

An invocation, dependency, shell, or input-enumeration failure is an orchestration failure, not evidence about source correctness. Record it accurately, diagnose it at the correct layer, and correct the command or environment within the authorized scope before rerunning. Do not silently substitute another command or count the failed invocation as a completed check.

## Validate in Layers

Run the smallest owning checks first and broaden in proportion to risk. Follow exact commands, timeouts, and recovery rules in `AGENTS.md`.

Typical order:

1. focused module tests and type checks;
2. extension production bundle or owning build check;
3. boundary, manifest, localization, and package-policy tests;
4. client typecheck;
5. bundled OI extension compilation;
6. relevant layering, lint, precommit, parser, and diff checks;
7. staged Windows application build;
8. direct package verification;
9. Setup build;
10. direct Setup verification.

Treat a nonzero exit or external timeout as a failed attempt. Record its evidence, diagnose and repair it within the authorized scope, rerun the affected check, and do not continue to packaging while any required source check remains red. Never use `pnpm run compile` as TypeScript validation.

After a source fix, rerun the smallest checks invalidated by that fix. Before declaring source validation complete, rerun the final required matrix so its evidence corresponds to the final worktree rather than an earlier intermediate state.

## Run the Review Loop

Use sub-agents when independent investigation, implementation, or review will improve correctness or speed. Coordinate shared-worktree edits so that only one agent writes a given ownership area at a time. The primary agent also performs a separate read-only review pass covering requirement completeness, logic, edge cases, ordinary-feature regressions, code quality, tests, localization, build/package boundaries, and actual runtime evidence.

Review agents are read-only unless the task explicitly assigns them an implementation slice. Fix concrete findings, then re-review and revalidate the affected area until no blocking finding remains or the blocker is explicitly documented.

Do not describe a primary-agent review as independent agent approval, and do not describe an earlier focused review as approval of later closeout changes.

## Separate Build From Acceptance

Keep these facts distinct:

- source validation does not prove package contents;
- a staged build does not prove Setup behavior;
- Setup verification does not prove GUI/runtime behavior;
- an old artifact does not validate newer source;
- agent-run checks do not replace project-owner acceptance unless explicitly requested.

After authorized source, package, and Setup verification, stop and hand the artifact and exact check results to the project owner. Do not launch or claim runtime acceptance without authorization.

After the specifically requested build succeeds, stop by default. Do not automatically run another verifier, build Setup, launch the product, review, update documentation, inspect additional state, clean files, or perform Git operations unless the same project-owner request explicitly authorizes those follow-up actions.

## Archive and Back Up

Archive only after project-owner acceptance.

1. Confirm current project documentation does not contradict the accepted behavior.
2. Re-read the documentation for contradictions.
3. Commit and push only after explicit authorization.

For a plain cloud backup, create only the scoped commit and requested branch push. Do not add a PR, release, or unrelated publishing workflow.

## Publish a Release

Treat the `Release BeCoder Setup` GitHub Actions workflow as an optional, manually dispatched release path. It is not a default consequence of updating `main`, creating a tag, or publishing a Release.

- Do not add a `main` push or tag push trigger to the release workflow.
- Run the cloud release workflow only when the project owner explicitly authorizes all three actions: publish the accepted changes to `main`, publish a Release, and rebuild and verify the executable project closure on a clean cloud Windows runner. Do not infer the third authorization from general release or validation language.
- When the project owner authorizes `main` and Release publication without the cloud-build authorization, publish the locally built and verified Setup directly. Do not dispatch the cloud release workflow.
- Use only stable `vX.Y.Z` release tags. Do not create alpha, beta, nightly, or legacy `Release-v*` tags unless the project owner establishes a new policy.
- For the cloud path, dispatch the workflow with the exact version and full accepted `main` commit. The workflow creates the tag and Release only after its source, package, and Setup checks pass.
- For every authorized Release path, complete the release end to end: write a detailed user-facing release statement organized by applicable Conventional Commit categories, create the tag and Release, upload Setup, and verify the final remote state. Do not stop for a separate wording approval unless the project owner explicitly requests that checkpoint; the project owner may fine-tune the published wording afterward.
- A failed workflow attempt is not a published release. Diagnose and fix the failure within the existing cloud-release authorization, rerun the affected workflow, and report earlier failed attempts separately from the successful final run.

## Hand Off

Before transferring to a new conversation:

- remove only explicitly authorized, unquestionably generated junk;
- preserve dependencies, release assets, user changes, and current artifacts unless told otherwise;
- distinguish implementation evidence, current candidate evidence, and project-owner acceptance;
- report any unresolved contradiction rather than asking the next agent to guess.
