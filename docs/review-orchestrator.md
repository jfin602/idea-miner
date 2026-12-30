# Review redesign orchestrator

Use this prompt when the user asks to build the planned Review redesign.

R1–R3 are complete. For the follow-on chat work, use the [Review planning chat orchestrator](review-planning-orchestrator.md).

## Mission

Implement [Review redesign](review-redesign.md) through R1, R2, and R3 in [Review implementation stack](review-implementation-stack.md). A request to run this orchestrator authorizes the whole stack; advance through passing stages without asking for the same authorization again. Work sequentially. Complete only the active stage before advancing. The shell workflow owns behavior; Express and the browser remain adapters.

## Execution rules

1. Read repository instructions, inspect Git status, and inspect the current code for the active stage. Preserve unrelated work. If the checkout has overlapping owner edits, use a clean isolated worktree rather than resetting, stashing, or overwriting them. Keep one writer for each file.
2. Implement the smallest complete change for the active stage, including its CLI contract, GUI callers, tests, and docs. Use temporary fixture projects and a fake model endpoint. Do not use the active user project or call a live model for qualification.
3. Run focused tests for the stage, then `npm test`. Review the scoped diff for data loss, citation loss, stale IDs, invalid approvals, and legacy-project behavior. Check responsive and keyboard behavior for R2 and R3 when a browser is available; report any unverified visual gate honestly.
4. Record a short PASS, PARTIAL, or FAIL receipt: files changed, checks run and results, what was directly observed, and remaining risks. Commit only task-owned files after a PASS, using scoped staging. Stop at a material failed gate; do not promote PARTIAL to PASS.
5. After R3 passes, report the completed behavior, commit IDs, test results, and any remaining manual checks. Do not push, deploy, alter a real project, or start a live model unless the user separately asks.
