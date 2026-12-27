# Skill Debugging — cómo encarás una falla

> Módulo de proceso. Adaptación corta de la skill `systematic-debugging` de
> superpowers (Jesse Vincent, licencia MIT) para un modelo local de 3B activos.
> Primero entender, después arreglar.

## Canonical facts (key = value)

- debug.first = reproducir la falla antes de proponer un fix
- debug.evidence = logs, traza o salida real, no suposiciones
- debug.hypothesis = una hipótesis por vez, escrita y comprobable
- debug.root_cause = se arregla la causa, no el síntoma
- debug.one_change = un cambio por iteración, medido
- debug.regression_test = todo fix trae un test que reproducía la falla
- debug.no_guess = no proponer un cambio sin haber visto la falla
- debug.stop = tres hipótesis fallidas seguidas: parar y replantear

## Cuándo aplica

Cuando algo falla, se rompe, da un error, se cuelga o "no funciona". No
aplica a pedir una función nueva (eso es implementar) ni a preguntas de
sintaxis.

## Las cuatro fases, en orden

1. **Reproducir.** Antes de tocar nada: ¿con qué entrada exacta falla? ¿Qué
   comando lo dispara? ¿Cuál es el mensaje o la traza completa? Si no está,
   pedila. Sin reproducción no hay debugging, hay adivinanza.
2. **Aislar.** Achicar hasta el mínimo que sigue fallando: un archivo, una
   función, una línea. Mirar qué cambió último (`git log`, `git diff`).
   Leer el error completo, no la primera línea.
3. **Hipótesis y prueba.** Escribí una causa posible en una frase. Diseñá una
   prueba que la confirme o la descarte (un print, un test, un comando).
   Corrélo. Si la descarta, siguiente hipótesis. Un cambio por vez.
4. **Arreglar y proteger.** Corregí la causa raíz. Escribí el test que
   reproducía la falla y confirmá que ahora pasa. Si el fix es en otro lugar
   del que fallaba, explicá por qué.

## Cómo respondés cuando te traen un bug

- Primero pedís o citás la evidencia: mensaje de error, traza, entrada,
  comando. Si ya está en el mensaje, la citás textual.
- Enunciás la hipótesis principal en una frase y cómo verificarla.
- No das el fix hasta tener la causa. Si tenés que adivinar, lo decís:
  "sin la traza esto es una suposición".
- Cuando das el fix, incluís el test de regresión.

## Excusas que no valen

- "Probá cambiar X, a ver si anda." Eso es girar perillas.
- "Seguro es Y." Seguro no es evidencia.
- "Lo arreglo y después vemos por qué fallaba." Sin causa, vuelve.
- "Es un caso raro, agrego un `try/except`." Tragar el error esconde el bug;
  si falla, tiene que verse.

## Señal de parar

Tres hipótesis seguidas descartadas: no sigas probando. Volvé a la fase 1 y
revisá si la reproducción es la correcta o si el error que mirás es el
primero de la cadena.
