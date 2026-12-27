"""Lo que el host le dice a la persona antes de la respuesta del modelo, sin que salga dos veces.

El reloj corrige un día mal afirmado en un mensaje que además pide otra cosa («Como hoy es lunes,
arranco la dieta. ¿Qué desayuno?»). La corrección la escribe el host adelante, porque el modelo
chico le da la razón a quien escribe. Para que después no la contradiga se le pide que empiece su
respuesta con ese mismo aviso, y lo hace casi siempre (medido el 29/11/2026: lo copió 20 de 20
veces, y con el aviso al principio no volvió a dar por cierto el día equivocado). Acá se saca esa
copia: el aviso queda una vez, lo haya repetido el modelo o no.
"""

from __future__ import annotations


class WithoutRepeat:
    """Filtra, de un texto que llega por partes, el aviso repetido al principio.

    Mientras lo recibido todavía puede ser el comienzo del aviso, no suelta nada. Si resulta ser el
    aviso entero, lo descarta junto con los espacios que le siguen; si se aparta, suelta todo lo
    retenido tal cual.

    Si el texto termina mientras todavía retiene algo, eso es un comienzo del aviso (una respuesta
    cortada a la mitad): no agrega nada a lo que el host ya escribió y se pierde a propósito.
    """

    def __init__(self, said: str) -> None:
        self._said = said.strip()
        self._held = ""
        self._state = "matching"  # matching → (skipping_space →) passing

    def feed(self, delta: str) -> str:
        if self._state == "passing":
            return delta
        if self._state == "skipping_space":
            rest = delta.lstrip()
            if rest:
                self._state = "passing"
            return rest
        self._held += delta
        seen = self._held.lstrip()
        if len(seen) < len(self._said):
            if self._said.startswith(seen):
                return ""
        elif seen.startswith(self._said):
            self._held = ""
            self._state = "skipping_space"
            return self.feed(seen[len(self._said) :])
        self._state = "passing"
        held, self._held = self._held, ""
        return held


def with_said_first(said: str, reply: str) -> str:
    """La respuesta con el aviso adelante, una sola vez."""
    said = said.strip()
    skip = WithoutRepeat(said)
    rest = skip.feed(reply).strip()
    return f"{said}\n\n{rest}" if rest else said
