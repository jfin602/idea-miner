# Idea Miner

Idea Miner extracts source-backed ideas from Markdown files, then helps a person validate, categorize, and merge them into a technical document. **The shell scripts own the workflow.** Express and Pug provide a local GUI over those same commands. The dark interface follows Kisrig's `checklist.html` design.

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

Place `.md` files in `my-project/raw/`, including subfolders if useful. Other file types are ignored. Edit the project's configuration with `scripts/project.sh settings <project-dir>` and a JSON object on standard input. The object needs `focus`, `prompt`, `model`, `chunkSize`, and `pointLimit`; the prompt must contain `{{focus}}`. The default prompt is copied from `scripts/default-prompt.txt` when the project is created. The GUI provides a form for these settings and a model selector populated by `scripts/models.sh`.

For example, after checking `scripts/models.sh` for the model ID:

```sh
jq '.config | .focus = "Useful architecture details" | .model = "MODEL_ID"' /path/to/parent/my-project/idea-miner.json | scripts/project.sh settings /path/to/parent/my-project
```

```sh
scripts/extract.sh /path/to/parent/my-project
scripts/findings.sh /path/to/parent/my-project
scripts/saved-points.sh /path/to/parent/my-project
```

Extraction walks one source file at a time, makes bounded line-numbered excerpts, prints the active file and model output, and saves each result before moving on. Rerun `extract.sh` to resume completed excerpts. Invalid model output can be retried; rejected oversized excerpts are split into smaller ranges.

The model request waits up to 20 minutes by default. Set `LM_STUDIO_TIMEOUT_MS` if a selected local model needs a different deadline. A timeout saves an error record and pauses extraction at that file; rerunning retries it without repeating completed excerpts. The model's text appears after the response completes because the current endpoint request is not streamed.

`findings.sh` prints JSON with current findings, validation issues, saved reviews, and cited source lines. `saved-points.sh` prints JSON for every stored architecture point, including historical findings from earlier source versions or settings. It does not call the model or change reviews. To save a review, pass one JSON object to standard input:

```sh
printf '%s\n' '{"id":"FINDING_ID","statement":"Reviewed text","tags":"Architecture, Provenance","kind":"proposal","status":"approved","duplicateOf":"","conflictNote":""}' | scripts/review.sh /path/to/parent/my-project
scripts/suggest.sh /path/to/parent/my-project
scripts/document.sh /path/to/parent/my-project
```

`suggest.sh` asks the selected model for category, duplicate, and disagreement suggestions; it does not apply them. `document.sh` writes `findings/technical-document.md` from approved findings only and prints its path and text as JSON. Invalid citations cannot be approved.

## GUI workflow

The app opens in Project Select mode. Browse chooses an existing Idea Miner project; Create asks for a name, then uses the native picker to choose its parent. Project creation finishes before the workspace opens. The workspace shows the full project and `raw/` paths, with a button to open `raw/` in the file explorer. Add a nonempty `.md` file and click **Refresh files** to enable extraction. Recent project paths are stored in the app's local `data/recent-projects.json`. The GUI calls the scripts for project creation, model listing, source scanning, extraction, review, suggestions, and document generation. It shows extraction output as the scripts run. The **Saved points** view shows all stored findings as searchable cards with review status, citations, and current or historical state.

## Project files

```text
my-project/
  idea-miner.json           # project identity and extraction settings
  raw/                      # Markdown sources, including nested folders
  findings/
    idea-miner.sqlite       # excerpts, normalized findings, and human reviews
    technical-document.md   # generated from approved findings
```

The database stores source and settings hashes, line boundaries, raw model responses, status, errors, and settings snapshots for each excerpt. Each normalized finding is stored as JSON under its stable ID; human reviews have separate rows. Changed sources or settings make old records ineligible for reuse; they remain in the database.

Structural checks verify citation path, assigned line range, speaker label, required fields, and the point limit. They cannot prove a claim's meaning follows from the cited lines. The reviewer should read those lines before approval. Grouping suggestions compare batches of up to 40 findings, so cross-batch duplicates need manual review.

See [Architecture](docs/architecture.md) for component and provenance boundaries.

## Legacy project migration

Projects created before SQLite continue using `findings/excerpts/*.json` and `findings/review.json` until explicitly migrated. Stop extraction, then run:

```sh
scripts/project.sh migrate /path/to/parent/my-project
```

Migration imports saved excerpts, findings, and reviews without calling the model. It verifies imported IDs and counts before the database becomes authoritative, leaves the JSON files in place, and is safe to repeat. It rejects a project with active extraction. After migration, reviews and extraction results go to SQLite. The default model prompt and response parser still use JSON.

## Proposed extraction output format

To reduce generated tokens, the next model-output experiment is a [compact line format](docs/architecture.md#proposed-compact-extraction-output). This is separate from SQLite storage. The model would omit repeated source paths, speaker labels, and JSON field names; the extractor can derive path and speaker from each cited line. The CLI and GUI continue using JSON.
# idea-miner
