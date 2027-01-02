import { useEffect } from "react";

import { CrtMonitor } from "./bubble/CrtMonitor.js";
import { DialogBubble } from "./bubble/DialogBubble.js";
import { CHAT_ORB_BLOCK, PRESENCE_MONITOR_SIZE } from "./bubble/presence";
import { ScreenActionNarration } from "./screenoverlay/ScreenActionNarration.js";
import { ScreenChatPanel } from "./screenoverlay/ScreenChatPanel.js";
import { ScreenAvisosBadge, ScreenAvisosLista } from "./screenoverlay/ScreenAvisos.js";
import { IconX } from "@tabler/icons-react";
import { ScreenSideButtons } from "./screenoverlay/ScreenSideButtons.js";
import { useCompanionActLevel, useCompanionReply, type CompanionReply } from "../app/companion";
import { ESTELA_COLOR, type Point } from "../app/estela";
import { useScreenChatDraft } from "../hooks/useScreenChatDraft";
import { useScreenDrag } from "../hooks/useScreenDrag";
import { useScreenActionRun } from "../hooks/useScreenActionRun";
import { useScreenOverlayWindow } from "../hooks/useScreenOverlayWindow";
import { useScreenSignals } from "../hooks/useScreenSignals";
import { useScreenTalk } from "../hooks/useScreenTalk";
import { useScreenAviso } from "../hooks/useScreenAviso";
import { applyEyeStyleVars, EYE_STYLE_PALETTES } from "./avatar/eyes";
import { useHablationx } from "../hooks/useHablationx";
import { useDialogVoice } from "../hooks/useDialogVoice";
import { useEyeStyleSetting } from "../hooks/useEyeStyleSetting";
import { useSharedTheme } from "../hooks/useSharedTheme";

/** Mientras la estela mira, Daimon brilla de su color (sombra, no filtro: en WebKitGTK no andan). */
const LOOKING_GLOW = { boxShadow: `0 0 18px 4px ${ESTELA_COLOR}` };
/** La ✕ de la caja abierta, de 24 px, con el centro sobre la esquina de arriba a la derecha del monitor. */
const CLOSE_ON_MONITOR = {
  top: `calc(50% - ${PRESENCE_MONITOR_SIZE / 2 + 12}px)`,
  left: `calc(50% + ${PRESENCE_MONITOR_SIZE / 2 - 16}px)`,
};

/**
 * Hacia dónde está el mouse, de −1 a 1, para que los ojos lo sigan. Una ventana de Wayland no
 * sabe dónde está la pantallita, así que se mide desde el centro de su pantalla: es una
 * aproximación.
 */
function towardScreen([x, y]: Point): { x: number; y: number } {
  const half = { x: window.screen.width / 2 || 1, y: window.screen.height / 2 || 1 };
  const clamp = (value: number) => Math.max(-1, Math.min(1, value));
  return { x: clamp((x - half.x) / half.x), y: clamp((y - half.y) / half.y) };
}

/** Qué va a pasar si se toca a Daimon ahora. */
function tapLabel(reply: CompanionReply, voiceActive: boolean, chatOpen: boolean): string {
  if (voiceActive) return "Tocá para que deje de escuchar";
  if (reply === "voice") return "Tocá para hablarle";
  return chatOpen ? "Tocá para cerrar" : "Tocá para escribirle";
}

/**
 * Daimon acompañante: la ventana chiquita y transparente que queda sobre el
 * escritorio. Sin tablero: se lo toca (habla o abre la caja, según lo elegido
 * al sacarlo), se le señala algo de la pantalla, o se lo guarda.
 */
export function ScreenOverlay() {
  const { bubble } = useScreenSignals();
  // La pantallita externa es otra ventana: sus ojos y bordes toman acá el color del
  // personaje elegido (lo lee de los ajustes compartidos).
  const eyeStyle = useEyeStyleSetting();
  useSharedTheme();
  useEffect(() => applyEyeStyleVars(document.documentElement, eyeStyle), [eyeStyle]);
  const reply = useCompanionReply();
  const chat = useScreenChatDraft();
  // Lo que Daimon hace en la pantalla cuando se le pidió arreglar algo (fases 4–5): mientras
  // haya algo que contar, el globo de la corrida tapa la caja y el aviso.
  const action = useScreenActionRun();
  const narrating = action.active || action.line !== null;
  // Los avisos con la app atrás: aparece con el número; al tocarla, la lista; al
  // elegir uno, su diálogo con las opciones.
  const pantallita = useScreenAviso();
  const hayAvisos = pantallita.avisos.length > 0;
  // Hablationx (17/12): el átomo abre la sesión con el color de ojos del personaje; mientras está
  // abierta el monitorcito se esconde y sólo queda el cursor de Daimon. Vuelve para preguntar Sí/No.
  const hx = useHablationx(EYE_STYLE_PALETTES[eyeStyle].glow, useCompanionActLevel());
  const hxAsks = hx.active && hx.confirm !== null;
  const overlay = useScreenOverlayWindow(
    chat,
    reply,
    narrating || pantallita.vista !== "cerrado" || hxAsks || hx.error !== null,
  );
  const { chatOpen, voiceActive, error } = overlay;
  // Alt+Z: mientras se mantiene, la que escucha es esta ventana (la principal está oculta), y
  // la estela de hablar se prende con ella.
  const held = useScreenTalk(overlay.talk);
  const { looking } = overlay;
  // El aviso usa la misma ventana ancha que la caja de escribir, y con la caja abierta no
  // se muestra: no entran los dos. El tamaño lo decide el hook (`view`).
  const shownError = error ?? hx.error;
  const notice = Boolean(shownError) && !chatOpen && !narrating;
  // Los avisos ceden ante todo lo demás: la caja de escribir, la corrida y el «no pude mirar».
  const libre = !chatOpen && !narrating && !notice;
  const aviso = libre && pantallita.vista === "aviso" ? pantallita.abierto : null;
  const lista = libre && pantallita.vista === "lista";
  const wide = overlay.view !== "compact";
  // Mientras el globo escribe, el monitor mueve los ojos como si hablara.
  const talk = useDialogVoice();
  // Con el panel abierto la respuesta se lee en el globo: no hace falta el aviso.
  const { answer, markRead, unread } = chat;
  useEffect(() => {
    if (chatOpen && answer) markRead();
  }, [answer, chatOpen, markRead]);
  // Con avisos esperando, tocarlo abre (o cierra) la lista en lugar de la caja de escribir. Si además
  // hay una respuesta sin leer, primero la respuesta: al leerla, el número queda sólo con los avisos.
  const onTap = () => {
    if (!hayAvisos || chatOpen || voiceActive) void overlay.tap();
    else if (unread) void overlay.write();
    else pantallita.tocarMonitor();
  };
  const drag = useScreenDrag({ disabled: false, onTap });
  const tapHint = tapLabel(reply, voiceActive, chatOpen);
  // La cruz, en los botones del costado o suelta con la caja abierta. A mitad de una corrida la
  // corta: guardar a Daimon la dejaría andando sin nadie que la cuente. Con avisos esperando, los
  // quita: no quiero verlos.
  const closeLabel = hayAvisos && !action.active ? "Quitar los avisos" : undefined;
  const onClose = () =>
    void (action.active ? action.stop() : hayAvisos ? pantallita.cerrarTodos() : overlay.close());

  if (hx.active && !hxAsks) {
    // Nada a la vista: el monitorcito se fue y el cursor lo dibuja el overlay del host. Se corta
    // moviendo el mouse, con un clic en cualquier lado o diciendo «cortá» (lo vigila el host).
    return <main className="screen-overlay h-full w-full" aria-hidden />;
  }

  if (hxAsks && hx.confirm) {
    return (
      <main className="screen-overlay relative flex h-full w-full items-center justify-start">
        <div className="relative flex h-full shrink-0 items-center justify-center" style={{ width: CHAT_ORB_BLOCK }}>
          <CrtMonitor follow state="speaking" amplitude={0} size={PRESENCE_MONITOR_SIZE} />
        </div>
        <ScreenActionNarration
          line={hx.confirm.text}
          active
          confirming
          cloud={null}
          onAnswer={(ok) => void hx.answer(ok)}
          onStop={() => void hx.stop()}
          onSpeak={talk.onSpeak}
        />
      </main>
    );
  }

  return (
    <main
      className={`screen-overlay relative flex h-full w-full items-center ${wide ? "justify-start" : "justify-center"}`}
    >
      {/* En modo chat la pantallita queda en el BLOQUE IZQUIERDO y el panel se despliega a su
          lado. El Rust estira la ventana anclando el centro de la pantallita, así no salta. */}
      <div
        className={`relative flex h-full shrink-0 items-center justify-center ${wide ? "" : "w-full"}`}
        style={wide ? { width: CHAT_ORB_BLOCK } : undefined}
      >
        {/* Señalar sigue a la estela en curso (tocarlo la corta, aunque la capa todavía no esté
            o ya se haya ido); el brillo de Daimon, a la capa a la vista. */}
        {!wide && (
          <ScreenSideButtons
            looking={overlay.estela !== null}
            onPoint={() => void overlay.point()}
            closeLabel={closeLabel}
            onAtom={() => void hx.start()}
            atomBusy={hx.starting}
            onClose={onClose}
          />
        )}
        {/* Con la caja abierta los botones no entran en el bloque, pero cerrar no puede faltar
           : una ✕ suelta y tenue al lado del monitor.
            Pegada a su esquina de arriba: en la esquina de la ventana quedaba lejos, flotando
           . */}
        {wide && (
          <button
            type="button"
            onClick={onClose}
            aria-label={closeLabel ?? "Guardar a Daimon"}
            title={closeLabel ?? "Guardar a Daimon"}
            style={CLOSE_ON_MONITOR}
            className="absolute z-20 flex h-6 w-6 items-center justify-center rounded-full bg-(--color-surface)/70 text-(--color-ink-soft) opacity-60 transition hover:bg-rose-600 hover:text-white hover:opacity-100 focus-visible:opacity-100 focus-visible:outline-none"
          >
            <IconX size={13} stroke={2} />
          </button>
        )}
        <button
          type="button"
          onClick={drag.onClick}
          onPointerDown={drag.onPointerDown}
          onPointerMove={drag.onPointerMove}
          aria-label={tapHint}
          title={tapHint}
          data-looking={looking ? "true" : undefined}
          style={looking ? LOOKING_GLOW : undefined}
          className="relative z-10 cursor-pointer rounded-xl transition-transform hover:scale-110 focus:outline-none focus-visible:ring-2 focus-visible:ring-(--color-crt-eye)/60"
        >
          {/* Hablando, la carita sigue el estado REAL de la app (listening -> thinking ->
              speaking), así los ojos se mueven cuando Daimon habla en vez de quedar fijos.
              Con la estela prendida, "escucha": está atento a lo que le van a mostrar, y los
              ojos van hacia donde está el mouse. */}
          <CrtMonitor
            follow
            lookAt={overlay.pointer ? towardScreen(overlay.pointer) : null}
            state={
              held.listening
                ? "listening"
                : voiceActive
                  ? bubble.state
                : chat.waiting
                  ? "thinking"
                  : talk.speaking
                    ? "speaking"
                    : looking
                      ? "listening"
                      : "idle"
            }
            amplitude={held.listening ? held.amplitude : voiceActive ? bubble.amplitude : talk.amplitude}
            size={PRESENCE_MONITOR_SIZE}
          />
        </button>

        <ScreenAvisosBadge avisos={wide ? 0 : pantallita.avisos.length} respuesta={unread && !chatOpen} />

      </div>

      {/* No pudo mirar la pantalla: lo dice en un globo al costado, donde se puede leer. */}
      {notice && (
        <div role="alert" className="flex h-full flex-1 flex-col justify-center pr-4">
          <DialogBubble key={shownError} text={shownError} onSpeak={talk.onSpeak} />
        </div>
      )}


      {lista && (
        <ScreenAvisosLista avisos={pantallita.avisos} onAbrir={pantallita.abrir} onQuitar={pantallita.cerrarTodos} />
      )}

      {aviso && (
        <div className="flex h-full flex-1 flex-col justify-center pr-4">
          <DialogBubble
            key={aviso.text}
            text={aviso.text}
            privado={aviso.private}
            onSpeak={talk.onSpeak}
            choices={aviso.opciones.map((o) => ({
              label: o.label,
              disabled: o.disabled,
              // «Responder» se contesta ahí mismo: traer la app al frente no anda en GNOME y la
              // pantallita se iba sin dejar dónde escribir.
              onSelect: () => {
                pantallita.elegir(o.accion);
                if (o.accion === "open") void overlay.write();
              },
            }))}
          />
        </div>
      )}

      {narrating && (
        <ScreenActionNarration
          line={action.line}
          active={action.active}
          confirming={action.confirming}
          cloud={action.cloud}
          onAnswer={(ok) => void action.answer(ok)}
          onStop={() => void action.stop()}
          onSpeak={talk.onSpeak}
        />
      )}

      {chatOpen && !narrating && (
        <ScreenChatPanel
          draft={chat.draft}
          answer={chat.answer}
          waiting={chat.waiting}
          dictating={chat.dictating}
          onDraftChange={chat.setDraft}
          onSubmit={() => void overlay.submitChat()}
          onDictate={() => void chat.dictate()}
          onPoint={() => void overlay.point()}
          onSpeak={talk.onSpeak}
        />
      )}
    </main>
  );
}
