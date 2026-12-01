# AI Planning Platform API

FastAPI skeleton for the planning API.

## Local Setup

```bash
cd apps/api
uv sync --extra dev
```

## Run

```bash
uv run uvicorn app.main:app --reload --port 8000
```

The Web app expects this base URL by default:

```text
NEXT_PUBLIC_API_BASE_URL=http://localhost:8000
```

## Docker

From the repository root:

```bash
docker compose up --build api
```

The API image copies the canonical mock fixture from:

```text
packages/shared/src/fixtures/mockPlanningResult.json
```

## Endpoints

- `GET /health`
- `POST /planning/mock`
- `POST /planning/generate`

`/planning/mock` reads the canonical mock fixture from:

```text
packages/shared/src/fixtures/mockPlanningResult.json
```

`/planning/generate` runs the LangGraph workflow in `packages/ai` and uses the
OpenAI Responses API with Pydantic Structured Outputs. Evaluation scripts continue
to call this endpoint. The response metadata identifies these calls as
`executionOrigin: evaluation-direct`.

Set these environment variables before calling it:

```text
OPENAI_API_KEY=your-api-key
OPENAI_MODEL=gpt-5-mini
OPENAI_ALLOWED_MODELS=
OPENAI_TIMEOUT_SECONDS=180
PLANNING_PROMPT_VERSION=planning-prompt-v2
PLANNING_REVIEW_MODEL=
PLANNING_REVIEW_TIMEOUT_SECONDS=90
```

`GET /planning/models` returns the model catalog for the Web UI. With
`OPENAI_ALLOWED_MODELS` empty, the API fetches the models available to its OpenAI
key and keeps stable, general-purpose GPT aliases. The API refreshes its cache
on access after 15 minutes, and the open workspace checks every 5 minutes. On
upstream errors the API serves the last successful list, or the built-in
fallback list if it has never fetched one. Discovered models without a local
evaluation profile can be selected and display unmeasured guidance.

Set `OPENAI_ALLOWED_MODELS` to a comma-separated list to pin the catalog.
`OPENAI_MODEL` is the preferred default and must be present in a pinned list.
In automatic mode the default falls back to an available model if the preferred
one is absent. `PLANNING_REVIEW_MODEL` defaults to the effective generation model
when unset. An explicit review model must be available in the catalog.

## Test

```bash
uv run pytest
```

## PostgreSQL Persistence

The API container runs the Alembic migration automatically before Uvicorn starts.

Project endpoints:

- `POST /projects`
- `GET /projects`
- `GET /projects/{project_id}`
- `POST /projects/{project_id}/planning-reviews`
- `GET /projects/{project_id}/planning-reviews`
- `GET /projects/{project_id}/planning-reviews/{review_id}`
- `POST /projects/{project_id}/planning-reviews/{review_id}/decisions`
- `POST /projects/{project_id}/planning-confirmations/{confirmation_id}/generate`
- `GET /projects/{project_id}/ai-execution-runs/{run_id}`
- `GET /projects/{project_id}/ai-execution-runs/by-key/{request_key}?kind=review`
- `GET|POST /projects/{project_id}/planning-results/{result_id}/quality-evaluations`
- `GET /projects/{project_id}/planning-results/latest`
- `GET /projects/{project_id}/planning-results`
- `GET /projects/{project_id}/planning-results/{result_id}`
- `POST /projects/{project_id}/planning-results/{result_id}/edit`
- `GET /projects/{project_id}/planning-results/{result_id}/planning-brief`
- `POST /projects/{project_id}/planning-results/{result_id}/restore`
- `GET /projects/{project_id}/planning-brief`
- `PUT /projects/{project_id}/planning-brief`

Project generation requires a completed review and a confirmation of its input,
assumptions and selected model. Submit the confirmation ID and a request key to
the confirmed generation endpoint. Reuse the same key to check an uncertain
request. A new key after a known failure records a new attempt.
`POST /projects/{project_id}/planning/generate` returns HTTP 409 with
`planning_review_required`.

The Web automatically saves the current requirement, planning brief fields, and
selected model to the project planning-brief endpoint. Selecting the project
again restores this draft independently from the latest generated result.

The planning-results collection returns newest-first history summaries. A
history item can then be loaded by ID without changing the project's current
planning brief. Restoring an item creates a new latest result, restores its
requirement and planning brief snapshot, and records the source result ID.
Results created before brief snapshots were introduced remain viewable but are
not restorable.

When a history item is selected, the Web loads both its result and its brief
snapshot. Historical browsing never autosaves that snapshot over the current
project draft; editing a historical brief starts a new current draft.

Generated metadata includes `promptVersion` in addition to model and workflow
version. `PLANNING_PROMPT_VERSION` accepts `planning-prompt-v1` or
`planning-prompt-v2` and defaults to v2. Unsupported values fail as an API
configuration error rather than silently falling back.

For an apples-to-apples prompt comparison, run the same evaluation schema and
case file against a v1 API first, retain its JSON report, restart the API with
v2, and pass the v1 report through `--baseline`.

Seed one project with the canonical mock planning result:

```bash
docker compose exec api uv run python -m scripts.seed_mock_project
```

Run or roll back migrations manually:

```bash
docker compose exec api uv run alembic upgrade head
docker compose exec api uv run alembic downgrade base
```
