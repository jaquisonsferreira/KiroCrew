from __future__ import annotations

from collections.abc import Mapping

from kiro_crew.acp_backends import (
    ACP_BACKEND_CLAUDE,
    ACP_BACKEND_OPENCODE,
    ACP_BACKENDS_MODEL_EFFORT_PAIR_IDS,
    DEFAULT_ACP_BACKEND,
    backend_from_stored,
    backend_to_stored,
    model_registry_namespace,
    selectable_stored_backend_values,
)
from kiro_crew.config.sections_agent_fields import coerce_effort, normalize_agent_model
from kiro_crew.config.sections_defaults import DEFAULT_MODEL

PREFERENCE_PATHS = frozenset({"agent.acp_backend", "agent.model", "agent.reasoning_effort"})

Preferences = dict[str, str]
Profiles = dict[str, Preferences]


def _key(value: object) -> str:
    return value if isinstance(value, str) and value else backend_to_stored(DEFAULT_ACP_BACKEND)


def _pair(values: Mapping[str, object], key: str) -> Preferences:
    from kiro_crew.model_registry import split_effort_suffix

    model = normalize_agent_model(values.get("model")) or DEFAULT_MODEL
    effort = coerce_effort(values.get("reasoning_effort"))
    if backend_from_stored(key) in ACP_BACKENDS_MODEL_EFFORT_PAIR_IDS:
        bare, suffix = split_effort_suffix(model)
        if coerce_effort(suffix):
            model = bare
            effort = effort or suffix
    return {"model": model, "reasoning_effort": effort}


def _legacy_owner(key: str, model: str) -> str:
    from kiro_crew import model_registry, model_scope

    backend = backend_from_stored(key)
    if not isinstance(backend, str) or model == DEFAULT_MODEL:
        return key
    namespace = model_registry_namespace(backend)
    if model_registry.namespace_vocabulary(model, namespace):
        return key
    owners = model_scope.foreign_namespaces(model, namespace)
    if model_registry_namespace(ACP_BACKEND_CLAUDE) in owners:
        return backend_to_stored(ACP_BACKEND_CLAUDE)
    candidates = [
        stored
        for stored in selectable_stored_backend_values()
        if isinstance(runtime := backend_from_stored(stored), str)
        and model_registry_namespace(runtime) in owners
    ]
    return candidates[0] if len(candidates) == 1 else key


def read_profiles(agent: Mapping[str, object]) -> Profiles:
    from kiro_crew.model_registry import ADVERTISED_MODEL_ID_MAX_CHARS

    profiles: Profiles = {}
    raw = agent.get("harness_defaults")
    if isinstance(raw, dict):
        for key, values in raw.items():
            if not isinstance(key, str) or not key or not isinstance(values, dict):
                continue
            model = values.get("model")
            if (
                isinstance(model, str)
                and model.isprintable()
                and len(model) <= ADVERTISED_MODEL_ID_MAX_CHARS
            ):
                profiles[key] = _pair(values, key)
    key = _key(agent.get("acp_backend"))
    current = _pair(agent, key)
    if not profiles and current == _pair({}, key):
        return {}
    owner = (
        key if profiles or not agent.get("acp_backend") else _legacy_owner(key, current["model"])
    )
    profiles[owner] = current
    profiles.setdefault(key, _pair({}, key))
    return profiles


def active_profile(agent: Mapping[str, object], profiles: Profiles) -> Preferences:
    return profiles.get(_key(agent.get("acp_backend")), {})


def apply_preference(agent: dict[str, object], field: str, value: object) -> None:
    profiles = read_profiles(agent)
    if field == "acp_backend":
        agent[field] = value
    key = _key(agent.get("acp_backend"))
    active = profiles.setdefault(key, _pair({}, key))
    if field != "acp_backend":
        active = _pair({**active, field: value}, key)
        profiles[key] = active
    agent.update(active)
    agent["harness_defaults"] = profiles


def available_default(model: str, backend: str) -> bool:
    from kiro_crew import model_registry
    from kiro_crew.acp.runtime_models import resolve_pin_spelling_on

    if not model or model == DEFAULT_MODEL:
        return True
    namespace = model_registry_namespace(backend)
    advertised = model_registry.advertised_models(namespace)
    if not advertised:
        return True
    if backend == ACP_BACKEND_OPENCODE and model.startswith("openrouter/"):
        from kiro_crew.openrouter import catalog_model

        if catalog_model(model) is not None:
            return True
    return any(
        resolve_pin_spelling_on(candidate, advertised, backend=backend)
        for candidate in (model, model_registry.to_provider_id(model, namespace))
    )


def resolve_overlay_preferences(base: dict, local: dict, merged: dict) -> None:
    overrides = local.get("agent")
    agent = merged.get("agent")
    if not isinstance(overrides, dict) or not isinstance(agent, dict):
        return
    original = base.get("agent")
    original = original if isinstance(original, dict) else {}
    key = _key(agent.get("acp_backend"))
    if key == _key(original.get("acp_backend")):
        return
    profiles = read_profiles({**original, "harness_defaults": agent.get("harness_defaults")})
    selected = profiles.get(key, _pair({}, key))
    agent.update({field: overrides.get(field, value) for field, value in selected.items()})
    agent["harness_defaults"] = profiles


def restore_overlay_preferences(saved: dict, stored: dict, local: dict) -> None:
    overrides = local.get("agent")
    if not isinstance(overrides, dict) or not overrides.keys() & {
        "acp_backend",
        "model",
        "reasoning_effort",
        "harness_defaults",
    }:
        return
    agent = saved.get("agent")
    if not isinstance(agent, dict):
        return
    original = stored.get("agent")
    for field in ("model", "reasoning_effort", "harness_defaults"):
        if isinstance(original, dict) and field in original:
            agent[field] = original[field]
        else:
            agent.pop(field, None)
