import { useEffect, useRef, useState } from "react";
import { NumeroAvisos } from "./bubble/NumeroAvisos";
import { motion, AnimatePresence } from "framer-motion";
import { IconCamera, IconVideo, IconDeviceDesktop, IconMessageCircle, IconMoon, IconPin, IconPlayerStopFilled, IconSun, IconX } from "@tabler/icons-react";
import type { BubbleState } from "@daimon/core";
import type { ProactiveNotification } from "../app/proactive";
import type { ChatTurnPhase } from "../hooks/useChat";
import type { DockedCorner } from "../app/settingsTypes";
import { CrtMonitor } from "./bubble/CrtMonitor.js";
import { PRESENCE_MONITOR_SIZE } from "./bubble/presence";
import { AvisoCaja } from "./bubble/AvisoCaja.js";

export type BubbleMode = 'chat' | 'screen-share';

interface BubbleCompanionProps {
  state: BubbleState;
  amplitude: number;
  mode: BubbleMode;
  phase?: ChatTurnPhase;
  phaseLabel?: string;
  dockedCorner: DockedCorner;
  onAnchorCorner: (corner: DockedCorner) => void;
  onCaptureScreen: () => void;
  onToggleRealtimeShare: () => void;
  onCloseDock: () => void;
  realtimeActive?: boolean;
  uiTheme: 'light' | 'dark';
  onToggleUiTheme: () => void;
  onOpenShareChat: () => void;
  proactiveNotifications?: ProactiveNotification[];
  onDismissProactive?: (id: string) => void;
  onOpenProactive?: (id: string) => void;
  /** «Sí, hacelo» en un aviso del traje: reinicia o recalibra lo que ofrece. */
  onActProactive?: (id: string) => void;
}

const CORNER_CLASSES: Record<DockedCorner, string> = {
  'bottom-right': 'bottom-6 right-6',
  'bottom-left':  'bottom-6 left-6',
  'top-right':    'top-6 right-6',
  'top-left':     'top-6 left-6',
};

export function BubbleCompanion({
  state,
  amplitude,
  mode,
  phase,
  phaseLabel,
  dockedCorner,
  onAnchorCorner,
  onCaptureScreen,
  onToggleRealtimeShare,
  onCloseDock,
  realtimeActive = false,
  uiTheme,
  onToggleUiTheme,
  onOpenShareChat,
  proactiveNotifications = [],
  onDismissProactive,
  onOpenProactive,
  onActProactive,
}: BubbleCompanionProps) {
  return (
    <AnimatePresence mode="wait">
      {mode === 'chat' && proactiveNotifications.length > 0 && (
        <ProactiveDock
          key="proactive"
          state={state}
          amplitude={amplitude}
          dockedCorner={dockedCorner}
          notifications={proactiveNotifications}
          onDismiss={onDismissProactive}
          onOpen={onOpenProactive}
          onAct={onActProactive}
        />
      )}
      {mode === 'screen-share' && (
        <ScreenShareDock
          key="screenshare"
          state={state}
          amplitude={amplitude}
          phase={phase}
          phaseLabel={phaseLabel}
          dockedCorner={dockedCorner}
          onAnchorCorner={onAnchorCorner}
          onCaptureScreen={onCaptureScreen}
          onToggleRealtimeShare={onToggleRealtimeShare}
          onCloseDock={onCloseDock}
          realtimeActive={realtimeActive}
          uiTheme={uiTheme}
          onToggleUiTheme={onToggleUiTheme}
          onOpenShareChat={onOpenShareChat}
        />
      )}
      {/* En chat normal solo aparece la pantallita flotante si hay algo proactivo
          pendiente. La voz sigue viviendo en el input para evitar duplicar
          controles. */}
    </AnimatePresence>
  );
}

/**
 * El monitorcito con lo que Daimon tiene para decir: la misma caja de diálogo del chat, con las
 * opciones adentro, al lado del monitor. El número sobre el monitor es el iconito de notificación;
 * tocar el monitor esconde o vuelve a mostrar la caja.
 */
function ProactiveDock({
  state,
  amplitude,
  dockedCorner,
  notifications,
  onDismiss,
  onOpen,
  onAct,
}: {
  state: BubbleState;
  amplitude: number;
  dockedCorner: DockedCorner;
  notifications: ProactiveNotification[];
  onDismiss?: (id: string) => void;
  onOpen?: (id: string) => void;
  onAct?: (id: string) => void;
}) {
  const [open, setOpen] = useState(true);
  const latest = notifications[notifications.length - 1];
  // Un aviso nuevo vuelve a abrir la caja aunque la anterior se haya escondido.
  useEffect(() => setOpen(true), [latest?.id]);
  if (!latest) return null;
  const arriba = dockedCorner.startsWith("bottom");
  const derecha = dockedCorner.endsWith("right");

  const caja = open && <AvisoCaja aviso={latest} onAct={onAct} onDismiss={onDismiss} onOpen={onOpen} />;

  return (
    <motion.div
      key={latest.id}
      className={`fixed z-40 flex flex-col gap-2 ${derecha ? "items-end" : "items-start"} ${CORNER_CLASSES[dockedCorner]}`}
      initial={{ scale: 0.75, opacity: 0, y: 12 }}
      animate={{ scale: 1, opacity: 1, y: 0 }}
      exit={{ scale: 0.75, opacity: 0, y: 12 }}
      transition={{ type: "spring", stiffness: 300, damping: 24 }}
    >
      {arriba && caja}
      <button
        type="button"
        onClick={() => setOpen(value => !value)}
        aria-expanded={open}
        className="relative cursor-pointer outline-none"
        aria-label={`${notifications.length} notificaciones proactivas`}
      >
        <CrtMonitor state={state} amplitude={amplitude} size={PRESENCE_MONITOR_SIZE} />
        <NumeroAvisos cuantos={notifications.length} className="absolute -right-1 -top-1" />
      </button>
      {!arriba && caja}
    </motion.div>
  );
}

/** Bottom voice dock for advanced chat.  The message list remains the primary
 * surface: this control never covers it or introduces a second dark backdrop. */
export function VoiceOverlay({
  state, amplitude, transcript, onClick, camera,
}: {
  state: BubbleState;
  amplitude: number;
  transcript?: string;
  onClick: () => void;
  /** Que Daimon te vea: la cámara que haya (el celular conectado, la de la notebook). */
  camera?: { active: boolean; onToggle: () => void };
}) {
  return (
    <motion.div
      className="relative z-20 flex shrink-0 flex-col items-center px-4 pb-1 pt-1"
      initial={{ opacity: 0 }}
      animate={{ opacity: 1 }}
      exit={{ opacity: 0 }}
      transition={{ duration: 0.25 }}
    >
      {transcript && (
        <p
          className="mb-1 max-w-2xl text-center text-xs text-ink-soft"
          aria-live="polite"
          aria-atomic="true"
        >
          {transcript}
        </p>
      )}
      <div className="relative">
      {/* Al costado del monitor, sin moverlo del centro. */}
      {camera && (
        <button
          type="button"
          onClick={camera.onToggle}
          aria-pressed={camera.active}
          title={camera.active ? "Dejar de mostrarte" : "Que Daimon te vea (cámara)"}
          aria-label={camera.active ? "Dejar de mostrarte" : "Que Daimon te vea (cámara)"}
          className={`press absolute right-full top-1/2 mr-4 flex h-9 w-9 -translate-y-1/2 items-center justify-center rounded-full ${
            camera.active ? "text-emerald-400" : "text-ink-faint hover:bg-field hover:text-ink-soft"
          }`}
        >
          <IconVideo size={20} stroke={1.75} />
        </button>
      )}
      <motion.button
        type="button"
        onClick={onClick}
        className="cursor-pointer rounded-xl bg-transparent p-0 outline-none focus-visible:ring-2 focus-visible:ring-(--color-brand)/55"
        initial={{ scale: 0.8, opacity: 0 }}
        animate={{ scale: 1, opacity: 1 }}
        exit={{ scale: 0.8, opacity: 0 }}
        transition={{ type: "spring", stiffness: 280, damping: 22 }}
        whileTap={{ scale: 0.96 }}
        aria-label="Cerrar modo voz"
        title="Cerrar modo voz"
      >
        <CrtMonitor follow state={state} amplitude={amplitude} size={PRESENCE_MONITOR_SIZE} />
      </motion.button>
      </div>
    </motion.div>
  );
}

// ─── Screen share dock ────────────────────────────────────────────────────────

function ScreenShareDock({
  state, amplitude, dockedCorner,
  phase, phaseLabel,
  onAnchorCorner, onCaptureScreen, onToggleRealtimeShare, realtimeActive,
  onCloseDock, uiTheme, onToggleUiTheme, onOpenShareChat,
}: {
  state: BubbleState; amplitude: number;
  phase?: ChatTurnPhase;
  phaseLabel?: string;
  dockedCorner: DockedCorner;
  onAnchorCorner: (c: DockedCorner) => void;
  onCaptureScreen: () => void;
  onToggleRealtimeShare: () => void;
  onCloseDock: () => void;
  realtimeActive: boolean;
  uiTheme: 'light' | 'dark';
  onToggleUiTheme: () => void;
  onOpenShareChat: () => void;
}) {
  const [menuOpen, setMenuOpen] = useState(false);
  const [baseAngle, setBaseAngle] = useState(-90);
  const constraintsRef = useRef<HTMLDivElement | null>(null);
  const screenRef = useRef<HTMLDivElement | null>(null);

  const openMenu = () => {
    // El arco del mando apunta hacia el centro de la pantalla, asi nunca se
    // sale del viewport aunque la pantallita viva en un borde.
    const rect = screenRef.current?.getBoundingClientRect();
    if (rect) {
      const cx = rect.left + rect.width / 2;
      const cy = rect.top + rect.height / 2;
      const angle = Math.atan2(window.innerHeight / 2 - cy, window.innerWidth / 2 - cx);
      setBaseAngle((angle * 180) / Math.PI);
    }
    setMenuOpen(v => !v);
  };

  const anchorNearestCorner = () => {
    const rect = screenRef.current?.getBoundingClientRect();
    const cx = (rect?.left ?? 0) + 44;
    const cy = (rect?.top ?? 0) + 44;
    const corner: DockedCorner = `${cy < window.innerHeight / 2 ? 'top' : 'bottom'}-${cx < window.innerWidth / 2 ? 'left' : 'right'}`;
    setMenuOpen(false);
    onAnchorCorner(corner);
  };

  return (
    <>
      {/* Limite de arrastre: la pantallita puede recorrer toda la pantalla pero
          jamas salir de ella (el bug del "desaparece" era left/top manual
          sumado al transform del drag). */}
      <div ref={constraintsRef} className="pointer-events-none fixed inset-2 z-30" />
      <motion.div
        key={dockedCorner}
        ref={screenRef}
        className={`fixed z-40 ${CORNER_CLASSES[dockedCorner]}`}
        drag
        dragMomentum={false}
        dragElastic={0.08}
        dragConstraints={constraintsRef}
        initial={{ scale: 0, opacity: 0 }}
        animate={{ scale: 1, opacity: 1 }}
        exit={{ scale: 0, opacity: 0 }}
        transition={{ type: "spring", stiffness: 300, damping: 24 }}
      >
        <motion.button
          type="button"
          onClick={openMenu}
          className="cursor-pointer outline-none"
          whileHover={{ scale: 1.06 }}
          whileTap={{ scale: 0.94 }}
          aria-label="Opciones de pantallita"
        >
          <CrtMonitor state={state} amplitude={amplitude} size={88} />
          {phaseLabel && phase && phase !== 'idle' && (
            <span className="absolute -bottom-2 left-1/2 max-w-28 -translate-x-1/2 truncate rounded-full border border-edge bg-surface-raised/90 px-2 py-0.5 text-2xs font-medium text-ink-faint shadow-[0_8px_20px_rgba(0,0,0,0.35)]">
              {phaseLabel}
            </span>
          )}
          {realtimeActive && (
            <span className="absolute -top-1 -right-1 h-3 w-3 rounded-full bg-emerald-400 shadow-[0_0_6px_rgba(52,211,153,0.8)]" />
          )}
        </motion.button>
        <button
          type="button"
          onClick={(event) => {
            event.stopPropagation();
            onCloseDock();
          }}
          aria-label="Cerrar pantallita y apagar voz"
          title="Cerrar pantallita y apagar voz"
          className="absolute -right-1.5 -top-1.5 z-10 flex h-7 w-7 items-center justify-center rounded-lg border border-rose-300/25 bg-rose-500/20 text-rose-100 shadow-[0_8px_18px_rgba(0,0,0,0.35)] transition hover:bg-rose-500/35"
        >
          <IconX size={14} stroke={2.4} />
        </button>

        <AnimatePresence>
          {menuOpen && (
            <RadialMenu
              baseAngle={baseAngle}
              realtimeActive={realtimeActive}
              uiTheme={uiTheme}
              onCapture={() => { setMenuOpen(false); onCaptureScreen(); }}
              onRealtime={() => { setMenuOpen(false); onToggleRealtimeShare(); }}
              onToggleUiTheme={() => { setMenuOpen(false); onToggleUiTheme(); }}
              onOpenShareChat={() => { setMenuOpen(false); onOpenShareChat(); }}
              onAnchor={anchorNearestCorner}
              onClose={onCloseDock}
            />
          )}
        </AnimatePresence>
      </motion.div>
    </>
  );
}

// ─── Radial command ring ──────────────────────────────────────────────────────

// Radio del arco y separación entre botones. Amplios a propósito: apretados se
// tocaban entre sí y con la pantallita, y con el dedo o el mouse en movimiento
// era fácil pulsar el de al lado.
const RING_RADIUS = 118;
const RING_SPREAD = 34; // grados entre botones del arco
const BUTTON_SIZE = 44; // px; el `animate` los centra restando la mitad

function RadialMenu({
  baseAngle, realtimeActive, uiTheme, onCapture, onRealtime, onToggleUiTheme, onOpenShareChat, onAnchor, onClose,
}: {
  baseAngle: number;
  realtimeActive: boolean;
  uiTheme: 'light' | 'dark';
  onCapture: () => void;
  onRealtime: () => void;
  onToggleUiTheme: () => void;
  onOpenShareChat: () => void;
  onAnchor: () => void;
  onClose: () => void;
}) {
  const items = [
    { icon: <IconMessageCircle size={17} />, label: "Chat sobre la pantalla", onClick: onOpenShareChat, active: false },
    { icon: <IconCamera size={17} />, label: "Capturar pantalla", onClick: onCapture, active: false },
    {
      icon: realtimeActive ? <IconPlayerStopFilled size={17} /> : <IconDeviceDesktop size={17} />,
      label: realtimeActive ? "Dejar de ver la pantalla" : "Ver pantalla en vivo",
      onClick: onRealtime,
      active: realtimeActive,
    },
    {
      icon: uiTheme === 'light' ? <IconMoon size={17} /> : <IconSun size={17} />,
      label: uiTheme === 'light' ? "Oscurecer interfaz" : "Iluminar interfaz",
      onClick: onToggleUiTheme,
      active: false,
    },
    { icon: <IconPin size={17} />, label: "Anclar a la esquina", onClick: onAnchor, active: false },
    { icon: <IconX size={17} />, label: "Cerrar pantallita", onClick: onClose, active: false },
  ];
  const first = baseAngle - (RING_SPREAD * (items.length - 1)) / 2;

  // Sin riel de fondo: ese cuadrado azul brillante detrás de la pantallita no
  // era una superficie, era decoración — y encima competía con el propio
  // monitor, que es la marca. Los botones se sostienen solos.
  return (
    <div className="pointer-events-none absolute inset-0">
      {items.map((item, i) => {
        const a = ((first + i * RING_SPREAD) * Math.PI) / 180;
        const x = Math.cos(a) * RING_RADIUS;
        const y = Math.sin(a) * RING_RADIUS;
        return (
          <motion.button
            key={item.label}
            type="button"
            title={item.label}
            aria-label={item.label}
            onClick={item.onClick}
            // Cuadrado de esquinas redondeadas, como el globo de tus mensajes:
            // la geometría de daimon es esa, no el círculo.
            style={{ width: BUTTON_SIZE, height: BUTTON_SIZE }}
            // Mismo halo que la pantallita de afuera: el humo rosa del
            // compositor, no una sombra negra.
            className={`pointer-events-auto absolute left-1/2 top-1/2 flex items-center justify-center rounded-2xl border backdrop-blur transition-colors ${
              item.active
                ? 'border-emerald-400/50 bg-emerald-500/20 text-emerald-300'
                : 'border-(--color-crt-eye-glow)/70 bg-surface-raised/95 text-ink-soft hover:border-(--color-crt-eye-glow) hover:text-ink'
            }`}
            initial={{ x: 0, y: 0, opacity: 0, scale: 0.4 }}
            animate={{ x: x - BUTTON_SIZE / 2, y: y - BUTTON_SIZE / 2, opacity: 1, scale: 1 }}
            exit={{ x: 0, y: 0, opacity: 0, scale: 0.4 }}
            transition={{ type: "spring", stiffness: 400, damping: 26, delay: i * 0.035 }}
          >
            {item.icon}
          </motion.button>
        );
      })}
    </div>
  );
}
