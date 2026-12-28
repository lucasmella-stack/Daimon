/**
 * Los colores de la terminal (xterm.js), los mismos en el escritorio (`app/ptySession.ts` los
 * reexporta) y en la Terminal del teléfono: una sola paleta para las dos.
 */
export type TerminalScheme = "dark" | "light";

/**
 * Los colores de la terminal, los mismos de cada tema del editor. El fondo es transparente:
 * lo pone el panel, para que coincida con el chat. El verde y el azul son los del prompt.
 */
export function terminalTheme(scheme: TerminalScheme): Record<string, string> {
  const shared = { background: "#00000000" };
  if (scheme === "light") {
    return {
      ...shared,
      foreground: "#29292c",
      cursor: "#29292c",
      // Sólido: xterm lo mezcla con el fondo, y el transparente cuenta como negro.
      selectionBackground: "#bfbfbd",
      black: "#29292c",
      red: "#c4314b",
      green: "#14804a",
      yellow: "#946300",
      blue: "#1a5fd0",
      magenta: "#9333a8",
      cyan: "#0e7490",
      white: "#6e6e78",
      brightBlack: "#74747e",
      brightRed: "#d6354f",
      brightGreen: "#14804a",
      brightYellow: "#946300",
      brightBlue: "#1a5fd0",
      brightMagenta: "#a23bb8",
      brightCyan: "#0e7490",
      brightWhite: "#1d1d20",
    };
  }
  return {
    ...shared,
    foreground: "#d4d4d0",
    cursor: "#d4d4d0",
    selectionBackground: "#ffffff33",
    black: "#1a1a19",
    red: "#f0616d",
    green: "#3ecf71",
    yellow: "#e5c07b",
    blue: "#4f9cf0",
    magenta: "#c586e0",
    cyan: "#4cc2d4",
    white: "#d4d4d0",
    brightBlack: "#7d7d78",
    brightRed: "#f47f89",
    brightGreen: "#4fdc83",
    brightYellow: "#efd08f",
    brightBlue: "#6cb1f7",
    brightMagenta: "#d6a2eb",
    brightCyan: "#6fd3e2",
    brightWhite: "#f1f1ed",
  };
}
