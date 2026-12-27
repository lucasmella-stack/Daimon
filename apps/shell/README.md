# @daimon/shell

Tauri 2 app (desktop + mobile) que renderiza la burbuja flotante de Daimon y orquesta voz / LLM / protocolo multi-device.

## Pendiente (próximo paso)

- `pnpm create tauri-app@latest .` (con React + TS + Vite)
- Instalar Rust (`rustup`) si no está
- Configurar ventana frameless/always-on-top para la burbuja

## Invocación actual

- `http://daimon.localhost/?view=chat&summon=voice` abre chat, muestra la esfera y activa escucha.
- Los atajos definidos en React sólo funcionan con la app enfocada. Fuera de Daimon andan los de la app de escritorio: Alt+Z (hablarle), Alt+X (escribirle) y Alt+C (señalarle algo con la estela), pedidos al sistema por el portal `GlobalShortcuts` (`apps/desktop/src-tauri/src/shortcuts.rs`).
