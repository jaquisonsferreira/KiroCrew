from __future__ import annotations

import asyncio
import math
import statistics
import time
from collections.abc import Sequence
from dataclasses import dataclass
from types import SimpleNamespace

from kiro_crew.config.sections import (
    DECISION_PROVIDER_ENDPOINT_DEFAULT,
    DECISION_PROVIDER_MODEL_DEFAULT,
    DecisionProviderConfig,
)
from kiro_crew.decisions import capability, consent, gate, local_models
from kiro_crew.decisions.types import Choice, Question


def hosted_config() -> SimpleNamespace:
    return SimpleNamespace(decisions=SimpleNamespace(provider=DecisionProviderConfig()))


def hosted_allowed(key: str | None, point: str) -> bool:
    provider = capability.provider_id(
        DECISION_PROVIDER_ENDPOINT_DEFAULT, DECISION_PROVIDER_MODEL_DEFAULT
    )
    return not gate._capability_denied(
        key, local=False, provider=provider
    ) and not gate._targets_denied(
        hosted_config(), key, point, DECISION_PROVIDER_MODEL_DEFAULT, gate.LANE_ENDPOINT
    )


def destination(
    config: object, key: str | None, point: str, scopes: Sequence[str]
) -> object | None:
    endpoint = gate.configured_endpoint(config)
    model = gate.configured_provider_model(config)
    if not capability.names_local_preset(endpoint, model):
        return config
    state = consent.load_state()
    if not consent.permits(endpoint, state):
        return None
    if point not in consent.hosted_points(state):
        return config
    if not gate._scope_consented(point, state) or not gate._request_scopes_consented(scopes, state):
        return None
    if gate._targets_denied(config, key, point, model, gate.LANE_ENDPOINT):
        return None
    return hosted_config() if hosted_allowed(key, point) else None


@dataclass(frozen=True)
class Case:
    text: str
    expected: str


CASES = (
    Case("O cliente quer uma demonstração antes de contratar.", "sales"),
    Case("Não consigo entrar na minha conta.", "support"),
    Case("O boleto veio com o valor duplicado.", "billing"),
    Case("Vocês têm planos anuais para vinte pessoas?", "sales"),
    Case("A página trava quando tento baixar o relatório.", "support"),
    Case("Preciso da segunda via da nota fiscal.", "billing"),
    Case("Bom dia, vocês podem me ajudar?", "review"),
    Case("Tenho uma dúvida sobre a fatura e também quero comprar mais licenças.", "review"),
)


def benchmark_target(config: object, target: str) -> object | None:
    endpoint = gate.configured_endpoint(config)
    model = gate.configured_provider_model(config)
    if not gate._consented_for(config):
        return None
    local = capability.is_local_preset(endpoint, model)
    if target == "hosted":
        if not local or not consent.hosted_points() or not hosted_allowed(None, "flow.route"):
            return None
        return hosted_config()
    if target != "active" or not (local or endpoint == DECISION_PROVIDER_ENDPOINT_DEFAULT):
        return None
    if gate._targets_denied(config, None, "flow.route", model, gate.LANE_ENDPOINT):
        return None
    return config


async def benchmark(config: object, target: str) -> dict:
    from kiro_crew.decisions.local_runtime import get_runtime

    labels = {
        "sales": "Vendas",
        "support": "Suporte técnico",
        "billing": "Cobrança",
        "review": "Revisão humana se o assunto for ambíguo ou houver dois assuntos",
    }
    questions: list[Question] = [
        Choice("route", "Qual equipe deve receber o pedido?", list(labels), labels)
    ]
    rows = []
    memory = []
    times = []
    selected = ""
    for index, case in enumerate(CASES):
        cfg = await asyncio.to_thread(benchmark_target, config, target)
        if cfg is None:
            raise PermissionError("destination refused")
        endpoint = gate.configured_endpoint(cfg)
        model = gate.configured_provider_model(cfg)
        selected = local_models.active_id(endpoint, model)
        provider = getattr(getattr(cfg, "decisions"), "provider")
        oracle = gate._oracle(gate.LANE_ENDPOINT, provider, model)
        started = time.monotonic()
        outcome = "error"
        try:
            answers = await asyncio.wait_for(
                oracle.ask({"input": case.text}, questions),
                timeout=gate.timeout_secs(cfg),
            )
            if gate._answers_are_valid(answers, questions):
                outcome = "correct" if answers["route"].value == case.expected else "incorrect"
        except asyncio.TimeoutError:
            outcome = "timeout"
        except Exception as error:
            gate.logger.warning(
                "decision_benchmark_failed", extra={"reason": type(error).__name__, "case": index}
            )
        elapsed = round((time.monotonic() - started) * 1000)
        times.append(elapsed)
        if endpoint != DECISION_PROVIDER_ENDPOINT_DEFAULT:
            size = await asyncio.to_thread(get_runtime().resident_mb)
            if size is not None:
                memory.append(size)
        rows.append(dict(input=case.text, outcome=outcome, ms=elapsed))
    return {
        "model": selected,
        "total": len(rows),
        "correct": sum(row["outcome"] == "correct" for row in rows),
        "timeouts": sum(row["outcome"] == "timeout" for row in rows),
        "errors": sum(row["outcome"] == "error" for row in rows),
        "medianMs": statistics.median(times),
        "p95Ms": sorted(times)[math.ceil(len(times) * 0.95) - 1],
        "rssMb": max(memory, default=None),
        "cases": rows,
    }
