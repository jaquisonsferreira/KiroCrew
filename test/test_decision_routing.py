import asyncio
import json
from types import SimpleNamespace
from unittest.mock import AsyncMock

import pytest
import test_decisions_consent as consent_fixtures
import test_decisions_gate as gate_fixtures
from test_decisions_consent import _request
from test_decisions_gate import _config

from kiro_crew.config.sections import DECISION_PROVIDER_ENDPOINT_DEFAULT
from kiro_crew.decisions import capability, consent, gate, local_models
from kiro_crew.decisions.types import Answer, Choice

keystone = consent_fixtures.keystone
log_home = gate_fixtures.log_home
LOCAL = local_models.LOCAL_MODELS[0]
ENDPOINT = local_models.endpoint_for(LOCAL.default_port)


@pytest.fixture
def setup(keystone, monkeypatch):
    cfg = _config(endpoint=ENDPOINT, model=LOCAL.model)
    monkeypatch.setattr(gate, "_snapshot", lambda: cfg)
    monkeypatch.setattr(
        capability, "is_local_preset", lambda endpoint, model, **kwargs: endpoint == ENDPOINT
    )
    monkeypatch.setattr(gate, "_capability_denied", lambda *args, **kwargs: False)
    monkeypatch.setattr(gate, "_targets_denied", lambda *args, **kwargs: False)
    consent.save_enabled(True, endpoint=ENDPOINT, flow_data=True)
    return cfg


async def call(body, **kwargs):
    from kiro_crew.dashboard.handlers import decision_routing

    return await decision_routing.api_decision_routing(_request(body=body, **kwargs))


def selection(points):
    return dict(
        op="save", endpoint=ENDPOINT, hosted=DECISION_PROVIDER_ENDPOINT_DEFAULT, points=points
    )


@pytest.mark.asyncio
@pytest.mark.parametrize(
    ("body", "status", "code"),
    [
        ({"op": "unknown", "endpoint": ENDPOINT}, 400, "invalid_body"),
        ({"op": "destinations", "endpoint": "changed"}, 409, "review_consent"),
        (selection(["flow.route"]), 403, "provider_refused"),
    ],
)
async def test_routing_refusals_keep_their_codes_and_stay_private(
    setup, monkeypatch, body, status, code
):
    from kiro_crew.decisions import routing

    monkeypatch.setattr(routing, "hosted_allowed", lambda key, point: False)
    response = await call(body)
    assert response.status == status
    assert response.headers["Cache-Control"] == "no-store"
    assert json.loads(response.text) == {"error": code, "code": code}
    assert consent.hosted_points() == []


@pytest.mark.asyncio
async def test_outbound_choice_is_owner_only_and_bound_to_both_addresses(setup):
    for user in [{"user": "guest"}, {"app": "client"}]:
        assert (await call(selection(["flow.route"]), **user)).status == 403
    assert (await call(selection(["browser.step"]))).status == 400
    assert (
        await call(selection(["flow.route"]) | {"hosted": "https://other.invalid"})
    ).status == 409
    assert (await call(selection(["flow.route"]))).status == 200
    assert consent.hosted_points() == ["flow.route"]
    consent.rebind_if_enabled(local_models.endpoint_for(LOCAL.default_port + 1))
    assert consent.hosted_points() == []


@pytest.mark.asyncio
async def test_authorized_points_only_and_no_implicit_fallback(setup, monkeypatch, log_home):
    calls = []

    def oracle(lane, provider, model):
        calls.append(provider.endpoint)
        return SimpleNamespace(ask=AsyncMock(return_value={"pick": Answer("pick", "a", 0.97)}))

    monkeypatch.setattr(gate, "_oracle", oracle)
    assert (await call(selection(["flow.route"]))).status == 200
    question = Choice("pick", "Which one?", ["a", "b"])
    for point in ["flow.route", "skills.select"]:
        assert await gate.decide(point, {"input": "x"}, [question], session_key="flow:1")
    assert calls == [DECISION_PROVIDER_ENDPOINT_DEFAULT, ENDPOINT]
    assert [row["point"] for row in log_home()] == ["flow.route", "skills.select"]
    monkeypatch.setattr(gate, "_capability_denied", lambda *args, **kwargs: not kwargs.get("local"))
    assert await gate.decide("flow.route", {}, [question], session_key="flow:2") is None
    assert len(calls) == 2
    consent.save_enabled(False, endpoint=ENDPOINT)
    assert consent.hosted_points() == []
    assert await gate.decide("flow.route", {}, [question], session_key="flow:3") is None


@pytest.mark.asyncio
async def test_benchmark_uses_only_fixed_portuguese_cases_and_counts_timeouts(setup, monkeypatch):
    from kiro_crew.decisions import routing
    from kiro_crew.decisions.local_runtime import get_runtime

    async def ask(state, questions):
        assert set(state) == {"input"}
        if state["input"] == routing.CASES[0].text:
            raise asyncio.TimeoutError
        return {"route": Answer("route", routing.CASES[1].expected, 0.9)}

    monkeypatch.setattr(gate, "_oracle", lambda *args: SimpleNamespace(ask=ask))
    monkeypatch.setattr(get_runtime(), "resident_mb", lambda: 112.0)
    body = {"op": "benchmark", "target": "active", "endpoint": ENDPOINT}
    assert (await call(body | {"prompt": "my documents"})).status == 400
    response = await call(body)
    assert response.status == 200
    report = json.loads(response.text)
    assert report["total"] == len(routing.CASES) >= 6
    assert report["timeouts"] == 1 and report["correct"] >= 1
    assert report["rssMb"] == 112.0
    assert report["p95Ms"] >= report["medianMs"] >= 0
    assert len(report["cases"]) == len(routing.CASES)
    assert (await call(body | {"target": "hosted"})).status == 403


@pytest.mark.asyncio
async def test_destination_catalog_is_local_to_the_owner_and_read_only(setup, monkeypatch):
    from kiro_crew.decisions import routing

    changed = AsyncMock()
    monkeypatch.setattr(routing, "benchmark", changed)
    body = {"op": "destinations", "endpoint": ENDPOINT}
    assert (await call(body, user="other")).status == 403
    assert (await call(body | {"endpoint": "different"})).status == 409
    monkeypatch.setattr(routing, "hosted_allowed", lambda key, point: point == "flow.route")
    result = await call(body)
    assert result.status == 200
    assert json.loads(result.text) == {
        "hosted": DECISION_PROVIDER_ENDPOINT_DEFAULT,
        "allowed": ["flow.route"],
    }
    assert consent.hosted_points() == []
    changed.assert_not_awaited()
