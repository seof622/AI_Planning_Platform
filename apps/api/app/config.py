from functools import lru_cache
import os
from pathlib import Path

from .model_discovery import ModelDiscoveryCache


ROOT_DIR = Path(__file__).resolve().parents[3]
SHARED_MOCK_FIXTURE_PATH = (
    ROOT_DIR / "packages" / "shared" / "src" / "fixtures" / "mockPlanningResult.json"
)

DEFAULT_OPENAI_MODEL = "gpt-5-mini"
FALLBACK_OPENAI_MODELS = (
    "gpt-5-mini",
    "gpt-5.6-luna",
    "gpt-5.6-terra",
    "gpt-5.6-sol",
)
OPENAI_MODEL_LABELS = {
    "gpt-5-mini": "GPT-5 mini",
    "gpt-5.6-luna": "GPT-5.6 Luna",
    "gpt-5.6-terra": "GPT-5.6 Terra",
    "gpt-5.6-sol": "GPT-5.6 Sol",
}
DEFAULT_MODEL_GUIDANCE = {
    "description": "계획 생성에 선택할 수 있는 모델입니다. 이 앱의 비교 평가 결과는 아직 없습니다.",
    "quality": "unknown",
    "speed": "unknown",
    "cost": "unknown",
    "recommendedFor": "평가 전",
}
model_discovery = ModelDiscoveryCache()
OPENAI_MODEL_GUIDANCE = {
    "gpt-5-mini": {
        "description": "간단한 요구사항에 경제적인 계획 초안을 생성합니다.",
        "quality": "standard",
        "speed": "deliberate",
        "cost": "low",
        "recommendedFor": "초안, 반복 탐색, 간단한 계획",
    },
    "gpt-5.6-luna": {
        "description": "비용을 낮추면서 일반적인 계획을 구조화합니다.",
        "quality": "high",
        "speed": "balanced",
        "cost": "low",
        "recommendedFor": "일반 프로젝트, 학습 및 일상 계획",
    },
    "gpt-5.6-terra": {
        "description": "응답 속도를 우선하거나 복잡한 요구사항을 구조화할 때 적합합니다.",
        "quality": "high",
        "speed": "fast",
        "cost": "medium",
        "recommendedFor": "복잡한 프로젝트와 의사결정 계획",
    },
    "gpt-5.6-sol": {
        "description": "완성도와 세밀한 추론을 우선하는 모델입니다.",
        "quality": "highest",
        "speed": "deliberate",
        "cost": "high",
        "recommendedFor": "중요한 설계, 고난도 계획, 최종안 작성",
    },
}


@lru_cache
def get_cors_origins() -> list[str]:
    configured_origins = os.getenv("CORS_ORIGINS")

    if configured_origins:
        return [
            origin.strip()
            for origin in configured_origins.split(",")
            if origin.strip()
        ]

    return [
        "http://localhost:3000",
        "http://127.0.0.1:3000",
    ]


def get_configured_openai_models() -> tuple[str, ...] | None:
    configured_models = os.getenv("OPENAI_ALLOWED_MODELS")
    if not configured_models:
        return None
    values = (value.strip() for value in configured_models.split(","))
    models = tuple(dict.fromkeys(value for value in values if value))
    if not models:
        raise RuntimeError("OPENAI_ALLOWED_MODELS must contain at least one model.")
    return models


def get_allowed_openai_models() -> tuple[str, ...]:
    configured = get_configured_openai_models()
    if configured is not None:
        return configured
    api_key = os.getenv("OPENAI_API_KEY")
    discovered = model_discovery.get(api_key) if api_key else None
    return FALLBACK_OPENAI_MODELS if discovered is None else discovered


def get_default_openai_model(models: tuple[str, ...] | None = None) -> str:
    allowed = get_allowed_openai_models() if models is None else models
    model = os.getenv("OPENAI_MODEL", DEFAULT_OPENAI_MODEL).strip()
    if model in allowed:
        return model
    if get_configured_openai_models() is not None:
        raise RuntimeError(
            "OPENAI_MODEL must be included in OPENAI_ALLOWED_MODELS."
        )
    for model in FALLBACK_OPENAI_MODELS:
        if model in allowed:
            return model
    return allowed[0] if allowed else ""


def get_model_label(model: str) -> str:
    if model in OPENAI_MODEL_LABELS:
        return OPENAI_MODEL_LABELS[model]
    if model.startswith("gpt-"):
        return f"GPT-{model[4:].replace('-', ' ').title()}"
    return model


def get_openai_model_catalog() -> dict:
    allowed = get_allowed_openai_models()
    return {
        "defaultModel": get_default_openai_model(allowed),
        "models": [
            {
                "id": model,
                "label": get_model_label(model),
                **OPENAI_MODEL_GUIDANCE.get(model, DEFAULT_MODEL_GUIDANCE),
            }
            for model in allowed
        ],
    }
