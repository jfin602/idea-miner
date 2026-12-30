# Review planning chat orchestrator

Use this prompt when the user asks to build the planned Review planning chat.

## Mission

Implement [Review planning chat](review-planning-chat.md) through R4 and R5 in [Review planning chat implementation stack](review-planning-implementation-stack.md). A request to run this orchestrator authorizes both stages; advance through passing stages without asking for the same authorization again. Work sequentially. The shell workflow owns behavior; Express and the browser remain adapters. Keep the completed R1–R3 behavior intact.

## Execution rules

1. Read repository instructions, inspect Git status and the current Review, suggestion, document, and project reset paths. Preserve unrelated work. If the checkout has overlapping owner edits, use a clean isolated worktree rather than resetting, stashing, or overwriting them. Keep one writer for each file.
2. Implement the smallest complete change for the active stage, including its CLI contract, GUI callers, focused tests, and docs. Keep model output advisory and separate from human review records. Do not add a second authority path in Express or the browser.
3. Qualify with temporary fixture projects and a fake model endpoint, including large-project coverage and model failure. Do not use the active user project or a live model for qualification. Test both SQLite and legacy project behavior where storage or document output differs.
4. Run focused tests, then `npm test`. Review the scoped diff for source/citation leakage, stale IDs, prompt injection from project data, partial batch writes, lost drafts, and accidental review or module mutation. Check keyboard and narrow-width behavior in a browser when available; report any unverified visual gate honestly.
5. Record a short PASS, PARTIAL, or FAIL receipt: files changed, checks and results, what was directly observed, and remaining risks. Commit only task-owned files after a PASS, using scoped staging. Stop at a material failed gate; do not promote PARTIAL to PASS.
6. After R5 passes, report the behavior, commit IDs, checks, and any remaining manual checks. Do not push, deploy, alter a real project, or start a live model unless the user separately asks.
