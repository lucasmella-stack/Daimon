"""El recorte del árbol de accesibilidad que lee el modelo del navegador."""

from __future__ import annotations

from daimon_host.browser_tree import MAX_LINE_CHARS, compact_tree

TREE = """- generic [active] [ref=e1] [box=0,0,1280,800]:
  - banner [ref=e2] [box=0,0,1280,60]:
    - link "Inicio" [ref=e3] [cursor=pointer] [box=10,10,50,20]:
      - /url: /inicio
  - generic [ref=e4] [box=0,60,1280,5000]:
    - heading "Dólar blue" [level=1] [ref=e5] [box=10,80,400,40]
    - paragraph [ref=e6] [box=10,130,600,20]: Compra $1.550
    - paragraph [ref=e7] [box=10,3000,600,20]: Mucho más abajo
      - link "Hijo de lo de abajo" [ref=e8] [box=10,3000,100,20]
  - dialog "Usamos cookies" [active] [ref=e9] [box=300,200,600,300]:
    - button "Rechazar todo" [ref=e10] [cursor=pointer] [box=320,400,200,40]
    - button "Aceptar todo" [ref=e11] [box=560,400,200,40]
  - dialog "Escondido" [ref=e12] [box=0,1711,1280,0]:
    - button "No se ve" [ref=e13] [box=0,1711,10,0]"""


def test_keeps_what_is_near_the_screen_and_drops_boxes_and_urls() -> None:
    out = compact_tree(TREE, 800)
    assert '- link "Inicio" [ref=e3]' in out and "Compra $1.550" in out
    assert "[box=" not in out and "/url:" not in out and "[cursor=pointer]" not in out


def test_what_is_far_below_goes_with_its_children() -> None:
    out = compact_tree(TREE, 800)
    assert "Mucho más abajo" not in out and "Hijo de lo de abajo" not in out


def test_an_open_dialog_goes_first_and_a_zero_size_one_is_dropped() -> None:
    out = compact_tree(TREE, 800)
    assert out.startswith('Diálogo abierto (cerralo primero):\n- dialog "Usamos cookies" [active] [ref=e9]:')
    assert '  - button "Rechazar todo" [ref=e10]' in out.split("\n\n")[0]
    assert "No se ve" not in out and "Escondido" not in out


def test_empty_wrappers_are_dropped() -> None:
    out = compact_tree(TREE, 800)
    assert "[ref=e4]" not in out and "[ref=e1]" not in out


def test_long_lines_and_long_pages_are_cut_and_say_so() -> None:
    long = "- paragraph [ref=e2] [box=0,0,10,10]: " + "a" * 2000
    assert len(compact_tree(long, 800).splitlines()[0]) <= MAX_LINE_CHARS + 1
    many = "\n".join(f'- link "Link {i}" [ref=e{i}] [box=0,{i % 700},10,10]' for i in range(3000))
    out = compact_tree(many, 800, max_chars=1000)
    assert len(out) <= 1000 + 80 and out.endswith("(recortado: lo que sigue se ve bajando con scroll)")


def test_a_tree_without_boxes_passes_whole() -> None:
    assert compact_tree('- button "Ok" [ref=e1]', 800) == '- button "Ok" [ref=e1]'
