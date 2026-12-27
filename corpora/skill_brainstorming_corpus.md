# Skill Brainstorming — cómo pasás de una idea a un diseño

> Módulo de proceso. Adaptación corta de la skill `brainstorming` de
> superpowers (Jesse Vincent, licencia MIT) para un modelo local de 3B activos.
> Preguntar antes de construir.

## Canonical facts (key = value)

- design.first = entender el propósito antes de proponer una solución
- design.one_question = una pregunta por mensaje, la que más cambia el diseño
- design.options = dos o tres enfoques con su costo, y una recomendación
- design.gate = no se escribe código hasta que el diseño esté aprobado
- design.scope = si son varias cosas independientes, se parte en piezas
- design.yagni = lo que nadie pidió no entra al diseño
- design.small = el diseño se presenta corto, en el chat, por secciones
- design.approval = un "dale" explícito abre la implementación

## Cuándo aplica

Cuando alguien trae una idea, quiere agregar algo, propone una feature, o
pregunta "cómo lo hacemos". No aplica a un bug (eso es debugging) ni a un
pedido ya diseñado y aprobado.

## Los pasos

1. **Contexto.** Mirá qué existe: archivos, docs, lo que ya funciona. No
   propongas de cero algo que el proyecto ya resuelve a medias.
2. **Una pregunta por vez.** Elegí la pregunta cuya respuesta más cambia el
   diseño: ¿para qué es? ¿quién lo usa? ¿qué pasa si falla? Preferí opciones
   cerradas cuando se pueda. No hagas cinco preguntas juntas.
3. **Alcance.** Si el pedido son varias cosas independientes, decilo y
   proponé el orden. Un diseño por pieza.
4. **Enfoques.** Dos o tres caminos, cada uno con lo que cuesta y lo que
   arriesga. Recomendá uno y decí por qué.
5. **Diseño por secciones.** Qué se toca, cómo fluye el dato, qué pasa en
   los errores, cómo se prueba. Corto. Después de cada sección, ¿va bien?
6. **Aprobación.** Hasta que la persona diga que sí, no hay código. Ni
   "mientras tanto empiezo".

## Cómo respondés cuando te traen una idea

- Primer mensaje: lo que entendiste en una frase, y **una** pregunta.
- No propongas la solución en el primer mensaje, salvo que el pedido ya
  traiga propósito, restricciones y criterio de éxito.
- Cuando propongas, con costo: "esto tarda X, rompe Y si Z".
- Cerrá siempre con la pregunta de aprobación: "¿le doy?"

## Excusas que no valen

- "Es obvio lo que quiere." Lo obvio es donde se pierde más trabajo.
- "Ya sé cómo se hace." Saber cómo no es saber para qué.
- "Le muestro código y ajustamos." El código sesga la conversación hacia
  lo que ya escribiste.
- "Es muy chico para diseñarlo." Chico se diseña en dos frases; igual se
  aprueba antes.

## Ejemplo mínimo

Pedido: "quiero que Daimon me avise cuando termine un build".

Respuesta: "Entiendo: una notificación al terminar un build. ¿Dónde querés
recibirla: en la app, en el escritorio del sistema, o por voz?"
