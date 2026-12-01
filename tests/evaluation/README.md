# Planning quality evaluation

This directory contains stable planning requests and deterministic checks used
to compare models and prompt versions.

## Validate the dataset

This command checks the case schema without calling OpenAI:

```powershell
npm run evaluate:planning:check
```

## Test the evaluator

Run deterministic tests for graph cycles, roadmap cycles, duplicate labels,
ordering, node coverage, executable steps, dataset validation, and baseline
comparison without calling OpenAI:

```powershell
npm run evaluate:planning:test
```

## Run an evaluation

Start the API, then run:

```powershell
npm run evaluate:planning -- --model gpt-5-mini
```

The command calls `/planning/generate` once per case, so it consumes provider
credits. Use `--base-url` to target another API or `--cases` to select a
different case file.

To compare a new prompt against a committed or retained JSON baseline generated
from the same cases:

```powershell
npm run evaluate:planning -- --model gpt-5-mini --baseline path/to/v1-report.json
```

The comparison records average and per-case score deltas. Generate the v1
baseline with this same evaluator and dataset against an API instance running
v1; incompatible evaluation schemas are rejected. Cases absent from the
baseline are marked as new.

The API prompt is selected at startup with `PLANNING_PROMPT_VERSION`. Generate
the baseline with `planning-prompt-v1`, then restart with
`planning-prompt-v2` before running the comparison command.

Generated JSON and Markdown reports are written to
`tests/evaluation/reports/`. Reports are ignored by Git by default; commit only
an intentionally selected baseline report.

The evaluator writes `checkpoint.json` after every completed case. If a
transient API error interrupts the run, repeat the same command with `--resume`
to skip completed cases:

```powershell
npm run evaluate:planning -- --model gpt-5-mini --output-dir tests/evaluation/reports/v2 --resume
```

Transient HTTP 408, 429, 502, 503, and 504 responses are attempted twice by
default with exponential backoff. Use `--max-attempts 1` to disable the extra
attempt. A checkpoint is accepted only when its evaluation schema, ordered case
ids, and requested model match the current run.

Each case checks minimum graph sizes, reference consistency, graph and roadmap
cycles, distinct node responsibilities, contiguous and dependency-safe roadmap
ordering, node coverage, executable step descriptions, required terms, and
forbidden terms. These checks are regression signals, not a complete measure of
subjective plan quality. Human review should accompany baseline changes.

## Compare models on the same cases

Use `--models` with at least two allowed model IDs. Repeat `--case` to select a
subset of the dataset. This example covers a daily routine, a learning plan,
and a project with multiple requirements.

```powershell
npm run evaluate:planning -- --models gpt-5-mini,gpt-5.6-luna,gpt-5.6-terra,gpt-5.6-sol --case daily-morning-routine --case learning-english-office-worker --case project-shopping-mvp --max-attempts 1 --output-dir tests/evaluation/reports/model-comparison
```

Add `--dry-run` to check the dataset and see the generation count before spending
provider credits. Reuse the same arguments with `--resume` to continue from the
per-model checkpoints. The comparison checks that the case content, prompt and
workflow versions match. Each case sends the same planning request to every
model, including any assumptions defined in `request.confirmedReview`. The
evaluation API routes by query parameter so the model ID stays outside the prompt.

`model-comparison.md` summarizes automated quality scores, API execution time,
provider token usage, and estimated USD cost. `model-comparison.json` includes
the individual checks, resolved model versions, and full generated plans for
manual review. Cost is unknown when usage or the corresponding versioned
`PLANNING_MODEL_RATES_JSON` rate is unavailable. Scores come from the automated
checks above. User ratings and acceptance of a recommendation are separate measures.

The [2026-12-01 comparison](../../docs/reports/planning-model-comparison-2026-12-01.md)
includes estimates calculated from recorded usage and public rates, a content
review of the generated plans, and the recommendation policy comparison.

## Refresh feedback from normal use

The planning workflow records each final model choice. Users can optionally
save a satisfaction rating after they have used the generated plan. To refresh
the cumulative report from the local PostgreSQL database after the API image
has been built with this script, run this from the repository root:

```powershell
docker compose exec -T api uv run --frozen python -m scripts.report_planning_feedback
```

The report counts acceptance at final confirmation and shows how many plans
were generated and rated for each policy version and selected model. It uses
the latest `user-quality-v1` rating per original generated result, so a rating
update replaces that result's previous rating in the aggregate. Plans without a
rating are left out of the mean. Projects created by the repository's review
smoke, review integration, and editing E2E scripts are filtered by their title
prefixes. The report reads existing records without an AI call.
