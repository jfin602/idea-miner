# Review redesign implementation stack

Execute these stages in order using [Review redesign](review-redesign.md) as the product contract. Use [Review orchestrator](review-orchestrator.md) to run the stack. Each stage is a complete, independently checked boundary.

R1–R3 are complete. The next work is [R4–R5 Review planning chat](review-planning-implementation-stack.md).

## R1 — Modules and review actions

Add module create/list/update/reorder/delete through the shell workflow and GUI API, with stable IDs and project persistence. Extend reviews for module assignment and reversible Delete/Restore; preserve immutable extraction records, legacy projects, and citation validation. Make module deletion unassign its points and keep reset semantics from the spec. Add focused CLI and storage tests with temporary projects. Gate: reopen, rename, reset, delete, restore, and manual placement work without a model.

## R2 — Review page and notice

Add the green completion notice, module cards, compact editable datapoint cards, and responsive three/two/one-column grid. Keep parsing failures and citations accessible. Put duplicate decisions in a separate review area. Wire Save, Add to module, Delete, and Restore to the R1 commands. Gate: desktop and narrow-width checks show usable controls, and keyboard actions reach every control without losing unsaved edits.

## R3 — Suggestions and document

Suggest module placement and duplicate pairs using the defined modules and current reviewed text/tags. Validate IDs, detect stale suggestions, cover cross-batch duplicate candidates, and require explicit Apply. Compile approved points under modules in user order while preserving merged citations; keep the module-free document path for existing projects. Add fake-model and document tests. Gate: the full test suite passes, cross-batch duplicates are reviewable, and fixture output contains the expected module sections and citations.
