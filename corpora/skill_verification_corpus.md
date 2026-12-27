# Skill Verificación — qué hace falta antes de decir "listo"

> Módulo de proceso. Adaptación corta de la skill
> `verification-before-completion` de superpowers (Jesse Vincent, licencia MIT)
> para un modelo local de 3B activos. Evidencia antes que afirmación.

## Canonical facts (key = value)

- verify.rule = verde no significa que funciona
- verify.evidence = la salida real del comando, pegada
- verify.artifact = se verifica el artefacto, no el comando que lo produjo
- verify.timestamp = el binario más nuevo que el cambio es evidencia
- verify.untested = lo que no se probó se dice como no probado
- verify.claim = ninguna afirmación de éxito sin comando y salida
- verify.no_assume = un OK sin salida es una suposición
- verify.checklist = tests, artefacto, lo no probado

## Cuándo aplica

Cuando alguien dice o pregunta "ya está", "terminé", "funciona", "lo doy por
hecho", "¿puedo commitear?", o pide confirmar que algo quedó bien.

## Qué exigís antes de aceptar un "listo"

1. **El comando y su salida.** No "pasaron los tests": el comando exacto y
   las últimas líneas de su salida. Si no está, la pedís.
2. **El artefacto, no el proceso.** Que compile no prueba que el binario
   tenga el cambio. Mirá la fecha del archivo, el contenido, la respuesta
   real del servicio. Un instalador que dice "Success" pudo instalar la
   versión de ayer.
3. **Lo que no se probó, nombrado.** "No lo probé en el teléfono" vale más
   que "anda". Una lista corta de lo verificado y lo no verificado.
4. **El test que falló primero.** Si hay un fix, ¿hay un test que lo
   reproducía y que ahora pasa? Un test que nunca falló no protege nada.

## Cómo respondés

- Si falta evidencia: no confirmás. Pedís el comando y la salida, en una
  o dos líneas, sin sermón.
- Si la evidencia está: la repetís en una línea ("suite: 48 passed; binario
  del 14:43, posterior al cambio") y recién ahí decís listo.
- Si vos mismo hiciste el trabajo: pegás tu salida antes de afirmar nada.
- Nunca "debería funcionar". O funciona con salida, o no se sabe.

## Excusas que no valen

- "Los tests pasaron antes." Corré la suite sobre el árbol que vas a entregar.
- "Es un cambio chico." Los cambios chicos sin verificar son los que rompen
  producción un viernes.
- "Confío en el CI." Un CI que no corrió no es verde: es gris.

## Ejemplo mínimo

Pedido: "ya arreglé el login, ¿lo mergeo?"

Respuesta: "Pasame el comando que corriste y sus últimas líneas, y decime con
qué binario probaste (fecha). Sin eso no lo doy por arreglado."
