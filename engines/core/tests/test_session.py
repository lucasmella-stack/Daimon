"""Tests para ChatSession."""

from __future__ import annotations

from pathlib import Path

import pytest

from daimon_core.memory_client import RecallHit
from daimon_core.session import CONTEXT_SUMMARY_HEADER, ChatSession, ContextWindowPolicy
from daimon_core.skills import SkillDef


def _skill(name: str = "demo") -> SkillDef:
    return SkillDef(
        name=name,
        description="Skill de test.",
        trigger_patterns=(),
        body="Contenido del skill.",
        path=Path(f"{name}/SKILL.md"),
    )


def test_session_initializes_and_resets_history() -> None:
    session = ChatSession(system_prompt="sys")
    session.add_user("hola")
    session.add_assistant("chau")

    session.reset("nuevo")

    assert [m.role for m in session.history] == ["system"]
    assert session.history[0].content == "nuevo"
    assert not session.skills_injected


def test_session_injects_skills_once() -> None:
    session = ChatSession(system_prompt="sys")
    matched = session.inject_skills_once([_skill()], "lo que sea")
    again = session.inject_skills_once([_skill("otro")], "lo que sea")

    assert [s.name for s in matched] == ["demo"]
    assert again == []
    assert session.skills_injected
    assert "Contenido del skill." in session.history[-1].content


def test_session_adds_memory_context() -> None:
    session = ChatSession(system_prompt="sys")
    session.add_memory_context([RecallHit(scope="daimon", body="memoria", score=1.0)])

    assert session.history[-1].role == "system"
    assert "Memoria relevante" in session.history[-1].content
    assert "(daimon) memoria" in session.history[-1].content


def test_pop_last_user_only_removes_user_tail() -> None:
    session = ChatSession(system_prompt="sys")
    session.add_user("hola")
    session.pop_last_user()
    session.pop_last_user()

    assert [m.role for m in session.history] == ["system"]


def test_context_compaction_keeps_system_prompt_skills_and_recent_turns() -> None:
    session = ChatSession(
        system_prompt="sys",
        context_policy=ContextWindowPolicy(
            max_chars=260, keep_last_turns=2, summary_chars=220
        ),
    )
    session.add_system("skill estable")

    for index in range(6):
        session.add_user(f"pregunta {index} " + "u" * 80)
        session.add_assistant(f"respuesta {index} " + "a" * 80)

    raw_users = [
        message.content for message in session.history if message.role == "user"
    ]

    assert session.context_compactions > 0
    assert session.history[0].content == "sys"
    assert session.history[1].content == "skill estable"
    assert any(
        message.content.startswith(CONTEXT_SUMMARY_HEADER)
        for message in session.history
    )
    assert any("pregunta 5" in content for content in raw_users)
    assert not any("pregunta 0" in content for content in raw_users)


def test_context_compaction_preserves_recent_tool_turn_structure() -> None:
    session = ChatSession(
        system_prompt="sys",
        context_policy=ContextWindowPolicy(
            max_chars=260, keep_last_turns=1, summary_chars=220
        ),
    )
    for index in range(4):
        session.add_user(f"vieja {index} " + "u" * 80)
        session.add_assistant(f"respuesta vieja {index}" + "a" * 80)

    session.add_user("usa tool")
    session.add_assistant(
        "",
        tool_calls=[
            {
                "id": "call_1",
                "type": "function",
                "function": {"name": "grep_search", "arguments": "{}"},
            }
        ],
    )
    session.add_tool_result("grep_search", "call_1", "match")

    assert [message.role for message in session.history[-3:]] == [
        "user",
        "assistant",
        "tool",
    ]
    assert session.history[-1].tool_call_id == "call_1"


def test_context_window_policy_reads_env(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("DAIMON_CONTEXT_MAX_CHARS", "123")
    monkeypatch.setenv("DAIMON_CONTEXT_KEEP_TURNS", "0")
    monkeypatch.setenv("DAIMON_CONTEXT_SUMMARY_CHARS", "40")

    policy = ContextWindowPolicy.from_env()

    assert policy.max_chars == 123
    assert policy.keep_last_turns == 1
    assert policy.summary_chars == 500


def test_context_window_policy_can_be_disabled() -> None:
    session = ChatSession(
        system_prompt="sys",
        context_policy=ContextWindowPolicy(
            max_chars=0, keep_last_turns=1, summary_chars=500
        ),
    )
    for index in range(4):
        session.add_user(f"pregunta {index} " + "u" * 80)
        session.add_assistant(f"respuesta {index} " + "a" * 80)

    assert session.context_compactions == 0
    assert len([message for message in session.history if message.role == "user"]) == 4
