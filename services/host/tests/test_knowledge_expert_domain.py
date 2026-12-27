"""Un spore de conocimiento entra como texto con el nombre con que lo ruteó host-rs.

`git` es un spore determinístico (fixture del trie) y el manual de git va en `git_manual`.
Hasta el 5/11 el nombre se traducía para buscar su estado KV (combo_git.bin); los estados se
sacaron y el manual entra como texto.
"""

from __future__ import annotations

from daimon_host import chat_pipeline as cp
from daimon_host.backends import ChatMessage


def test_the_routed_manual_goes_in_as_text(monkeypatch):
    monkeypatch.setattr(cp, "_fetch_tool_knowledge", lambda _q: ("git reset --soft HEAD~1", "git_manual"))
    msgs, routed = cp._inject_knowledge([ChatMessage(role="user", content="¿cómo deshago el último commit?")])
    assert "git reset --soft HEAD~1" in msgs[0].content
    assert routed == "git_manual"
