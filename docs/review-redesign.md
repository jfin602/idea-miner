# Module-based Review redesign

Status: implemented through R1–R3. The current app behavior is documented in [README](../README.md) and [Architecture](architecture.md); [receipts](review-receipts.md) record qualification.

The next planned phase adds a [grounded planning chat](review-planning-chat.md) to Review.

## Goal and flow

Extraction still saves source-backed findings and the model's original tags. Review is where the person defines the modules that shape the document. A completed extraction shows a green success notice and opens Review; a stopped or failed extraction keeps a warning notice. Parsing failures remain visible for correction before their findings can be placed.

1. Create modules with a required name and description. Each module starts with an empty architecture points list. Show modules as responsive colored cards with their name, description, and assigned point count. Allow rename, reorder, and delete.
2. Show all active current findings as compact cards in a grid, defaulting to an Unassigned filter and allowing a module filter. Use up to three columns when there is room, two at medium width, and one on narrow screens. Each card stays editable after placement and shows the datapoint statement, tags, Save, Delete, and a control to add or move it to a defined module. Keep source citations behind an accessible disclosure. Remove Kind, Review, Duplicate of, and Disagreement fields from the visible card.
3. Adding a valid finding to a module is the explicit acceptance action. Its point appears in that module's list and in the document. A point can have one primary module. Moving it to Unassigned makes it pending and removes it from the document. A finding with citation issues cannot be added until corrected.
4. Delete removes a point from the working Review and document, with a confirmation and a way to restore it. Retain the original extracted finding, model response, and citations in Saved points. Redirect or remove links from other points before deleting their duplicate target.
5. After modules are defined, offer model suggestions for module placement and similar points. Use module names and descriptions plus the current statement and tags. Present suggested placements and duplicate pairs for explicit review and application; never silently change text, tags, or module assignment. Applying a placement is an explicit acceptance action; applying a duplicate suggestion alone is not. Keep manual placement available without a model. Duplicate review lives outside the compact cards. Merging similar points keeps all distinct citations and disagreement notes; deleting a duplicate does not count as a merge.
6. Build the document in module order from assigned, valid, non-deleted points. Show one canonical architecture point for an accepted duplicate group and combine its citations. Flag any previously approved point without a module before building. Existing projects with no modules keep their current tag-grouped document behavior until a module is created.

## Persistence and boundaries

- Store module definitions outside extraction settings, with stable IDs, name, description, and order. The architecture points list is derived from finding reviews; do not copy finding text into module records. Renaming a module must preserve assignments and must not invalidate extraction hashes. A reset clears findings and reviews while retaining module definitions, leaving their lists empty.
- Extend the separate human review record with a module ID. Keep original model text, tags, kind, and citations unchanged. Editing statement or tags writes a review override. Reuse the existing rejected review state for reversible Delete; Restore returns the point to pending and Unassigned. Preserve legacy JSON review and migrated SQLite behavior.
- A duplicate link must refer to a current valid finding, cannot form a cycle, and must resolve to the canonical point's module before document generation. Reject a stale or invalid model suggestion rather than guessing. For more than 40 findings, compare candidates across batches; report any findings not covered by the comparison instead of claiming global deduplication.
- Shell commands remain the workflow owner. The GUI routes call those commands. Suggestions are advisory; source support, acceptance, deletion, and module placement remain human decisions.

## Acceptance checks

- A newly created module is empty; it survives reopen, rename, and reset. Deleting it returns its points to pending and Unassigned without removing extracted data.
- Edits to statement and tags persist independently of module placement. Manual placement works when LM Studio is unavailable. Deleted points disappear from the working grid and can be restored.
- The grid shows at most three columns and collapses to two and one without clipped editors or controls. The module cards and citation disclosures work by keyboard.
- A model suggestion cannot change saved reviews until applied. Tests cover invalid IDs, stale module IDs, duplicate cycles, and a duplicate pair across the current 40-finding batch boundary.
- The generated document follows module order, excludes unassigned and deleted points, retains citations from merged duplicates, and refuses invalid citations. Existing module-free projects retain their current document output.
