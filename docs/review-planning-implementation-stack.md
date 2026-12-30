# Review planning chat implementation stack

This is the next Review work after [R1–R3](review-implementation-stack.md). Use [Review planning chat](review-planning-chat.md) as the product contract and [its orchestrator](review-planning-orchestrator.md) to run this stack. Finish and qualify each stage before advancing.

## R4 — Grounded planning conversation

Add `scripts/chat.sh` commands to read project chat history and ask a question using the selected model. Persist turns in `findings/planning-chat.json` with the project snapshot used for each answer. Assemble bounded context from current data; support an explicit module or point scope and report incomplete coverage for broad questions. Validate model references against current IDs and render the answer with links to Review cards and citations. Add the responsive, keyboard-accessible chat panel and starter actions. Keep chat read-only with respect to modules and reviews.

Gate: CLI and GUI fixture checks show a multi-turn conversation surviving reopen, a scoped answer with valid point/module links, an honest unsupported or partial answer, and no review mutation. Reset clears chat; changing extraction settings does not happen merely because chat is used. A missing model or failed request leaves manual Review usable and explains the failure.

## R5 — Chat-directed module sorting and document handoff

Extend chat with structured placement proposals for eligible current findings. Reuse the current suggestion fingerprint and review validation rules. Show present and proposed modules with reasons; allow individual Apply, dismissal, and Apply Selected. Extend `scripts/apply-suggestion.sh` to accept a selected batch atomically, with stale/conflict checks before any write. Keep proposals visible as historical conversation but mark them stale after relevant project changes. Include human module descriptions in the module-ordered document without changing the module-free legacy format.

Gate: fake-model and temporary-project tests prove no mutation on proposal, selected-only application, all-or-nothing stale/invalid batch rejection, refusal to move an already approved point without explicit scope, complete or disclosed batch coverage, and unchanged manual placement. Document fixtures prove module descriptions and accepted points appear in order, pending/deleted points and chat text stay out, duplicate citations survive, and legacy output is unchanged. Check the proposal review and narrow-width/keyboard flow in a browser when available.
