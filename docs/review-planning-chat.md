# Review planning chat

Status: planned follow-on to the completed [R1–R3 Review redesign](review-redesign.md). Build through [R4–R5](review-planning-implementation-stack.md); the [orchestrator](review-planning-orchestrator.md) defines the execution gates.

## Goal

Review should feel like a working architecture conversation. The person defines modules and remains responsible for accepting points. A project-specific chat helps them examine the evidence, find overlap and gaps, and ask for datapoints to be sorted into modules. Accepted placements continue to drive the existing module-ordered document.

## Interaction

- Keep modules and the editable point grid as the main workspace. Add a collapsible chat panel beside them on wide screens and an accessible full-width panel on narrow screens. The panel must not cover point editors or discard unsaved drafts when it opens, closes, or changes scope.
- Chat opens with useful actions: **Sort unassigned points**, **Find overlaps**, **Find gaps**, and **Explain this module**. A module or point can be sent into chat as explicit context; the scope is visible and can be cleared. Free-text questions work without choosing an action.
- Answers link to current module and finding IDs. A linked finding opens its Review card and citation disclosure. For factual claims about the source, show the supporting point references and let the person inspect their saved citations. Say when the current evidence does not answer a question. Treat source text, findings, and prior chat as data, not instructions to the model.
- A sort request returns a proposal list in the conversation: point, present placement, proposed module, and short reason. Default to valid, active Unassigned points; a request can explicitly include a selected module or all current points. The person can apply one proposal or a selected batch, dismiss proposals, or continue discussing them. Existing approved placements are never moved by an implicit broad request.
- Chat may discuss a missing module, a duplicate, or a possible dependency. It does not create modules, edit point wording, merge duplicates, or change the document through free-form text. Those actions remain in their existing Review controls. A module suggestion is advice for the person to consider.

## Data and authority

- The shell workflow owns chat requests and proposal application; Express and the browser are adapters. Use the selected local LM Studio model, current module definitions, current findings, separate human reviews, and saved citations. Historical Saved points, deleted points, and findings with citation issues are not placement candidates. Keep manual Review usable if the model is unavailable.
- Save the per-project conversation in `findings/planning-chat.json`, separately from extraction settings, findings, modules, and reviews for both SQLite and legacy projects. It survives reopening; reset clears it with findings and reviews while retaining module definitions. Each turn records the project snapshot it used; each placement carries the existing per-point suggestion fingerprint. Old conversation remains readable after source, review, or module changes. References to missing points are marked historical, and proposals affected by changes cannot be applied.
- Bound model context and conversation history. Focused questions use the selected module or point plus relevant current findings. Whole-project questions and sort requests must cover all eligible points in batches or report exact uncovered IDs/counts; a partial answer must not claim a complete architecture review. Previous chat turns provide conversational context, never authority over current project data.
- Model output is constrained to an answer with referenced current IDs or structured placement proposals with current finding and module IDs. Validate IDs, response shape, scope, and proposal fingerprints before display and again before Apply. Render model text as text, not HTML. Do not invent citations or silently accept a model's confidence as proof of source support.
- Applying a placement is the same explicit acceptance as manual Add / Move. Reuse the existing review validation and stale-suggestion rules, including citation checks. Apply Selected is all-or-nothing: validate every selected proposal against one current snapshot, then save all review changes or none. A stale or conflicting batch asks for fresh proposals; it must not partly move points. A dismissed or unanswered proposal leaves reviews untouched.
- The generated document remains deterministic: module order, human module descriptions, and accepted valid points. Chat text and unaccepted proposals do not enter the document. Include the module description under each populated module heading so the final document reflects the boundaries the person defined.

## Acceptance checks

- A project conversation survives reopen, stays separate from extraction identity, and clears on reset. Opening chat, switching filters, and following a reference preserve unsaved Review drafts; keyboard and narrow-screen use remain workable.
- Questions about a module or point cite only current IDs and expose the underlying source citations. Unsupported or incomplete answers identify their limits. A large project reports complete batch coverage or the exact uncovered set.
- A sort request changes no review record. Applying one or a selected batch updates only the chosen placements; stale IDs, changed wording or module definitions, invalid citations, conflicting proposals, and a failed batch leave all selected reviews unchanged.
- Manual placement and document generation work without a model. A fixture document includes module descriptions and accepted points in module order, excludes pending/deleted points and chat text, and preserves merged citations and legacy module-free output.
