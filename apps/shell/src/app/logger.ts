const isDev = import.meta.env.DEV;

/**
 * Los avisos y los errores se escriben siempre: en la app instalada la consola del webview va
 * al registro de la app (`set_enable_write_console_messages_to_stdout` en el Rust), y un
 * "si falla, lo deja en el registro" que no escribe nada es un error tragado (CONTRIBUTING §1).
 * Lo de depuración, sólo en desarrollo.
 */
export const logger = {
  error: (...args: unknown[]) => {
    console.error(...args);
  },
  warn: (...args: unknown[]) => {
    console.warn(...args);
  },
  info: (...args: unknown[]) => {
    if (isDev) console.log(...args);
  },
  debug: (...args: unknown[]) => {
    if (isDev) console.debug(...args);
  },
};
