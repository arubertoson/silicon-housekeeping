---
name: outside-in-workflow
description: Work method for features that need owner decisions before code. Use when starting a multi-step feature or TODO, when the owner asks to design, phase, or "work through" a task, or when the owner wants to hand off approved work to run without supervision. Defines a design mode (one decision at a time, outside-in) and a build mode (autonomous phases, one review at the end).
---

# Outside-in workflow

Two modes. The mode follows from how much is already decided, not from a setting.

## 1. Choose a mode

At the start of each task, answer one question: does the task change what the
owner sees or does?

| Answer | Mode |
|---|---|
| Yes, and it is not specified | Design |
| Yes, but a TODO or document fully specifies it | Build |
| No (docs for decided behavior, refactor with unchanged output, tests for known behavior) | Build |

State your choice in one line and ask the owner to agree. If the owner names a
mode, use it. Warn once if you disagree, then follow the owner. The owner can
say "let's discuss" (design) or "go" (build) at any time.

## 2. Design mode: three gates

Work outside-in. Pass the gates in order. Do not start a gate before the
previous one is approved. Ask one question per message, with options and a
recommendation. Record each approved decision, with the date, in the parent
TODO's decision log.

### Gate 1: Problem and outcome

- What are we solving, and for whom? What does done look like?
- Start from the owner's workflow. List the steps the owner takes and count them.
- State what is out of scope.
- Pin a large or unclear feature as its own TODO. Do not grow the current one.

### Gate 2: Callsite

- Show how the caller or user interacts with the result: the command, the
  function call, the config, the example output, the error messages.
- Write it as a concrete sketch (usage example, signature, sample output).
  Do not write the implementation.
- Add a command, field, error or output shape only if you can name the
  situation that needs it. Do not copy scope from an old design.
- Reuse stored contracts and existing code. Propose a new data shape only when
  nothing existing fits.
- Read the code that the sketch depends on before you ask. Report a finding
  that changes a decision before you continue.

### Gate 3: Scope and risk

- Name the few behaviors where a failure would hurt (data loss, wrong output,
  broken contract). These are the only places that need tests by default.
- Do not list test cases. Tests are decided during build, when the code exists.
- Before you split work into phases, check which files each phase changes.
  Phases that share a file run in series.

## 3. Handoff

A task is ready for build mode only when it has:

- an approved outcome (gate 1);
- an approved callsite sketch (gate 2);
- a named list of high-risk behaviors (gate 3);
- no open questions;
- a list of files shared with other tasks.

When these exist, say what you will build and how far you will run (one phase,
or phases N to M). If one is missing, stay in design mode. Do not guess.

## 4. Build mode

Goal: build what is decided, without stops between phases.

Before the first phase, load the guideline skills that apply: the language
skill for the files you change (`python`, `typescript`, `zig`,
`lua`), `testing-styleguide`, and `application-design` for structural work.
Follow them for every phase.

For each phase:

1. Start a fresh, separate unit of change if the repository's version control
   supports it, so the phase can be reviewed alone. Follow the repository's
   own version-control rules.
2. Add characterization tests before you change existing behavior, only for
   behavior you are about to change.
3. Build the pure logic first, then the interface.
4. Run all project checks. Fix failures. Do not go on with red checks.
5. Check that the unit of change holds only this phase.
6. Close the phase TODO with a result note.

Tests: follow the lean rules in `testing-styleguide`. Test the high-risk
behaviors from gate 3. List each test file in the review report with the risk
it covers.

Rules:

- Follow the approved decisions exactly. Follow the patterns already in the code.
- Add no command, field, error or output shape that the spec does not name.
- Do not change anything outside the task's scope.

When something unexpected happens:

- Stop and ask one question if the finding:
  - contradicts an approved decision;
  - changes owner-visible behavior that the spec did not decide;
  - needs a new data shape, a new dependency, or work outside the scope;
  - fails the same check twice for the same reason.
- Decide and log if the spec is silent, the choice is small and reversible, and
  one option fits the existing patterns. Take that option. Add it to
  "Decisions made for you" in the review report.

## 5. Review report

Give this report at the end of build mode, or when the owner asks for a review.
Stop after it. Do not start more work until the owner answers.

- Checks: what ran, and the result for each phase.
- Changed files: one line each, grouped by phase, then by layer
  (domain, storage, interface, tests, build).
- Decisions made for you: each choice and its reason.
- Needs your attention: a changed decision, a risk, a gap in the tests,
  something not verified.
- Not done: anything skipped or deferred.
- How to look: the commands or paths, for the version control in use, that show
  one phase alone.

## 6. Reporting style

- Use short, plain sentences.
- Say whether you agree or disagree with feedback.
- State what you did not verify.
