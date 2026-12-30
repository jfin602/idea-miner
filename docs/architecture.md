# Architecture

The [module-based Review redesign](review-redesign.md) was implemented through [R1–R3](review-implementation-stack.md); [receipts](review-receipts.md) record each gate.

The next planned boundary is [Review planning chat](review-planning-chat.md), implemented in [R4–R5](review-planning-implementation-stack.md). Chat will discuss current source-backed points and propose module placements; accepted changes will still pass through the shell-owned review workflow.

The executable contract is the set of `scripts/*.sh` commands. Express does not implement extraction or review itself; its routes call those commands and return their JSON or live console output. `scripts/engine.mjs` supplies the shared Node code behind the shell entry points, while `public/core.mjs` contains the pure excerpt, validation, and document functions. This keeps the workflow usable without a browser.

| Stage | Owner | Output |
| --- | --- | --- |
| Project lifecycle | `project.sh` | New project directory, manifest, `raw/`, and `findings/` |
| Source adapter | `sources.sh` and `engine.mjs` | Nested `.md` files with stable source-relative paths and line numbers |
| Excerpt planner | `public/core.mjs` | Line-bounded ranges with preceding context lines clearly marked |
| Prompt and model runner | `default-prompt.txt`, `models.sh`, `extract.sh`, `engine.mjs` | Selected LM Studio model response per excerpt |
| Result validator | `public/core.mjs` | Structured findings and citation issues |
| Review | `findings.sh`, `review.sh`, `modules.sh`, `suggest.sh`, `apply-suggestion.sh` | Separate human decisions, module definitions, and optional model suggestions |
| Pool compiler | `document.sh`, `public/core.mjs` | Markdown technical document from reviewed findings |
| GUI | `server.js`, Pug, browser JavaScript | Project selection, settings, progress, review controls, and saved-point cards |

## Project and resume records

`idea-miner.json` holds a project ID and extraction settings. New projects use `findings/idea-miner.sqlite`. Each excerpt row holds a source-relative path, source SHA-256, settings hash, assigned and context line boundaries, status, error, raw response, optional corrected response, validation issues, and settings snapshot. Each complete normalized finding is a JSON document keyed by stable finding ID and excerpt ID, with a rank for ordering. The excerpt ID depends on source path and hash, settings hash, and range. A completed result is reused only when all still match. Failed requests are retried on the next run; malformed replies remain saved as failures until manually corrected. Size-related rejections save a `split` record and proceed through smaller child ranges. Each completed child is independently resumable.

The separate `reviews` table stores human text, tags, kind, approval, duplicate target, and disagreement note by finding ID. Revalidating an excerpt cannot overwrite these reviews. `document.sh` compiles approved, structurally valid findings, merges marked duplicates while retaining their citations, and keeps disagreement notes visible. It does not invent connecting prose.

Module definitions are stored in `findings/modules.json`, outside extraction settings, and referenced by stable ID in the separate review record. Module names and order never change extraction hashes. Deleting a module clears its review assignments and returns affected points to pending; reset keeps definitions and clears reviews.

## SQLite storage and migration

The CLI scripts remain the workflow owner; Express continues to call them. `idea-miner.json`, `raw/`, and generated `findings/technical-document.md` remain files. SQLite is the authoritative storage for new and migrated projects.

Extraction sends one model request per planned excerpt. The CLI prints an excerpt header before its model response and a save or reuse marker afterward. The GUI receives file start/complete and excerpt plan/start/split/complete events for its three bars: files, excerpts, and saved points. Model processing/generating events follow the first streamed text boundary. Periodic live speed events estimate tokens from text length; the final average uses reported completion tokens over total request time when usage is available. Streaming model responses can appear before the excerpt finishes; a nonstreaming endpoint still returns its reply when the request completes.

`saved-points.sh` reads all stored findings for the project's active storage format. The GUI presents one card per point, including historical findings that current extraction filters exclude. Cards show reviewed wording when available, citations, review status, and stable IDs; they do not mutate records. The working Review page filters active points by module, keeps deleted points available for restore, and puts duplicate decisions outside the compact point grid.

- Excerpts and their findings commit in one transaction. Each review commits atomically. Primary keys support ID reads; indexes support current-settings excerpt reads and ordered findings per excerpt.
- Saved raw responses are revalidated on reads with the current citation rules. The existing resume and current-source/current-settings filters still apply.
- Every invalid excerpt appears in the Review failure list, even if some findings parsed. Resume keeps its original response instead of replacing it. `correct.sh` saves a validated corrected response alongside the original and updates normalized findings; it never calls the model. The GUI provides the same correction action. Legacy JSON records can hold the same optional corrected response before migration.
- `scripts/project.sh migrate <project-dir>` imports existing `findings/excerpts/*.json` and `findings/review.json` without calling the model. It checks imported IDs and counts in a temporary database before marking the format and renaming it into place. Migration is idempotent and leaves the original files in place. Extraction and review locks prevent migration from missing an active write.
- Projects without a marked database continue using legacy JSON files. After migration, the marked database is authoritative. The shell inputs, JSON outputs, GUI behavior, grouping suggestions, and generated Markdown document are unchanged. New projects use a compact extraction prompt; saved JSON responses and older project prompts remain supported.

Use temporary project fixtures to verify creation, extraction, resume, invalid output, review, suggestions, document generation, and legacy migration. Do not use the active test project or a live model for migration tests.

## Validation and trust

- The model sees only the current numbered excerpt plus a few preceding context lines; citations must fall inside the assigned range.
- A citation must name the actual `raw/...md` source path. Speaker labels follow exact `## User`, `## Assistant`, `## System`, `## Developer`, and `## Tool` headings; other text is labeled `Source`.
- Shape, path, line, speaker, and point-limit checks are automatic. Semantic support and conflicts need human review.
- The model's kind is preserved as `decision`, `proposal`, or `general idea` until a reviewer changes it. Module and duplicate suggestions require explicit Apply. The apply command checks a fingerprint of the relevant reviewed findings and module definitions before writing the separate review record; duplicate application alone leaves approval unchanged.
- Local source text and model output are treated as data. The app binds to loopback, and model selection is checked against LM Studio's returned list before extraction.

## Configurable and future boundaries

The focus paragraph, prompt template, selected model, excerpt size, and point limit are stored per project. Reasoning limits are set in LM Studio's model settings. The model response reports actual token usage when LM Studio supplies it. Older project files may contain a `reasoningTokens` key; it is ignored and removed the next time settings are saved. Excerpts saved under the old Medium or High setting remain in history but are not reused under the simplified settings identity. LM Studio, direct Markdown input, and the current speaker headings are initial choices. A future source adapter can normalize LM Studio conversation JSON or Pi transcripts into Markdown before the same excerpt pipeline runs. Module suggestions compare every pair of batches when more than 40 findings are present and report incomplete coverage if a comparison fails.

## Compact extraction output

New projects request a line-oriented response for each extracted finding:

```text
P|12-14,18|Architecture,Provenance|Keep exact source references.
D|25-27|Workflow|Save each completed excerpt before continuing.
```

Each line has `kind|cited lines|tags|statement`. `D`, `P`, and `I` mean decision, proposal, and general idea; `NONE` means no findings. The extractor already knows the single source path and the speaker at each cited line, so the model need not repeat them. Finding order remains rank. Split only at the first three separators so a statement may contain `|`.

The parser accepts surrounding whitespace, optional `L` prefixes on line numbers, bullets, and an enclosing code fence. It reports malformed lines as saved failures rather than silently dropping them. The existing point limit, assigned-range and speaker checks, and human review still apply. Raw replies and normalized findings are stored together in SQLite for new projects. Existing JSON replies remain readable and revalidatable. Suggestions and CLI/GUI transport still use JSON.

The compact form is intended to reduce generated tokens; its speed and finding quality have not been measured on a live model. A comparison should use the same representative excerpts and measure output tokens, elapsed generation time, valid findings, citation errors, and retries. Shorter output alone cannot fix a model-call timeout before any response arrives.
