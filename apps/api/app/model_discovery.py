import logging
import re
from threading import Lock
from time import monotonic

from openai import OpenAI, OpenAIError


REFRESH_SECONDS = 15 * 60
RETRY_SECONDS = 60
# /models lists accessible IDs but does not describe their capabilities.
# Only include stable general-purpose GPT aliases, without dated snapshots.
PLANNING_ALIAS = re.compile(r"gpt-([5-9]|[1-9][0-9]+)(?:\.([0-9]+))?(?:-(astra|sol|terra|luna|mini|nano))?")
logger = logging.getLogger(__name__)


def list_planning_model_ids(api_key: str) -> tuple[str, ...]:
    with OpenAI(api_key=api_key, timeout=5, max_retries=0) as client:
        ids = {model.id for model in client.models.list()}
    aliases = []
    for model_id in ids:
        match = PLANNING_ALIAS.fullmatch(model_id)
        if match is not None:
            aliases.append((int(match[1]), int(match[2] or 0), model_id))
    aliases.sort(key=lambda alias: (-alias[0], -alias[1], alias[2]))
    return tuple(model_id for _, _, model_id in aliases)


class ModelDiscoveryCache:
    def __init__(self) -> None:
        self._lock = Lock()
        self._refresh_at = 0.0
        self._models: tuple[str, ...] | None = None

    def get(self, api_key: str) -> tuple[str, ...] | None:
        with self._lock:
            if monotonic() < self._refresh_at:
                return self._models
            try:
                self._models = list_planning_model_ids(api_key)
            except OpenAIError as error:
                logger.warning("OpenAI model discovery failed (%s)", type(error).__name__)
                self._refresh_at = monotonic() + RETRY_SECONDS
            else:
                self._refresh_at = monotonic() + REFRESH_SECONDS
            return self._models
