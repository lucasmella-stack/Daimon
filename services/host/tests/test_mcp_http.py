"""El cliente MCP por HTTP contra un servidor falso: SSE, errores, sesión y saludo."""

from __future__ import annotations

import json
import urllib.request

import pytest

from daimon_host.mcp_http import McpError, McpHttpClient, parse_mcp_response


class FakeServer:
    """Contesta lo que se le da, en orden, y guarda cada pedido (cuerpo y headers)."""

    def __init__(self, *replies: tuple[str, dict[str, str]]) -> None:
        self.replies = list(replies)
        self.requests: list[tuple[dict, dict[str, str]]] = []
        self.unredirected: list[dict[str, str]] = []
        self.redirectable: list[dict[str, str]] = []

    def __call__(self, request: urllib.request.Request, timeout: float) -> FakeResponse:
        body = json.loads(request.data)
        self.requests.append((body, {k.lower(): v for k, v in request.header_items()}))
        self.unredirected.append(dict(request.unredirected_hdrs))
        self.redirectable.append(dict(request.headers))
        raw, headers = self.replies.pop(0) if self.replies else ("{}", {})
        return FakeResponse(raw, headers)


class FakeResponse:
    def __init__(self, raw: str, headers: dict[str, str]) -> None:
        self._raw = raw.encode()
        self.headers = headers

    def read(self) -> bytes:
        return self._raw

    def __enter__(self) -> FakeResponse:
        return self

    def __exit__(self, *_exc: object) -> None:
        return None


def sse(payload: dict) -> str:
    return f"event: message\ndata: {json.dumps(payload)}\n\n"


def test_parse_accepts_sse_frames_and_plain_json() -> None:
    assert parse_mcp_response(sse({"result": {"ok": 1}})) == {"result": {"ok": 1}}
    assert parse_mcp_response('{"result": {"ok": 2}}') == {"result": {"ok": 2}}


def test_call_tool_returns_the_result_and_sends_auth(monkeypatch: pytest.MonkeyPatch) -> None:
    server = FakeServer(
        (sse({"jsonrpc": "2.0", "id": 1, "result": {"content": [{"type": "text", "text": "hola"}]}}), {})
    )
    monkeypatch.setattr(urllib.request, "urlopen", server)
    result = McpHttpClient("https://mcp.test/mcp", headers={"Authorization": "Bearer x"}).call_tool("docs", {"q": "uv"})
    assert result == {"content": [{"type": "text", "text": "hola"}]}
    body, headers = server.requests[0]
    assert body["method"] == "tools/call" and body["params"] == {"name": "docs", "arguments": {"q": "uv"}}
    assert headers["authorization"] == "Bearer x" and "text/event-stream" in headers["accept"]
    assert server.unredirected[0] == {"Authorization": "Bearer x"}
    assert server.redirectable[0].get("Authorization") is None


def test_the_auth_never_follows_a_redirect_whatever_its_casing(monkeypatch: pytest.MonkeyPatch) -> None:
    server = FakeServer((sse({"jsonrpc": "2.0", "id": 1, "result": {}}), {}))
    monkeypatch.setattr(urllib.request, "urlopen", server)
    McpHttpClient("https://mcp.test/mcp", headers={"authorization": "Bearer y"}).call_tool("docs", {})
    assert server.unredirected[0] == {"Authorization": "Bearer y"}
    assert not any(k.lower() == "authorization" for k in server.redirectable[0])


def test_a_json_rpc_error_raises_mcp_error_with_its_code(monkeypatch: pytest.MonkeyPatch) -> None:
    server = FakeServer((json.dumps({"jsonrpc": "2.0", "id": 1, "error": {"code": -32602, "message": "falta q"}}), {}))
    monkeypatch.setattr(urllib.request, "urlopen", server)
    with pytest.raises(McpError, match="falta q") as caught:
        McpHttpClient("https://mcp.test/mcp").call_tool("docs", {})
    assert caught.value.code == -32602


def test_initialize_keeps_the_session_and_sends_it_on_every_request(monkeypatch: pytest.MonkeyPatch) -> None:
    server = FakeServer(
        (sse({"jsonrpc": "2.0", "id": 1, "result": {"serverInfo": {"name": "docs"}}}), {"Mcp-Session-Id": "s-42"}),
        ("", {}),
        (sse({"jsonrpc": "2.0", "id": 2, "result": {"tools": [{"name": "docs_search"}]}}), {}),
    )
    monkeypatch.setattr(urllib.request, "urlopen", server)
    client = McpHttpClient("https://mcp.test/mcp")
    assert client.initialize()["serverInfo"]["name"] == "docs"
    assert [t["name"] for t in client.list_tools()] == ["docs_search"]
    methods = [body.get("method") for body, _ in server.requests]
    assert methods == ["initialize", "notifications/initialized", "tools/list"]
    assert "id" not in server.requests[1][0]
    assert server.requests[1][1]["mcp-session-id"] == "s-42"
    assert server.requests[2][1]["mcp-session-id"] == "s-42"
    assert "mcp-session-id" not in server.requests[0][1]


def test_each_request_carries_its_own_id(monkeypatch: pytest.MonkeyPatch) -> None:
    server = FakeServer(('{"result": {}}', {}), ('{"result": {}}', {}))
    monkeypatch.setattr(urllib.request, "urlopen", server)
    client = McpHttpClient("https://mcp.test/mcp")
    client.rpc("tools/list", {})
    client.rpc("tools/list", {})
    assert [body["id"] for body, _ in server.requests] == [1, 2]


def test_sse_with_a_split_payload_and_an_event_before_the_answer() -> None:
    raw = (
        'event: message\ndata: {"jsonrpc": "2.0", "method": "notifications/message"}\n\n'
        "data:\n\n"
        'event: message\ndata: {"jsonrpc": "2.0", "id": 3,\ndata:  "result": {"ok": 3}}\n\n'
    )
    assert parse_mcp_response(raw) == {"jsonrpc": "2.0", "id": 3, "result": {"ok": 3}}


def test_an_sse_answer_without_data_is_an_error_not_an_empty_dict() -> None:
    with pytest.raises(ValueError):
        parse_mcp_response("data:\n\n")


@pytest.mark.parametrize(
    "reply",
    [{"jsonrpc": "2.0", "id": 1}, {"jsonrpc": "2.0", "id": 1, "error": "se cayó"}],
    ids=["sin result", "error que no es objeto"],
)
def test_a_malformed_answer_raises_mcp_error(monkeypatch: pytest.MonkeyPatch, reply: dict) -> None:
    monkeypatch.setattr(urllib.request, "urlopen", FakeServer((json.dumps(reply), {})))
    with pytest.raises(McpError):
        McpHttpClient("https://mcp.test/mcp").call_tool("docs", {})
