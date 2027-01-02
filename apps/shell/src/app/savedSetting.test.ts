import { describe, expect, it } from "vitest";
import { savedSetting } from "@daimon/core";

/** Una respuesta que llega cuando la prueba quiere. */
function later<T>() {
  let resolve!: (value: T) => void;
  let reject!: (cause: unknown) => void;
  const promise = new Promise<T>((ok, no) => ((resolve = ok), (reject = no)));
  return { promise, resolve, reject };
}

function screenOf() {
  const shown: Array<string | null> = [];
  const setting = savedSetting<string>((value) => shown.push(value));
  return { setting, last: () => shown.at(-1) };
}

describe("savedSetting: lo que se eligió manda sobre las respuestas que llegan tarde", () => {
  it("la respuesta del primer cambio, después de la del segundo, no lo pisa", async () => {
    const { setting, last } = screenOf();
    const [first, second] = [later<string>(), later<string>()];
    const a = setting.save("a", () => first.promise);
    const b = setting.save("b", () => second.promise);
    second.resolve("b");
    await b;
    first.resolve("a");
    await a;
    expect(last()).toBe("b");
  });

  it("la del primero, con el segundo todavía en camino, tampoco", async () => {
    const { setting, last } = screenOf();
    const [first, second] = [later<string>(), later<string>()];
    const a = setting.save("a", () => first.promise);
    const b = setting.save("b", () => second.promise);
    first.resolve("a");
    await a;
    expect(last()).toBe("b");
    second.resolve("b");
    await b;
  });

  it("si el segundo no se pudo guardar, vuelve a lo último que guardó el host", async () => {
    const { setting, last } = screenOf();
    await setting.read(async () => "viejo");
    const [first, second] = [later<string>(), later<string>()];
    const a = setting.save("a", () => first.promise);
    const b = setting.save("b", () => second.promise);
    first.resolve("a");
    await a;
    second.reject(new Error("sin red"));
    expect(await b).toEqual({ error: new Error("sin red"), replaced: false });
    expect(last()).toBe("a");
  });

  it("si falló el que ya fue reemplazado, lo dice y no toca la pantalla", async () => {
    const { setting, last } = screenOf();
    const first = later<string>();
    const a = setting.save("a", () => first.promise);
    await setting.save("b", async () => "b");
    first.reject(new Error("sin red"));
    expect(await a).toEqual({ error: new Error("sin red"), replaced: true });
    expect(last()).toBe("b");
  });

  it("una lectura que salió antes de guardar no trae lo viejo de vuelta", async () => {
    const { setting, last } = screenOf();
    const reading = later<string>();
    const read = setting.read(() => reading.promise);
    await setting.save("nuevo", async () => "nuevo");
    reading.resolve("viejo");
    await read;
    expect(last()).toBe("nuevo");
  });

  it("una lectura que vuelve mientras se guarda no se muestra", async () => {
    const { setting, last } = screenOf();
    const saving = later<string>();
    const save = setting.save("nuevo", () => saving.promise);
    await setting.read(async () => "viejo");
    expect(last()).toBe("nuevo");
    saving.resolve("nuevo");
    await save;
    expect(last()).toBe("nuevo");
  });

  it("de dos lecturas vale la que salió última", async () => {
    const { setting, last } = screenOf();
    const slow = later<string>();
    const read = setting.read(() => slow.promise);
    await setting.read(async () => "nuevo");
    slow.resolve("viejo");
    await read;
    expect(last()).toBe("nuevo");
  });
});
