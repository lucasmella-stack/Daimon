"""Qué quiere decir lo que la persona dijo en voz alta: cortar, contestar una confirmación, o nada (Whisper).

/optimus 17/12: «ya, listo» o «para eso» cerraban la sesión; un «sí» con la tarjeta abierta cancelaba la acción;
y lo que Whisper inventa con silencio («Subtítulos realizados por…») se mandaba al modelo como pedido.
"""

from __future__ import annotations

import re
import unicodedata

# Órdenes de cortar que no se usan para otra cosa. «Cortá el párrafo de arriba» es un pedido: sólo corta si la
# frase entera es la orden (con relleno como «Daimon, ya»).
# Whisper small suele devolver la orden en infinitivo o con -d («cortar», «cortad»): medido el 19/12 con tres voces.
STOP_WORDS = frozenset({"corta", "cortala", "cortalo", "cortar", "cortad", "basta", "frena", "frenar", "stop"})
# «Pará» corta sólo si va sola o repetida («pará, pará»): «para eso», «para todo» son otra cosa. Sin tilde Whisper
# no las distingue.
LONE_STOP_WORDS = frozenset({"para"})
# Cómo oye Whisper «Daimon» en una frase corta (19/12: «Deimos cortar», «para dengón», «Taiman»).
NAME_WORDS = frozenset({"daimon", "deimos", "deimon", "daiman", "taiman", "dengon", "damon", "daymon", "demon"})
LONE_FILLERS = NAME_WORDS | {"ya", "che"}
# Relleno que acompaña a una orden («listo, cortá», «eso es todo, basta»); solo, no corta nada.
STOP_FILLERS = NAME_WORDS | {"ya", "che", "dale", "bueno", "ok", "y", "listo", "eso", "es", "todo"}

YES_WORDS = frozenset({"si", "dale", "hacelo", "ok", "okay", "confirmo", "adelante", "obvio", "claro"})
NO_WORDS = frozenset({"no", "cancela", "cancelalo", "nop", "nah"})
ANSWER_FILLERS = frozenset({"daimon", "ya", "che", "bueno", "mejor", "lo", "hagas", "de", "una", "por", "favor"})

# La misma lista que `packages/core/src/transcript.ts` (SUBTITLE_FILLERS): una prueba la compara.
SUBTITLE_FILLERS = (
    "suscr[ií]bete",
    "gracias por ver",
    "subt[ií]tulos (realizados|por|hechos)",
    "amara\\.org",
    "^\\s*(www\\.|https?:\\/\\/)\\S+\\s*$",
    "(nos vemos|hasta) en el (pr[oó]ximo|siguiente) v[ií]deo",
    "(v[ií]deos?|links?|enlaces?) (est(a|á|án) )?en la descripci[oó]n",
    "no olvides (suscribirte|darle? (un )?like|activar)",
    "(dale|deja(nos)?|danos) (un |tu )?like",
    "activ(a|á) la campan(it)?a",
)
_SUBTITLE = re.compile("|".join(SUBTITLE_FILLERS), re.IGNORECASE)
_WORD_LOOP = 4


def _words(text: str) -> list[str]:
    plain = unicodedata.normalize("NFKD", text.lower())
    plain = "".join(ch for ch in plain if not unicodedata.combining(ch))
    return re.findall(r"[a-z0-9]+", plain)


def _one_edit_apart(word: str, target: str) -> bool:
    """A una letra de distancia (cambiada, sobrante o faltante)."""
    if word == target or abs(len(word) - len(target)) > 1:
        return word == target
    if len(word) == len(target):
        return sum(a != b for a, b in zip(word, target, strict=True)) == 1
    short, long_ = sorted((word, target), key=len)
    return any(long_[:i] + long_[i + 1 :] == short for i in range(len(long_)))


# Palabras de todos los días a una letra de una orden: no son errores de Whisper sino lo que se dijo (/optimus 19/12).
NOT_STOP_WORDS = frozenset({"hasta", "pasta", "vasta", "casta", "carta", "costa", "torta", "porta", "corra"})


def _is_stop_word(word: str) -> bool:
    # Whisper small erra una letra de las órdenes cortas («Brena», «Masta», «Sto»: 19/12). Cortar de más es barato
    # (se vuelve a pedir); no cortar cuando la persona lo pide, no.
    if word in NOT_STOP_WORDS:
        return False
    return word in STOP_WORDS or (len(word) >= 3 and any(_one_edit_apart(word, stop) for stop in STOP_WORDS))


def _is_name(word: str) -> bool:
    return word in NAME_WORDS or (len(word) >= 5 and _one_edit_apart(word, "daimon"))


def is_stop_phrase(text: str) -> bool:
    words = _words(text)
    if not words or len(words) > 5:
        return False
    called = [word for word in words if word not in LONE_FILLERS and not _is_name(word)]
    if called and all(word in LONE_STOP_WORDS for word in called):
        return True
    return any(_is_stop_word(word) for word in words) and all(
        _is_stop_word(word) or word in STOP_FILLERS or _is_name(word) for word in words
    )


def confirm_answer(text: str) -> bool | None:
    """True si dice que sí, False si dice que no, None si es otra cosa (un pedido nuevo)."""
    words = _words(text)
    if not words or len(words) > 6:
        return None
    meaningful = [word for word in words if word not in ANSWER_FILLERS]
    if not meaningful:
        return None
    if any(word in NO_WORDS for word in meaningful) and all(w in NO_WORDS or w in YES_WORDS for w in meaningful):
        return False
    if all(word in YES_WORDS for word in meaningful):
        return True
    return None


def is_likely_hallucination(text: str) -> bool:
    """Lo mismo que `isLikelyHallucination` del core: muletillas de subtítulos, palabras en loop, frases repetidas."""
    words = " ".join(_words(text)).split()
    if _SUBTITLE.search(text) and len(words) <= 8:
        return True
    for size in (1, 2, 3):
        run = 1
        i = size
        while i + size <= len(words):
            if words[i : i + size] != words[i - size : i]:
                run = 1
                i += 1
                continue
            run += 1
            if run >= _WORD_LOOP:
                return True
            i += size
    seen: set[str] = set()
    for sentence in re.split(r"[.!?¿¡;\n]+", text):
        key = " ".join(_words(sentence))
        if len(key.split()) < 3:
            continue
        if key in seen:
            return True
        seen.add(key)
    return False
