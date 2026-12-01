from functools import lru_cache
from time import perf_counter

from fastapi import Depends, FastAPI, HTTPException, Request
from fastapi.responses import JSONResponse
from fastapi.middleware.cors import CORSMiddleware
from planning_ai import (
    PlanningConfigurationError,
    PlanningProviderError,
    PlanningValidationError,
    PlanningWorkflow,
    OpenAIPlanningProvider,
)
from planning_ai.telemetry import capture_usage

from sqlalchemy.orm import Session

from .config import (
    get_allowed_openai_models,
    get_cors_origins,
    get_default_openai_model,
    get_openai_model_catalog,
)
from .database import get_db_session
from .fixtures import build_mock_planning_result
from .repository import (
    PlanningVersionConflict,
    create_project,
    edit_planning_result,
    get_latest_planning_result,
    get_planning_result,
    get_planning_result_brief,
    get_project,
    list_planning_results,
    restore_planning_result,
    list_projects,
    save_project_planning_brief,
    save_planning_result,
    serialize_project_planning_brief,
    serialize_project,
)
from .review_repository import estimate_cost
from .schemas import (
    PlanningResultEditRequest,
    PlanningResultRestoreRequest,
    PlanningRequest,
    ProjectCreate,
    ProjectPlanningBrief,
)


app = FastAPI(title="AI Planning Platform API", version="0.1.0")

from .review_routes import router as review_router

app.include_router(review_router)


@app.exception_handler(PlanningVersionConflict)
async def version_conflict_handler(_request: Request, error: PlanningVersionConflict) -> JSONResponse:
    return JSONResponse(status_code=409, content={"detail": {
        "code": "planning_version_conflict",
        "message": str(error),
        "latestResultId": error.latest_result_id,
    }})

app.add_middleware(
    CORSMiddleware,
    allow_origins=get_cors_origins(),
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)


@lru_cache
def get_planning_workflow(model: str) -> PlanningWorkflow:
    return PlanningWorkflow(provider=OpenAIPlanningProvider(model=model))


def generate_result(request: PlanningRequest, *, model_override: str | None = None) -> dict:
    requested_model = request.options.model if request.options else None
    model = model_override if model_override is not None else requested_model or get_default_openai_model()
    if model_override is None and not model:
        raise HTTPException(status_code=503, detail="No planning model is available.")
    if model not in get_allowed_openai_models():
        raise HTTPException(
            status_code=422,
            detail=f"Unsupported planning model: {model}.",
        )

    try:
        return get_planning_workflow(model).generate(
            request.model_dump(exclude_none=True)
        )
    except PlanningConfigurationError as error:
        raise HTTPException(status_code=503, detail=str(error)) from error
    except (PlanningProviderError, PlanningValidationError) as error:
        raise HTTPException(status_code=502, detail=str(error)) from error


@app.get("/health")
def health() -> dict[str, str]:
    return {"status": "ok"}


@app.get("/planning/models")
def planning_models() -> dict:
    return get_openai_model_catalog()


@app.post("/planning/mock")
def planning_mock(request: PlanningRequest) -> dict:
    return build_mock_planning_result(request)


@app.post("/planning/generate")
def planning_generate(request: PlanningRequest, model: str | None = None) -> dict:
    if not request.requirement.strip():
        raise HTTPException(status_code=422, detail="Requirement must not be empty.")
    requested_model = request.options.model if request.options else None
    if model is not None and requested_model is not None:
        raise HTTPException(status_code=422, detail="Specify the planning model in either the query or the request body.")
    selected_model = model if model is not None else requested_model or get_default_openai_model()
    if model is None and not selected_model:
        raise HTTPException(status_code=503, detail="No planning model is available.")

    started = perf_counter()
    with capture_usage() as telemetry:
        result = generate_result(request, model_override=selected_model)
    elapsed_ms = round((perf_counter() - started) * 1000)
    metadata = result.setdefault("metadata", {})
    usage = telemetry.get("usage")
    estimated_cost, rate_version = estimate_cost(selected_model, usage)
    metadata["executionOrigin"] = "evaluation-direct"
    metadata["evaluationTelemetry"] = {
        "elapsedMs": elapsed_ms,
        "resolvedModel": telemetry.get("resolvedModel"),
        "usage": usage,
        "estimatedCost": estimated_cost,
        "rateVersion": rate_version,
    }
    if model is not None:
        metadata["evaluationTelemetry"]["modelSelection"] = "query"
    return result


@app.post("/projects", status_code=201)
def projects_create(
    payload: ProjectCreate,
    session: Session = Depends(get_db_session),
) -> dict:
    if not payload.title.strip():
        raise HTTPException(status_code=422, detail="Project title must not be empty.")
    return serialize_project(
        create_project(
            session,
            title=payload.title,
            description=payload.description,
        )
    )


@app.get("/projects")
def projects_list(session: Session = Depends(get_db_session)) -> list[dict]:
    return [serialize_project(project) for project in list_projects(session)]


@app.get("/projects/{project_id}")
def projects_get(
    project_id: str,
    session: Session = Depends(get_db_session),
) -> dict:
    project = get_project(session, project_id)
    if project is None:
        raise HTTPException(status_code=404, detail="Project not found.")
    return serialize_project(project)


@app.get("/projects/{project_id}/planning-brief")
def projects_get_planning_brief(
    project_id: str,
    session: Session = Depends(get_db_session),
) -> dict:
    project = get_project(session, project_id)
    if project is None:
        raise HTTPException(status_code=404, detail="Project not found.")
    brief = serialize_project_planning_brief(project)
    if brief is None:
        raise HTTPException(status_code=404, detail="Planning brief not found.")
    return brief


@app.put("/projects/{project_id}/planning-brief")
def projects_save_planning_brief(
    project_id: str,
    payload: ProjectPlanningBrief,
    session: Session = Depends(get_db_session),
) -> dict:
    project = get_project(session, project_id)
    if project is None:
        raise HTTPException(status_code=404, detail="Project not found.")
    selected_model = payload.selectedModel
    if selected_model and selected_model != project.selected_model and selected_model not in get_allowed_openai_models():
        raise HTTPException(
            status_code=422,
            detail=f"Unsupported planning model: {selected_model}.",
        )
    return save_project_planning_brief(
        session,
        project=project,
        requirement=payload.requirement,
        brief=payload.brief.model_dump(exclude_none=True),
        selected_model=selected_model,
    )


@app.post("/projects/{project_id}/planning/generate")
def projects_generate(
    project_id: str,
    request: PlanningRequest,
    session: Session = Depends(get_db_session),
) -> dict:
    raise HTTPException(status_code=409, detail={
        "code": "planning_review_required",
        "message": "AI 입력 검토와 최종 확인 후 계획을 생성해 주세요.",
    })


@app.get("/projects/{project_id}/planning-results/latest")
def projects_latest_result(
    project_id: str,
    session: Session = Depends(get_db_session),
) -> dict:
    if get_project(session, project_id) is None:
        raise HTTPException(status_code=404, detail="Project not found.")

    result = get_latest_planning_result(session, project_id)
    if result is None:
        raise HTTPException(status_code=404, detail="Planning result not found.")
    return result


@app.get("/projects/{project_id}/planning-results")
def projects_planning_results(
    project_id: str,
    session: Session = Depends(get_db_session),
) -> list[dict]:
    if get_project(session, project_id) is None:
        raise HTTPException(status_code=404, detail="Project not found.")
    return list_planning_results(session, project_id)


@app.get("/projects/{project_id}/planning-results/{result_id}")
def projects_planning_result(
    project_id: str,
    result_id: str,
    session: Session = Depends(get_db_session),
) -> dict:
    if get_project(session, project_id) is None:
        raise HTTPException(status_code=404, detail="Project not found.")
    result = get_planning_result(session, project_id, result_id)
    if result is None:
        raise HTTPException(status_code=404, detail="Planning result not found.")
    return result


@app.post("/projects/{project_id}/planning-results/{result_id}/restore")
def projects_restore_planning_result(
    project_id: str,
    result_id: str,
    payload: PlanningResultRestoreRequest | None = None,
    session: Session = Depends(get_db_session),
) -> dict:
    project = get_project(session, project_id)
    if project is None:
        raise HTTPException(status_code=404, detail="Project not found.")
    if get_planning_result(session, project_id, result_id) is None:
        raise HTTPException(status_code=404, detail="Planning result not found.")
    result = restore_planning_result(
        session,
        project=project,
        result_id=result_id,
        expected_latest_result_id=payload.expectedLatestResultId if payload else None,
    )
    if result is None:
        raise HTTPException(
            status_code=409,
            detail="This planning result has no restorable brief snapshot.",
        )
    planning_brief = serialize_project_planning_brief(project)
    return {
        "planningBrief": planning_brief,
        "result": result,
    }


@app.post("/projects/{project_id}/planning-results/{result_id}/edit")
def projects_edit_planning_result(
    project_id: str,
    result_id: str,
    payload: PlanningResultEditRequest,
    session: Session = Depends(get_db_session),
) -> dict:
    project = get_project(session, project_id)
    if project is None:
        raise HTTPException(status_code=404, detail="Project not found.")
    source = get_planning_result(session, project_id, result_id)
    if source is None:
        raise HTTPException(status_code=404, detail="Planning result not found.")

    edited_ids = [node.id for node in payload.nodes]
    if len(set(edited_ids)) != len(edited_ids):
        raise HTTPException(status_code=422, detail="Node IDs must be unique.")
    node_ids = set(edited_ids)
    if any(
        not node.label.strip()
        or not node.description.strip()
        or not node.category.strip()
        for node in payload.nodes
    ):
        raise HTTPException(
            status_code=422,
            detail="Node label, description, and category must not be empty.",
        )

    edges = (
        [edge.model_dump(exclude_none=True) for edge in payload.edges]
        if payload.edges is not None
        else source.get("edges", [])
    )
    edge_ids = [edge["id"] for edge in edges]
    if len(set(edge_ids)) != len(edge_ids):
        raise HTTPException(status_code=422, detail="Edge IDs must be unique.")
    connections = set()
    for edge in edges:
        if edge["source"] not in node_ids or edge["target"] not in node_ids:
            raise HTTPException(status_code=422, detail="Edges must reference existing nodes.")
        if edge["source"] == edge["target"]:
            raise HTTPException(status_code=422, detail="Self-referencing edges are not allowed.")
        connection = (edge["source"], edge["target"])
        if connection in connections:
            raise HTTPException(status_code=422, detail="Duplicate connections are not allowed.")
        connections.add(connection)

    edited_roadmap_ids = [step.id for step in payload.roadmap]
    if len(set(edited_roadmap_ids)) != len(edited_roadmap_ids):
        raise HTTPException(status_code=422, detail="Roadmap step IDs must be unique.")
    if any(not step.title.strip() or not step.description.strip() for step in payload.roadmap):
        raise HTTPException(
            status_code=422,
            detail="Roadmap title and description must not be empty.",
        )
    if any(
        len(set(step.dependsOn)) != len(step.dependsOn)
        or len(set(step.componentNodeIds or [])) != len(step.componentNodeIds or [])
        for step in payload.roadmap
    ):
        raise HTTPException(status_code=422, detail="Roadmap references must not contain duplicates.")
    orders = [step.order for step in payload.roadmap]
    if sorted(orders) != list(range(1, len(payload.roadmap) + 1)):
        raise HTTPException(
            status_code=422,
            detail="Roadmap orders must be unique and contiguous from 1.",
        )
    order_by_id = {step.id: step.order for step in payload.roadmap}
    if any(
        dependency_id not in order_by_id
        or order_by_id[dependency_id] >= step.order
        for step in payload.roadmap
        for dependency_id in step.dependsOn
    ):
        raise HTTPException(
            status_code=422,
            detail="Roadmap dependencies must reference an earlier step.",
        )
    if any(
        node_id not in node_ids
        for step in payload.roadmap
        for node_id in (step.componentNodeIds or [])
    ):
        raise HTTPException(
            status_code=422,
            detail="Roadmap steps must reference existing component nodes.",
        )

    edited = edit_planning_result(
        session,
        project=project,
        result_id=result_id,
        nodes=[node.model_dump(exclude_none=True) for node in payload.nodes],
        edges=edges,
        roadmap=[step.model_dump(exclude_none=True) for step in payload.roadmap],
        expected_latest_result_id=payload.expectedLatestResultId,
    )
    if edited is None:
        raise HTTPException(status_code=404, detail="Planning result not found.")
    return edited


@app.get("/projects/{project_id}/planning-results/{result_id}/planning-brief")
def projects_planning_result_brief(
    project_id: str,
    result_id: str,
    session: Session = Depends(get_db_session),
) -> dict:
    if get_project(session, project_id) is None:
        raise HTTPException(status_code=404, detail="Project not found.")
    if get_planning_result(session, project_id, result_id) is None:
        raise HTTPException(status_code=404, detail="Planning result not found.")
    brief = get_planning_result_brief(session, project_id, result_id)
    if brief is None:
        raise HTTPException(
            status_code=404,
            detail="Planning brief snapshot not found.",
        )
    return brief
