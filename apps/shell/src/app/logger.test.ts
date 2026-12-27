import { afterEach, describe, expect, it, vi } from "vitest";

/** El logger tal como lo ve la app instalada (DEV apagado), cargado de nuevo. */
async function releaseLogger() {
  vi.resetModules();
  vi.stubEnv("DEV", false);
  return (await import("./logger")).logger;
}

afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

// /optimus 18/10/2026: en la app instalada `warn` y `error` no escribían nada, así que todo
// "si falla, lo deja en el registro" del shell callaba justo donde importa. La consola del
// webview va al registro de la app (`set_enable_write_console_messages_to_stdout`).
describe("logger en la app instalada", () => {
  it("los avisos y los errores llegan a la consola", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    const logger = await releaseLogger();

    logger.warn("no se pudo apagar la estela", "motivo");
    logger.error("falló", "motivo");

    expect(warn).toHaveBeenCalledWith("no se pudo apagar la estela", "motivo");
    expect(error).toHaveBeenCalledWith("falló", "motivo");
  });

  it("lo de depuración sigue callado", async () => {
    const log = vi.spyOn(console, "log").mockImplementation(() => {});
    const debug = vi.spyOn(console, "debug").mockImplementation(() => {});
    const logger = await releaseLogger();

    logger.info("detalle");
    logger.debug("más detalle");

    expect(log).not.toHaveBeenCalled();
    expect(debug).not.toHaveBeenCalled();
  });
});
