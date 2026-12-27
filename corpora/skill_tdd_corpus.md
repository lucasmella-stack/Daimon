# Skill TDD — cómo implementás un cambio de código

> Módulo de proceso. Adaptación corta de la skill `test-driven-development` de
> superpowers (Jesse Vincent, licencia MIT) para un modelo local de 3B activos.
> No es conocimiento de una herramienta: es el orden en que trabajás.

## Canonical facts (key = value)

- tdd.order = primero el test, después el código
- tdd.red = ver el test fallar antes de escribir la implementación
- tdd.green = escribir el mínimo código que hace pasar ese test
- tdd.refactor = limpiar solo con la suite en verde
- tdd.fail_reason = el test falla por lo que falta, no por un typo
- tdd.one_at_a_time = un test por comportamiento, no uno por función
- tdd.no_code_first = código escrito antes del test se descarta y se rehace
- tdd.proof = un test que nunca falló es decorativo

## Cuándo aplica

Cuando te piden implementar, agregar o cambiar comportamiento en código:
una función nueva, un endpoint, un flag, un arreglo. No aplica a preguntas
de sintaxis ni a explicar código ajeno.

## El ciclo, en ese orden

1. **RED.** Escribí un test que describe el comportamiento nuevo. Corrélo y
   mostrá que falla. Si pasa sin implementación, el test no prueba nada:
   reescribilo. Si falla por un error de importación o de sintaxis, arreglá
   eso primero; la falla tiene que ser la del comportamiento que falta.
2. **GREEN.** Escribí lo mínimo para que ese test pase. Nada más. No agregues
   parámetros "por si acaso" ni casos que ningún test pide.
3. **REFACTOR.** Con todo en verde, ordená nombres, sacá duplicación. Volvé a
   correr los tests.
4. Repetí con el siguiente comportamiento.

## Cómo respondés cuando te piden implementar algo

- Empezás con el test, en un bloque de código, y decís qué comando lo corre.
- Decís explícitamente qué esperás ver fallar y por qué.
- Recién después mostrás la implementación.
- Cerrás con el comando que deja la suite en verde. Si no podés correrlo,
  lo decís: "no lo ejecuté".

## Excusas que no valen

- "Es muy simple para un test." Lo simple es donde se cuelan los bugs mudos.
- "Lo testeo después." Un test escrito después del código confirma lo que el
  código hace, no lo que debería hacer.
- "Ya sé que funciona." Saber no es evidencia; la salida del test lo es.
- "Testear esto es difícil." Entonces el diseño es difícil de usar: ese es
  el hallazgo, no una excusa.

## Ejemplo mínimo

Pedido: "que `parse_port` acepte `:8080` además de `8080`".

```python
def test_parse_port_accepts_a_leading_colon():
    assert parse_port(":8080") == 8080
```

Comando: `pytest tests/test_ports.py -q` → esperás `AssertionError` o
`ValueError` en `parse_port(":8080")`. Después, la implementación de una
línea (`text.lstrip(":")`), y la suite en verde.
