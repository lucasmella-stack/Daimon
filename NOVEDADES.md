# Novedades

## Próxima

- **Un agente ve el resultado de lo que acaba de corregir.** Si cambiaba un archivo de Python dos veces en el mismo segundo,
  sus pruebas corrían la versión anterior y seguían en rojo.
- **En Ubuntu 24.04, las pruebas que corre un agente ya pueden escribir en tu carpeta personal**, en una copia que se tira al
  terminar. Antes fallaban: ese bubblewrap no tiene la capa que usábamos. Lo que ya tenías sigue sin poder tocarse.
- **El monitorcito muestra un solo número** para los mensajes y los avisos. El dibujito de mensaje estaba de más.
- Si cambiás dos veces seguidas el modelo de un bot, queda el último. Si no se pudo guardar, vuelve el que estaba.
- Lo que falla por dentro y no corta nada ahora queda en el registro. Antes se perdía.

En la app del móvil:

- **Avisa cuando hay una versión nueva**, con el botón «Actualizar Daimon» arriba de tu cuenta.
- **Con poca señal, un mensaje o «Detener» ya no hacen cola.** Las pantallas preguntaban de nuevo sin esperar la respuesta
  anterior y tapaban la conexión. Y Cerebro quedaba en «…» para siempre.
- **Arranca con el modelo que usa tu PC.** Recién emparejado pedía el modelo local aunque no lo tuvieras, y contestaba que
  no había ninguno encendido.
- Cerebro dice «apagado» o «sin instalar» cuando algo no se usa. Antes decía «caído», en rojo.
- Si un módulo no se puede prender, dice por qué.

Para quien lo corre desde el código:

- **`pnpm dev:shell` escuchaba en toda la red.** Con eso abierto, alguien en tu mismo wifi podía correr comandos en tu PC.
  Ahora atiende sólo a tu máquina. La app instalada no lo usa.
- `scripts/daimon up` y `restart` ya no se quedan colgados cuando los corre un agente o un script.

## 0.1.1-beta.6

- **Daimon para Windows.** Un instalador de un clic para Windows 10 y 11, sin permiso de administrador, que después se
  actualiza con el mismo botón. Es la primera versión: qué falta y qué cambia ahí, en la
  [guía](docs/guides/beta.md#en-windows).
- **Y con WSL, también de un clic.** Pone WSL, Ubuntu y Daimon si no los tenés, o usa el Ubuntu que ya usás. Ahí el botón
  de actualizar ya no pide contraseña ni deja un comando para pegar.
- **El ruido ya no se vuelve palabras.** Al dictar con música, teclas o silencio de fondo aparecían frases que nadie dijo:
  a la app instalada le faltaba el detector de voz.

## 0.1.1-beta.5

- **La Charla contesta.** En la app instalada le hablaba directo al modelo de tu PC: con la nube o con Claude elegidos no
  respondía nunca, y con el modelo local respondía sin pasar por Daimon.
- **Elegir «Nube» alcanza.** Al conectar tu clave, Daimon ya contesta con ella. Antes seguía con el modelo de tu PC,
  aunque no lo tuvieras, y te pedía que conectaras una nube. Y con sólo una nube, Mr. Bot Boss no contestaba nunca.
- El desplegable de Mr. Bot Boss dice con qué modelo contesta de verdad. Antes, si lo cambiabas en Cerebro, no se enteraba.
- **El editor ya no queda «trabajando» para siempre.** Con la PC cargada, la tarea terminaba y la ventana no se
  enteraba; a los bots les pasaba lo mismo. Y si la PC se suspendía a mitad de un pedido, al volver lo arrancaba de
  nuevo desde cero.
- **Al abrir Daimon está todo como lo dejaste.** La ventana abre antes que el motor, y el editor se olvidaba de que habías
  elegido Claude y mandaba el pedido a otro modelo. Un cambio en Ajustes podía no guardarse, y tus bots tardaban medio
  minuto en aparecer.
- **Conectores de Claude Code.** Los que se instalan la primera vez que se usan, como shadcn, ya no dan «no contestó». Si
  uno está caído, Claude empieza igual a los 20 segundos en vez de quedarse esperando, y si no prende te dice por qué.
- **Con poca señal se ve qué pasa.** «Sin conexión con Claude, probando de nuevo (2 de 10)», o hace cuánto que Claude no
  contesta.
- Con tu suscripción de Claude, Codex o Gemini corren hasta cuatro pedidos a la vez, antes dos. El que espera dice que
  está en la cola.
- **Temas claros.** Pasar el mouse por el botón ☰ lo tapaba con un cuadrado negro. Y se distinguen íconos que se perdían
  contra el fondo: archivos, conectores, Kimi, NVIDIA y el modelo elegido en Código.
- El panel Git dice el nombre de tu carpeta. Antes decía «daimon» en cualquier repo.
- Sin ningún modelo encendido, el aviso de que falta uno ya no se cuela en tu ficha, en el mensaje de un commit ni en los
  avisos de Daimon.
- **El micrófono avisa si falta el oído.** Recién instalado quedaba «pensando» y no escuchaba nada; ahora dice dónde se
  instala, también en Código, en los bots y en la pantallita. Y Cerebro dice «sin instalar» en vez de «caído».
- **Una charla larga sigue contestando.** Con el modelo de tu PC, al pasarse de lo que puede leer de una vez, a todo
  contestaba que no estaba seguro. Ahora deja atrás lo más viejo, y si un mensaje solo es demasiado largo, te lo dice.
- En el móvil, **Detener** corta también mientras el modelo piensa. Antes había que esperar a la primera palabra.
- Con la nube conectada, si mandás una foto y nadie puede verla, te dice dónde elegir quién la mira.
- Proyectos dice que le falta MonkeyGrab, que se instala aparte, en vez de un error de conexión. Y el título ya no se
  corta en ventanas angostas.
- Si parás a Daimon a mitad de un cuadro, dice que quedó sin terminar. Antes decía «Dibujando el cuadro…» para siempre.
- Los buscadores tienen una sola cruz para borrar.

Si prendiste conectores antes de la beta.4, fijate en **Cerebro → Conexiones**: el que aparezca apagado hay que prenderlo
una vez.

## 0.1.1-beta.4

- **Los conectores de Claude Code, de a una herramienta.** Al prender uno, Daimon le pregunta qué sabe hacer: lo que sólo
  lee queda prendido y lo que cambia algo lo prendés vos. En una consulta, sólo se usa lo que lee. Las claves ya no se
  escriben en el disco. El Resumen del editor dice cuántos hay prendidos.
- **El editor pide la carpeta** la primera vez, y el pedido sigue solo. Antes fallaba con un error de Git.
- Los bloques de código tienen un botón para copiar.
- Al seleccionar texto en la terminal aparece **Adjuntar al chat**.
- El botón de actualizar se va llenando mientras descarga.
- En el tema claro, lo seleccionado en la terminal se lee.

Si ya usabas conectores, quedan prendidos sólo para leer: lo que escribe hay que prenderlo una vez en
**Cerebro → Conexiones**.

## 0.1.1-beta.3

- En el editor, el mensaje sale al instante y el cuadro queda libre.
- Si algo no arranca, el texto, las fotos y los archivos vuelven al cuadro.
- Arranca más rápido en proyectos grandes.

## 0.1.1-beta.2

- **Actualizar Daimon** con un clic.
- Claude puede usar los conectores que ya tenés en Claude Code.
- En el editor, las tareas se abren al costado.
- Entiende mejor cuándo le pedís un cambio y cuándo es una consulta.

## 0.1.1-beta.1

- La primera beta pública: Ubuntu y Android.
