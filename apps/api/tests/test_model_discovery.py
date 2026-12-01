from types import SimpleNamespace
from unittest.mock import MagicMock, Mock

from fastapi.testclient import TestClient
from httpx import Request
from openai import APIConnectionError

from app import config, main, model_discovery
from app.model_recommendation import recommend_model
from conftest import example_feedback


def test_model_list_filters_specialized_models_and_sorts_generations(monkeypatch):
    ids = [
        "gpt-6.2-astra", "gpt-6-luna", "gpt-5.6-terra", "gpt-6.2-sol",
        "gpt-7.10-luna", "gpt-7.2-sol", "gpt-7.10-luna",
        "gpt-6.2-astra-healthcare", "gpt-5.4-2026-03-05", "gpt-realtime-2",
        "gpt-image-2", "gpt-5.3-codex", "gpt-5-search-api", "gpt-5.4-pro",
    ]
    openai = MagicMock()
    openai.return_value.__enter__.return_value.models.list.return_value = [
        SimpleNamespace(id=model_id) for model_id in ids
    ]
    monkeypatch.setattr(model_discovery, "OpenAI", openai)

    assert model_discovery.list_planning_model_ids("test-key") == (
        "gpt-7.10-luna", "gpt-7.2-sol", "gpt-6.2-astra", "gpt-6.2-sol", "gpt-6-luna", "gpt-5.6-terra",
    )
    openai.assert_called_once_with(api_key="test-key", timeout=5, max_retries=0)


def test_model_cache_refreshes_and_serves_last_success_on_failure(monkeypatch):
    now = 0.0
    previous = ("gpt-6-luna", "gpt-5-mini")
    updated = ("gpt-7-luna",)
    failure = APIConnectionError(request=Request("GET", "https://api.openai.com/v1/models"))
    fetch_models = Mock(side_effect=[failure, previous, failure, updated, ()])
    monkeypatch.setattr(model_discovery, "list_planning_model_ids", fetch_models)
    monkeypatch.setattr(model_discovery, "monotonic", lambda: now)
    cache = model_discovery.ModelDiscoveryCache()

    assert cache.get("test-key") is None
    assert cache.get("test-key") is None
    now += model_discovery.RETRY_SECONDS
    assert cache.get("test-key") == previous
    now += model_discovery.REFRESH_SECONDS - 1
    assert cache.get("test-key") == previous
    now += 1
    assert cache.get("test-key") == previous
    assert cache.get("test-key") == previous
    now += model_discovery.RETRY_SECONDS
    assert cache.get("test-key") == updated
    now += model_discovery.REFRESH_SECONDS
    assert cache.get("test-key") == ()
    assert fetch_models.call_count == 5


def test_discovered_models_are_selectable_without_assuming_quality_or_price(monkeypatch):
    monkeypatch.setenv("OPENAI_API_KEY", "test-key")
    monkeypatch.setenv("OPENAI_MODEL", "gpt-5-mini")
    cache = Mock()
    cache.get.return_value = ("gpt-6.2-sol", "gpt-5.6-luna")
    monkeypatch.setattr(config, "model_discovery", cache)
    def create_workflow(model):
        return SimpleNamespace(generate=lambda _: {"metadata": {"model": model}})

    workflow = Mock(side_effect=create_workflow)
    monkeypatch.setattr(main, "get_planning_workflow", workflow)
    client = TestClient(main.app)

    catalog = client.get("/planning/models").json()
    assert catalog["defaultModel"] == "gpt-5.6-luna"
    newly_discovered = catalog["models"][0]
    assert newly_discovered["label"] == "GPT-6.2 Sol"
    assert newly_discovered["speed"] == newly_discovered["cost"] == newly_discovered["quality"] == "unknown"
    snapshot = {"preference": "balanced", "brief": {"context": [], "actionItems": []}}
    recommendation = recommend_model(snapshot, example_feedback())
    assert recommendation["model"] == "gpt-5.6-luna"
    assert "gpt-6.2-sol" in recommendation["allowedModels"]

    payload = {"requirement": "Plan a workshop."}
    assert client.post("/planning/generate", params={"model": "gpt-5-mini"}, json=payload).status_code == 422
    response = client.post("/planning/generate", params={"model": "gpt-6.2-sol"}, json=payload)
    assert response.status_code == 200
    workflow.assert_called_once_with("gpt-6.2-sol")

    cache.reset_mock()
    monkeypatch.setenv("OPENAI_ALLOWED_MODELS", "gpt-5-mini")
    assert client.get("/planning/models").json()["models"][0]["id"] == "gpt-5-mini"
    cache.get.assert_not_called()
