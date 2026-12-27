"""La edición tolerante: lo que el modelo chico erra en los espacios no le cuesta un paso,
y lo que no se encuentra vuelve con el fragmento más parecido."""

from __future__ import annotations

import pytest

from daimon_host.agents.tolerant_edit import EditNotApplied, apply_edit

CODE = (
    "class Calc:\n    def add(self, a, b):\n        return a - b\n\n    def sub(self, a, b):\n        return a - b  \n"
)


def test_an_exact_match_is_replaced_as_is():
    done = apply_edit(CODE, "def add(self, a, b):\n        return a - b", "def add(self, a, b):\n        return a + b")
    assert "return a + b" in done.text and done.how == ""


def test_trailing_spaces_in_the_file_do_not_break_the_match():
    # `sub` termina con dos espacios que el modelo no ve.
    done = apply_edit(
        CODE, "    def sub(self, a, b):\n        return a - b\n", "    def sub(self, a, b):\n        return a - b + 0\n"
    )
    assert done.text.endswith("        return a - b + 0\n")
    assert "espacios al final" in done.how


def test_missing_indentation_is_put_back_on_the_new_lines():
    done = apply_edit(CODE, "def add(self, a, b):\n    return a - b", "def add(self, a, b):\n    return a + b")
    assert "    def add(self, a, b):\n        return a + b\n" in done.text
    assert "sangría" in done.how


def test_curly_quotes_and_dashes_count_as_plain_ones():
    text = 'msg = "hola - chau"\n'
    done = apply_edit(text, "msg = \u201chola \u2013 chau\u201d", 'msg = "hola"')
    assert done.text == 'msg = "hola"\n'


def test_blank_lines_around_the_old_text_are_ignored():
    done = apply_edit(
        CODE, "\n    def sub(self, a, b):\n        return a - b\n\n", "    def sub(self, a, b):\n        return b - a\n"
    )
    assert "return b - a" in done.text


def test_a_tolerant_match_that_is_ambiguous_is_refused():
    text = "if x:\n    y = 1\nif z:\n    y = 1\n"
    with pytest.raises(EditNotApplied, match="2 veces"):
        apply_edit(text, "        y = 1", "        y = 2")


def test_a_missing_text_comes_back_with_the_closest_lines():
    with pytest.raises(EditNotApplied) as raised:
        apply_edit(CODE, "    def add(self, a, c):\n        return a - c\n", "x")
    message = str(raised.value)
    assert "def add(self, a, b):" in message
    assert "línea 2" in message


def test_nothing_similar_says_so_without_inventing():
    with pytest.raises(EditNotApplied) as raised:
        apply_edit(CODE, "import totalmente_distinto\n", "x")
    assert "parecido" not in str(raised.value)


def test_it_says_when_the_new_text_is_already_there():
    with pytest.raises(EditNotApplied, match="ya está"):
        apply_edit("def f():\n    return 2\n", "def f():\n    return 1\n", "def f():\n    return 2\n")


def test_crlf_files_keep_their_line_endings():
    text = "a = 1\r\nb = 2\r\n"
    done = apply_edit(text, "a = 1  \nb = 2", "a = 10\nb = 20")
    assert done.text == "a = 10\r\nb = 20\r\n"


def test_a_tolerant_deletion_removes_the_lines():
    done = apply_edit(CODE, "def sub(self, a, b):\n    return a - b", "")
    assert "sub" not in done.text
    assert done.text.startswith("class Calc:\n    def add")


def test_blank_edges_dropped_from_old_are_dropped_from_new_too():
    # Medido sobre el repo: sin esto, la línea en blanco del borde quedaba duplicada.
    text = "a = 1\n\ndef f():\n    return 1\n"
    done = apply_edit(text, "\n\n\ndef f():\n    return 1", "\n\n\ndef f():\n    return 2")
    assert done.text == "a = 1\n\ndef f():\n    return 2\n"
