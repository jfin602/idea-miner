# Idea Miner

Idea Miner extracts source-backed ideas from Markdown files, then helps a person validate, categorize, and merge them into a technical document. **The shell scripts own the workflow.** Express and Pug provide a local GUI over those same commands. The dark interface follows Kisrig's `checklist.html` design.

The module-based Review flow is specified in [Review redesign](docs/review-redesign.md). Its [implementation stack](docs/review-implementation-stack.md) and [orchestrator](docs/review-orchestrator.md) record the build boundaries.

The next planned phase adds a source-grounded Review chat for architecture questions and explicitly applied module sorting. See the [planning chat spec](docs/review-planning-chat.md), [R4–R5 stack](docs/review-planning-implementation-stack.md), and [orchestrator](docs/review-planning-orchestrator.md).

## Requirements and start

- Node.js 24 or newer, Bash, `flock`, `jq`, and `curl` for the CLI.
- LM Studio's local OpenAI-compatible server for extraction and grouping suggestions.
- `zenity` and a desktop session for the GUI's native directory picker. The CLI does not need them.

```sh
npm install
npm start
```

Open <http://127.0.0.1:3000>. The server listens on loopback. Set `PORT` for another port or `LM_STUDIO_URL` to change the model endpoint (default: `http://127.0.0.1:1234/v1`). `npm test` runs core and CLI checks.

## Command line workflow

All commands run from this repository. A project is always created as a **new** directory under an existing parent; creation fails if the name already exists.

```sh
scripts/project.sh create /path/to/parent my-project
scripts/project.sh inspect /path/to/parent/my-project
scripts/models.sh
scripts/sources.sh /path/to/parent/my-project
```

Place `.md` files in `my-project/raw/`, including subfolders if useful. Edit the project's configuration with `scripts/project.sh settings <project-dir>` and a JSON object on standard input. The object needs `focus`, `prompt`, `model`, `chunkSize`, and `pointLimit`; the prompt must contain `{{focus}}`. Set any reasoning limit directly in LM Studio's model settings before extraction. The default prompt is copied from `scripts/default-prompt.txt` when the project is created. The GUI provides a form for these settings and a model selector populated by `scripts/models.sh`.

For example, after checking `scripts/models.sh` for the model ID:

```sh
jq '.config | .focus = "Useful architecture details" | .model = "MODEL_ID"' /path/to/parent/my-project/idea-miner.json | scripts/project.sh settings /path/to/parent/my-project
```

```sh
scripts/extract.sh /path/to/parent/my-project
scripts/findings.sh /path/to/parent/my-project
scripts/saved-points.sh /path/to/parent/my-project
```

Extraction walks source files one excerpt at a time. The console marks each excerpt's source and line range, streams its model output when available, and reports when that excerpt is saved or reused before moving on. New projects ask the model for compact `kind|lines|tags|statement` records; `NONE` means no findings. The parser still accepts JSON replies from older project prompts and saved records. Rerun `extract.sh` to resume completed excerpts. Parsing failures are saved for manual correction and are not overwritten on resume; rejected oversized excerpts are split into smaller ranges.

The model request waits up to 20 minutes by default. Set `LM_STUDIO_TIMEOUT_MS` if a selected local model needs a different deadline. A timeout saves an error record and pauses extraction at that file; rerunning retries it without repeating completed excerpts. Set the reasoning limit in LM Studio's model settings; the app does not send a reasoning budget. The total output limit remains 4,096 tokens. After each response, the console shows LM Studio's reported input, generated, and reasoning tokens when available. Extraction streams model text when the model server supports streaming; nonstreaming replies still work. An empty reply reports the finish reason and token counts when available.

`findings.sh` prints JSON with current findings, validation issues, saved reviews, and cited source lines. `saved-points.sh` prints JSON for every stored architecture point, including historical findings from earlier source versions or settings. It does not call the model or change reviews. To save a review, pass one JSON object to standard input:

Current point order is saved separately in `findings/point-order.json`. To reorder through the CLI, pass `{"ids":["FINDING_ID",...]}` with every current finding ID exactly once to `scripts/point-order.sh <project-dir>`. New findings appear after saved IDs; reset clears the order.

Modules have stable IDs and live in `findings/modules.json`, separate from extraction settings. Use `scripts/modules.sh list <project-dir>` to read them, or `create`, `update`, `reorder`, and `delete` with a JSON object on standard input. Create and update require `name` and `description`; update and delete require `id`; reorder requires `{"ids":["MODULE_ID",...]}` containing each current ID once. Deleting a module returns its points to pending and Unassigned. Reset retains modules.

```sh
printf '%s\n' '{"id":"FINDING_ID","statement":"Reviewed text","tags":"Architecture, Provenance","kind":"proposal","status":"approved","duplicateOf":"","conflictNote":""}' | scripts/review.sh /path/to/parent/my-project
scripts/suggest.sh /path/to/parent/my-project
scripts/document.sh /path/to/parent/my-project
```

For a project with modules, pass `"moduleId":"MODULE_ID"` with an approved review. A review with `"status":"rejected"` deletes a point from working Review; restoring it uses `"status":"pending","moduleId":""`. The extracted finding and citations remain saved. Existing projects without modules can still approve findings without a module.

With modules defined, `suggest.sh` asks the selected model for module placements and duplicate pairs based on current reviewed wording and tags. Its JSON includes a fingerprint for each suggestion and comparison coverage; no review changes until one suggestion is passed to `scripts/apply-suggestion.sh <project-dir>` on standard input. Applying a placement accepts the point into that module. Applying a duplicate pair only saves the link and disagreement note. Stale findings, changed reviews, deleted modules, and invalid duplicate links are rejected. For more than 40 points, the command compares batches and reports IDs with incomplete comparison coverage. Module-free projects keep the earlier category suggestion format. `document.sh` writes `findings/technical-document.md` from valid accepted points in module order, combining citations for approved duplicate groups. It refuses approved points without a current module or with invalid citations. Projects with no modules keep the existing tag-grouped document output.

The Review screen shows responsive module cards and a tightly packed, uneven three, two, or one-column point grid with full-height statement fields. The default filter shows Unassigned points; each module has its own filter. Drag a point's borderless six-square grip to move the whole card onto another card, or focus it and use an arrow key. The change animates and persists across reopening; hidden points keep their relative positions. Save changes wording and tags without changing placement. Add / Move accepts a valid point into a module; moving it to Unassigned returns it to pending. Delete asks for confirmation and removes the point from working Review; Restore brings it back to Unassigned. Citations open in a keyboard-accessible disclosure, and duplicate decisions have a separate area. Parsing failures appear above the grid, including replies with some partially parsed findings. A correction must pass the same citation and point-limit checks; the original reply remains stored. The CLI equivalent is:

```sh
printf '%s\n' '{"id":"EXCERPT_ID","response":"P|2|Architecture|Corrected point."}' | scripts/correct.sh /path/to/parent/my-project
```

## GUI workflow

The app opens in Project Select mode. Browse chooses an existing Idea Miner project; Create asks for a name, then uses the native picker to choose its parent. Project creation finishes before the workspace opens. The workspace shows the full project and `raw/` paths, with a button to open `raw/` in the file explorer. Add a nonempty `.md` file and click **Refresh files** to enable extraction. Recent project paths are stored in the app's local `data/recent-projects.json`. **Reset project** in the workspace asks for confirmation, then clears saved excerpts, findings, reviews, and the generated document while retaining modules, settings, and everything in `raw/`. **Delete project** on the select page asks you to choose a folder and confirm its full path, then removes that entire project directory, including `raw/` and settings, and removes it from recent projects. Both actions refuse to run during active extraction or saved review work. The GUI calls the scripts for project creation, model listing, source scanning, extraction, review, suggestions, and document generation. A completed extraction opens Review with a green notice; a stopped or failed run keeps a warning notice. The extraction view shows model output as the scripts run, with a color key for point types, citations, and tags, white point statements, and spacing between excerpts. Above the progress bars, model status moves through **Processing**, **Reasoning** when LM Studio streams a reasoning delta, and **Generating** when answer text starts streaming. The active stage has a spinning circle. Live tokens/s is a rough estimate from streamed reasoning and answer characters (four characters per token); its color runs from red at 0 through yellow at 15 to green at 30 or more. After a response, the displayed average uses LM Studio's reported completion tokens divided by the whole request time, including processing. Without reported usage, the estimate remains. The bars count completed files, completed excerpts, then saved data points. The excerpt total grows when another source is planned or an excerpt must split; the point total grows as the model produces data points. The **Saved points** view shows all stored findings as searchable cards with review status, citations, and current or historical state.

## Project files

```text
my-project/
  idea-miner.json           # project identity and extraction settings
  raw/                      # Markdown sources, including nested folders
  findings/
    idea-miner.sqlite       # excerpts, normalized findings, and human reviews
    modules.json            # stable module definitions and order, when created
    point-order.json        # current point order, when changed
    technical-document.md   # generated from approved findings
```

The database stores source and settings hashes, line boundaries, raw model responses, optional manual corrections, status, errors, and settings snapshots for each excerpt. Each normalized finding is stored as JSON under its stable ID; human reviews have separate rows. Changed sources or settings make old records ineligible for reuse; they remain in the database.

Structural checks verify citation path, assigned line range, speaker label, required fields, and the point limit. They cannot prove a claim's meaning follows from the cited lines. The reviewer should read those lines before approval. Model suggestions are advisory, even when the comparison coverage is complete.

See [Architecture](docs/architecture.md) for component and provenance boundaries.

## Legacy project migration

Projects created before SQLite continue using `findings/excerpts/*.json` and `findings/review.json` until explicitly migrated. Stop extraction, then run:

```sh
scripts/project.sh migrate /path/to/parent/my-project
```

Migration imports saved excerpts, findings, and reviews without calling the model. It verifies imported IDs and counts before the database becomes authoritative, leaves the JSON files in place, and is safe to repeat. It rejects a project with active extraction. After migration, reviews and extraction results go to SQLite. Migration does not change the project's saved prompt; older JSON replies remain supported.

## Compact extraction output

New projects use the [compact line format](docs/architecture.md#compact-extraction-output). It omits repeated source paths, speaker labels, and JSON field names; the extractor derives path and speaker from each cited line. Existing projects keep their saved prompts unless you edit them in settings. Changing a prompt changes the settings hash, so their old extraction records remain stored but are no longer current. The CLI and GUI continue using JSON.
