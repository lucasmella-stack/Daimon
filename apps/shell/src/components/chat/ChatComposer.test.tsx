// @vitest-environment jsdom
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";

import { ChatComposer, greetingFor } from "./ChatComposer";

const readDesktopClipboardImage = vi.fn(async (): Promise<File | null> => null);
vi.mock("../../app/desktopClipboard", () => ({ readDesktopClipboardImage: () => readDesktopClipboardImage() }));

/**
 * El fondo del input va sobrio: sin halo. Había un óvalo rosa (`blur-3xl` con
 * un `radial-gradient` propio) pintado detrás del composer que no salía de los
 * tokens del tema — en claro se veía como una mancha y en oscuro como humo
 * alrededor de la caja. Este test lo deja cerrado: si alguien vuelve a colgar
 * una capa decorativa detrás del input, falla acá y no en una captura.
 */

const PROPS = {
  draft: "",
  setDraft: () => {},
  onSubmit: () => {},
  hasMessages: true,
  isThinking: false,
  isSpeaking: false,
  isDictating: false,
  voiceMode: false,
  onDictate: () => {},
  onCancelSpeech: () => {},
  onToggleVoice: () => {},
  bubbleState: "idle" as const,
  bubbleAmplitude: 0,
  creationMenu: null,
  modelSelect: null,
};

// jsdom no trae `matchMedia`, y la pantallita del composer (CrtEyes) la
// consulta para respetar "reducir movimiento".
beforeAll(() => {
  window.matchMedia = ((query: string) => ({
    matches: false,
    media: query,
    onchange: null,
    addEventListener: () => {},
    removeEventListener: () => {},
    addListener: () => {},
    removeListener: () => {},
    dispatchEvent: () => false,
  })) as unknown as typeof window.matchMedia;
});

afterEach(() => cleanup());

describe("ChatComposer: la parte de atrás del input es sobria", () => {
  /** Lo que se pinta DETRÁS del input: todo lo que no cuelga del form. */
  const fondo = (container: HTMLElement) => {
    const form = container.querySelector("form");
    return [...container.querySelectorAll<HTMLElement>("*")].filter(
      (el) => el !== form && !form?.contains(el),
    );
  };

  it("no cuelga ninguna capa borroneada detrás del composer", () => {
    const { container } = render(<ChatComposer {...PROPS} />);

    const borroneadas = fondo(container).filter((el) =>
      el.className.includes("blur-"),
    );
    expect(borroneadas).toHaveLength(0);
  });

  it("el humo sale sólo mientras escucha: dictando o en la voz avanzada", () => {
    const smoke = (props: Partial<typeof PROPS> | object) => {
      const { container } = render(<ChatComposer {...PROPS} {...props} />);
      return container.querySelector("[data-voice-smoke]") !== null;
    };
    expect(smoke({})).toBe(false);
    expect(smoke({ isDictating: true })).toBe(true);
    expect(smoke({ voiceMode: true, bubbleState: "listening" })).toBe(true);
    expect(smoke({ voiceMode: true, bubbleState: "speaking" })).toBe(false);
  });

  it("no pinta ningún degradado propio detrás del composer", () => {
    const { container } = render(<ChatComposer {...PROPS} />);

    const conGradiente = fondo(container).filter((el) =>
      el.style.background.includes("gradient"),
    );
    expect(conGradiente).toHaveLength(0);
  });
});

/**
 * El refactor a ComposerShell reparte los controles reales entre `leading`
 * (menú de creación) y `actions` (Cortar, selector de modelo, mic, compartir,
 * enviar) — nada en el suite anterior probaba que siguieran apareciendo
 * después del cambio. Un `leading`/`actions` cruzado, o un botón perdido en
 * el camino, no lo agarraría ningún test hasta ahora.
 */
describe("ChatComposer: los controles reales pasan por ComposerShell", () => {
  it("renderiza menú de creación, Cortar, selector de modelo, mic, compartir y enviar", () => {
    render(
      <ChatComposer
        {...PROPS}
        draft="hola daimon"
        isSpeaking
        creationMenu={<button type="button">Crear</button>}
        modelSelect={<button type="button">GPT-5</button>}
      />,
    );

    expect(screen.getByText("Crear")).toBeTruthy();
    expect(screen.getByText("Cortar")).toBeTruthy();
    expect(screen.getByText("GPT-5")).toBeTruthy();
    expect(screen.getByTitle("Dictar mensaje (voz a texto)")).toBeTruthy();
    expect(screen.getByTitle("Enviar (Enter)")).toBeTruthy();
  });

  // Lucas, 1/12: el badge de las tareas de Work va debajo del texto, como en el Editor, no arriba.
  it("el badge de las tareas va en la fila de abajo, al lado del menú de creación y después del texto", () => {
    render(
      <ChatComposer
        {...PROPS}
        creationMenu={<button type="button">Crear</button>}
        runBadge={<button type="button">2/5</button>}
      />,
    );

    const badge = screen.getByText("2/5");
    expect(badge.closest("form")).toBeTruthy();
    // La misma fila que el «+» y Chat/Work: la de abajo del texto (el orden lo da `order-*`, no el DOM).
    expect(screen.getByText("Crear").parentElement).toBe(badge.parentElement?.parentElement);
  });
});

/**
 * El selector de modelo abre su desplegable HACIA ARRIBA (`absolute
 * bottom-full`, 341px de alto). Si su envoltorio recorta el desborde, el panel
 * queda cortado a la altura del botón (32px): se dibuja, pero no se ve ni se
 * puede clickear, y lo que recibe el clic es el fondo invisible que cierra el
 * menú. Pasó de verdad — el dropdown del modelo estuvo roto en el chat desde
 * 9b564de, y el mismo envoltorio se copió al editor.
 *
 * El envoltorio existe para que la fila ceda espacio cuando la columna se
 * angosta, y para eso alcanza con `min-w-0 shrink`: ModelSelect ya trunca su
 * propia etiqueta (`min-w-0` en su raíz, `truncate` en el trigger). El
 * `overflow-hidden` no aportaba truncado, sólo recortaba el desplegable.
 */
describe("ChatComposer: el desplegable del selector de modelo no queda recortado", () => {
  it("no envuelve el selector de modelo en un contenedor que recorte el desborde", () => {
    const { container } = render(
      <ChatComposer {...PROPS} modelSelect={<div data-testid="ranura-modelo" />} />,
    );

    const ranura = screen.getByTestId("ranura-modelo");
    const recortan: string[] = [];
    for (let el = ranura.parentElement; el && el !== container; el = el.parentElement) {
      if (/(^|\s)overflow-hidden(\s|$)/.test(el.className)) recortan.push(el.className);
    }

    expect(recortan).toEqual([]);
  });
});

describe("ChatComposer: modo Chat / Work como píldora dentro del input", () => {
  it("la píldora Chat | Work vive dentro de la caja del input, con Chat marcado por defecto", () => {
    render(<ChatComposer {...PROPS} mode="chat" onModeChange={() => {}} creationMenu={<button type="button">+</button>} />);
    const group = screen.getByRole("radiogroup", { name: "Modo del mensaje" });
    expect(group.closest("form")).not.toBeNull();
    const radios = screen.getAllByRole("radio");
    expect(radios.map((r) => r.textContent)).toEqual(["Chat", "Work"]);
    expect(radios[0]?.getAttribute("aria-checked")).toBe("true");
    // El "+" y la píldora van juntos en la fila de abajo, después del textarea.
    const row = screen.getByRole("button", { name: "+" }).parentElement;
    expect(row).toBe(group.parentElement);
    expect(row?.className).toMatch(/\border-2\b/);
    expect(screen.queryByText(/Proyecto o carpeta/)).toBeNull();
    expect(screen.queryByRole("tab")).toBeNull();
  });

  it("en Work aparece debajo del input la línea «Proyecto o carpeta · Omitir»", () => {
    const onModeChange = vi.fn();
    const onPickFolder = vi.fn();
    const onSkipFolder = vi.fn();
    const { rerender } = render(<ChatComposer {...PROPS} mode="chat" onModeChange={onModeChange} onPickFolder={onPickFolder} onSkipFolder={onSkipFolder} />);
    fireEvent.click(screen.getByRole("radio", { name: "Work" }));
    expect(onModeChange).toHaveBeenCalledWith("work");
    rerender(<ChatComposer {...PROPS} mode="work" onModeChange={onModeChange} onPickFolder={onPickFolder} onSkipFolder={onSkipFolder} workFolder={null} />);
    const pick = screen.getByRole("button", { name: /proyecto o carpeta/i });
    expect(pick.closest("form")).toBeNull();
    fireEvent.click(pick);
    expect(onPickFolder).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByRole("button", { name: "Omitir" }));
    expect(onSkipFolder).toHaveBeenCalledTimes(1);
    expect(screen.getByRole("textbox").getAttribute("placeholder")).toMatch(/proyecto o carpeta/i);
  });

  it("con carpeta elegida muestra su nombre y permite quitarla", () => {
    const onClearFolder = vi.fn();
    render(<ChatComposer {...PROPS} mode="work" onModeChange={() => {}} onPickFolder={() => {}} onClearFolder={onClearFolder} workFolder="/home/ana/proyectos/mi-app" />);
    expect(screen.getByRole("button", { name: /mi-app/ }).getAttribute("title")).toBe("/home/ana/proyectos/mi-app");
    expect(screen.queryByRole("button", { name: "Omitir" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Quitar" }));
    expect(onClearFolder).toHaveBeenCalledTimes(1);
    expect(screen.getByRole("textbox").getAttribute("placeholder")).toMatch(/qué hago en mi-app/i);
  });

  it("si se omitió la carpeta, dice que trabaja sobre el proyecto del editor", () => {
    render(<ChatComposer {...PROPS} mode="work" onModeChange={() => {}} workFolder="repos/daimon" workFolderSource="editor" />);
    expect(screen.getByText(/proyecto del editor/i).parentElement?.textContent).toMatch(/daimon/);
  });
});

/**
 * Las bandejas (patrón "tray slides out from behind"): los avisos sueltos
 * (dictado arriba, carpeta de Work y chip Canvas abajo) colgan de una bandeja
 * que se desliza desde DETRÁS de la caja — caja `relative z-10`, bandeja
 * `relative z-0` dentro del mismo contenedor. Si la bandeja desaparece y los
 * avisos vuelven a apilarse alrededor de la caja, fallan acá.
 */
describe("ChatComposer: los avisos viven en bandejas detrás de la caja", () => {
  it("la caja queda por encima (z-10) de las bandejas (z-0), todas del mismo ancho", () => {
    const { container } = render(
      <ChatComposer {...PROPS} mode="work" onModeChange={() => {}} onPickFolder={() => {}} />,
    );

    const form = container.querySelector("form")!;
    // La caja necesita `relative z-10` para pintarse POR ENCIMA de la bandeja.
    expect(form.parentElement?.className).toContain("relative z-10");
    const contenedor = form.parentElement?.parentElement;
    expect(contenedor?.className).toContain("mx-auto w-full max-w-2xl");

    const bandeja = contenedor?.querySelector('[data-composer-tray="bottom"]') ?? null;
    expect(bandeja).not.toBeNull();
    expect(bandeja!.className).toContain("relative z-0");
    expect(bandeja!.contains(form)).toBe(false);
    expect(bandeja!.className).toContain("mx-3");
  });

  it("en Work la línea de carpeta vive dentro de la bandeja inferior y fuera del form", () => {
    const { container } = render(
      <ChatComposer {...PROPS} mode="work" onModeChange={() => {}} onPickFolder={() => {}} onSkipFolder={() => {}} />,
    );

    const bandeja = container.querySelector('[data-composer-tray="bottom"]')!;
    expect(bandeja.getAttribute("aria-hidden")).not.toBe("true");
    const pick = screen.getByRole("button", { name: /proyecto o carpeta/i });
    expect(bandeja.contains(pick)).toBe(true);
    expect(bandeja.contains(screen.getByRole("button", { name: "Omitir" }))).toBe(true);
    expect(pick.closest("form")).toBeNull();
    // Hover de los botones de la bandeja: sobre bg-field hace falta subir a bg-composer.
    expect(pick.className).toContain("text-ink-soft");
    expect(pick.className).toContain("hover:bg-composer");
    expect(pick.className).toContain("hover:text-ink");
  });

  it("en Work sin carpeta elegida la bandeja baja va en tono warn (falta el proyecto)", () => {
    const { container } = render(
      <ChatComposer {...PROPS} mode="work" onModeChange={() => {}} onPickFolder={() => {}} onSkipFolder={() => {}} workFolder={null} />,
    );

    const recuadro = container.querySelector('[data-composer-tray="bottom"] .bg-field')!;
    expect(recuadro.className).toContain("border-red-400/30");
    // `warn` tiñe el borde y el icono: nada de rojo en el texto ni en los botones.
    expect(recuadro.className).not.toContain("text-red-300");
    expect(recuadro.querySelector("svg")?.getAttribute("class")).toContain("text-red-300");
    const omitir = screen.getByRole("button", { name: "Omitir" });
    expect(omitir.className).not.toContain("text-red-300");
    expect(omitir.className).toContain("text-ink-soft");
  });

  it("con carpeta elegida la bandeja baja vuelve al borde del tema", () => {
    const { container } = render(
      <ChatComposer {...PROPS} mode="work" onModeChange={() => {}} onPickFolder={() => {}} workFolder="/home/ana/proyectos/mi-app" />,
    );

    const recuadro = container.querySelector('[data-composer-tray="bottom"] .bg-field')!;
    expect(recuadro.className).toContain("border-composer-border");
    expect(recuadro.className).not.toContain("border-red-400/30");
    expect(recuadro.querySelector("svg")?.getAttribute("class")).not.toContain("text-red-300");
  });

  it("el chip Canvas vive a la derecha de la bandeja inferior, que se abre sólo para él", () => {
    const { container } = render(<ChatComposer {...PROPS} draft="crea una landing page" />);

    const bandeja = container.querySelector('[data-composer-tray="bottom"]')!;
    expect(bandeja.getAttribute("aria-hidden")).not.toBe("true");
    const chip = screen.getByText("Canvas");
    expect(chip.getAttribute("title")).toBe("Tu mensaje va a renderizarse en el canvas");
    expect(bandeja.contains(chip)).toBe(true);
    // A la derecha de la bandeja, aunque en Chat no haya línea de carpeta.
    expect(chip.className).toContain("ml-auto");
  });

  it("en Chat sin intención de canvas la bandeja inferior queda cerrada e inerte", () => {
    const { container } = render(<ChatComposer {...PROPS} draft="hola" />);

    const bandeja = container.querySelector('[data-composer-tray="bottom"]')!;
    expect(bandeja.getAttribute("aria-hidden")).toBe("true");
    expect(bandeja.hasAttribute("inert")).toBe(true);
    expect(screen.queryByText("Canvas")).toBeNull();
    expect(screen.queryByText(/Proyecto o carpeta/)).toBeNull();
  });

  it("dictando no aparece ninguna bandeja ni el texto «Escuchando dictado»", () => {
    const { container } = render(<ChatComposer {...PROPS} isDictating />);

    expect(container.querySelector('[data-composer-tray="top"]')).toBeNull();
    expect(screen.queryByText(/Escuchando dictado/)).toBeNull();
    // El micrófono es la señal: su halo sigue el volumen de la voz.
    expect(container.querySelector("[data-mic-halo]")).not.toBeNull();
  });

  it("Enter dictando corta el micrófono y no manda el mensaje a medias", () => {
    const onSubmit = vi.fn();
    const onDictate = vi.fn();
    const { container, rerender } = render(<ChatComposer {...PROPS} onSubmit={onSubmit} onDictate={onDictate} draft="hola" />);
    fireEvent.click(screen.getByRole("button", { name: /Dictar mensaje/ }));
    rerender(<ChatComposer {...PROPS} onSubmit={onSubmit} onDictate={onDictate} draft="hola" isDictating />);

    fireEvent.submit(container.querySelector("form")!);

    expect(onSubmit).not.toHaveBeenCalled();
    expect(onDictate).toHaveBeenCalledTimes(2);
  });
});

/**
 * El selector Chat | Work es la pieza estándar `Segmented`: un solo indicador
 * que viaja a la opción activa (en vez de dos fondos sueltos que aparecen y
 * desaparecen). Los roles y el orden dentro de la fila los cubre el describe
 * de arriba.
 */
describe("ChatComposer: Chat | Work como cápsula con indicador único", () => {
  it("hay un solo indicador y viaja a la opción activa", () => {
    const { container, rerender } = render(<ChatComposer {...PROPS} mode="chat" onModeChange={() => {}} />);

    const indicadores = () => container.querySelectorAll('[data-testid="segmented-indicator"]');
    expect(indicadores()).toHaveLength(1);
    const indicador = indicadores()[0]!;
    expect(indicador.getAttribute("aria-hidden")).toBe("true");
    expect(indicador.className).toContain("keycap");
    expect(indicador.className).toContain("rounded-full");

    // Vive en el envoltorio del radio activo (Chat).
    let radios = screen.getAllByRole("radio");
    expect(radios[0]!.parentElement!.contains(indicador)).toBe(true);

    rerender(<ChatComposer {...PROPS} mode="work" onModeChange={() => {}} />);
    expect(indicadores()).toHaveLength(1);
    radios = screen.getAllByRole("radio");
    expect(radios[1]!.parentElement!.contains(indicadores()[0]!)).toBe(true);
    expect(radios[0]!.parentElement!.contains(indicadores()[0]!)).toBe(false);

    // El indicador no se come los roles: siguen siendo dos radios.
    expect(screen.getAllByRole("radio").map((r) => r.textContent)).toEqual(["Chat", "Work"]);
  });
});

/**
 * El estándar (docs/guides/ui-standard.md) manda la pulsación común en todo
 * botón del input: el selector Chat | Work, los botones de acción, enviar y
 * voz. Sin esto, el gesto de bencho.dev queda sólo en unas pantallas.
 */
describe("ChatComposer: los botones del input llevan la pulsación común", () => {
  it("micrófono y compartir llevan press", () => {
    render(<ChatComposer {...PROPS} mode="chat" onModeChange={() => {}} />);

    // El selector Chat | Work ahora es la pieza estándar `Segmented`, que trae
    // el movimiento de su indicador; el `press` propio se retiró con el código
    // viejo. Los botones de acción siguen con la pulsación común.
    expect(screen.getByTestId("segmented-indicator")).toBeTruthy();
    expect(screen.getByTitle("Dictar mensaje (voz a texto)").className).toContain("press");
  });

  it("enviar y voz llevan press", () => {
    const { rerender } = render(<ChatComposer {...PROPS} draft="hola" />);
    expect(screen.getByRole("button", { name: "Enviar mensaje" }).className).toContain("press");

    rerender(<ChatComposer {...PROPS} draft="" />);
    expect(screen.getByRole("button", { name: "Activar voz" }).className).toContain("press");
  });
});

describe("ChatComposer: sesión vacía", () => {
  it("sin mensajes saluda arriba del input; con mensajes no", () => {
    const { rerender } = render(<ChatComposer {...PROPS} hasMessages={false} />);
    expect(screen.getByRole("heading", { level: 1 }).textContent).toMatch(/^Buen[oa]s (días|tardes|noches)$/);
    rerender(<ChatComposer {...PROPS} hasMessages={true} />);
    expect(screen.queryByRole("heading", { level: 1 })).toBeNull();
  });
});

describe("greetingFor", () => {
  it("elige el saludo por la hora del día", () => {
    expect(greetingFor(6)).toBe("Buenos días");
    expect(greetingFor(12)).toBe("Buenos días");
    expect(greetingFor(13)).toBe("Buenas tardes");
    expect(greetingFor(19)).toBe("Buenas tardes");
    expect(greetingFor(20)).toBe("Buenas noches");
    expect(greetingFor(3)).toBe("Buenas noches");
  });
});

/**
 * Ver la pantalla es sacar a Daimon (la pantallita y Alt+C). El botón del input usaba la
 * captura del navegador, que en la app de escritorio sobre Linux no entrega nada.
 */
describe("ChatComposer: sin compartir pantalla", () => {
  it("el input no ofrece compartir pantalla", () => {
    render(<ChatComposer {...PROPS} />);

    expect(screen.queryByRole("button", { name: /compartir pantalla/i })).toBeNull();
    expect(screen.getByTitle("Dictar mensaje (voz a texto)")).toBeTruthy();
  });
});

describe("ChatComposer: en Work, el chip dice si el pedido es una consulta o un cambio", () => {
  it("con algo escrito muestra lo que Daimon detectó, y tocarlo lo da vuelta", () => {
    const onToggle = vi.fn();
    render(<ChatComposer {...PROPS} draft="¿dónde se maneja el login?" mode="work" onModeChange={() => {}} workFolder="/home/ana/mi-app" workIntent="ask" onToggleWorkIntent={onToggle} />);
    const chip = screen.getByRole("button", { name: /consulta/i });
    expect(chip.getAttribute("title")).toMatch(/sin tocar nada/i);
    fireEvent.click(chip);
    expect(onToggle).toHaveBeenCalledTimes(1);
  });

  it("un cambio se nombra como cambio", () => {
    render(<ChatComposer {...PROPS} draft="arreglá el login" mode="work" onModeChange={() => {}} workFolder="/home/ana/mi-app" workIntent="change" onToggleWorkIntent={() => {}} />);
    expect(screen.getByRole("button", { name: /cambio/i })).toBeTruthy();
  });

  it("sin nada escrito, o en Chat, no hay chip", () => {
    const { rerender } = render(<ChatComposer {...PROPS} draft="" mode="work" onModeChange={() => {}} workFolder="/home/ana/mi-app" workIntent="ask" onToggleWorkIntent={() => {}} />);
    expect(screen.queryByRole("button", { name: /consulta|cambio/i })).toBeNull();
    rerender(<ChatComposer {...PROPS} draft="¿qué hace?" mode="chat" onModeChange={() => {}} workIntent="ask" onToggleWorkIntent={() => {}} />);
    expect(screen.queryByRole("button", { name: /consulta|cambio/i })).toBeNull();
  });
});

describe("ChatComposer: la foto adjunta", () => {
  const PHOTO = { base64: "Rk9UTw", mime: "image/png" };

  it("se ve como miniatura arriba del texto; tocarla la abre para marcar y la cruz la saca", () => {
    const onEditPhoto = vi.fn();
    const onRemovePhoto = vi.fn();
    render(<ChatComposer {...PROPS} photo={PHOTO} onEditPhoto={onEditPhoto} onRemovePhoto={onRemovePhoto} />);
    const thumb = screen.getByAltText("Foto adjunta") as HTMLImageElement;
    expect(thumb.src).toBe("data:image/png;base64,Rk9UTw");
    fireEvent.click(screen.getByRole("button", { name: "Marcar la foto" }));
    expect(onEditPhoto).toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Quitar la foto" }));
    expect(onRemovePhoto).toHaveBeenCalled();
  });

  it("pegar una imagen en el texto la adjunta; pegar texto sigue siendo texto", () => {
    const onPastePhoto = vi.fn();
    render(<ChatComposer {...PROPS} onPastePhoto={onPastePhoto} />);
    const textarea = screen.getByRole("textbox");
    const image = new File(["x"], "captura.png", { type: "image/png" });
    fireEvent.paste(textarea, { clipboardData: { files: [image], getData: () => "" } });
    expect(onPastePhoto).toHaveBeenCalledWith(image);
    fireEvent.paste(textarea, { clipboardData: { files: [], getData: () => "hola" } });
    expect(onPastePhoto).toHaveBeenCalledTimes(1);
  });

  it("con sólo la foto y el texto vacío, igual está el botón de enviar", () => {
    const { container } = render(<ChatComposer {...PROPS} draft="" photo={PHOTO} onEditPhoto={() => {}} onRemovePhoto={() => {}} />);
    expect(container.querySelector("[data-send-button]")).not.toBeNull();
  });

  it("pegar una imagen que llega sólo por items (sin files) también la adjunta", () => {
    const onPastePhoto = vi.fn();
    render(<ChatComposer {...PROPS} onPastePhoto={onPastePhoto} />);
    const image = new File(["x"], "captura.png", { type: "image/png" });
    fireEvent.paste(screen.getByRole("textbox"), {
      clipboardData: { files: [], items: [{ kind: "file", type: "image/png", getAsFile: () => image }], getData: () => "" },
    });
    expect(onPastePhoto).toHaveBeenCalledWith(image);
  });

  it("si con la imagen viene texto, el texto se pega igual", () => {
    const onPastePhoto = vi.fn();
    render(<ChatComposer {...PROPS} onPastePhoto={onPastePhoto} />);
    const image = new File(["x"], "captura.png", { type: "image/png" });
    const pasted = fireEvent.paste(screen.getByRole("textbox"), {
      clipboardData: { files: [image], getData: (type: string) => (type === "text/plain" ? "hola" : "") },
    });
    expect(onPastePhoto).toHaveBeenCalledWith(image);
    expect(pasted).toBe(true); // no se canceló: el navegador pega el texto
  });

  it("en la app de escritorio, si el pegado llega vacío (WebKitGTK), pide la imagen al portapapeles nativo", async () => {
    const onPastePhoto = vi.fn();
    const image = new File(["x"], "pegada.png", { type: "image/png" });
    readDesktopClipboardImage.mockResolvedValueOnce(image);
    render(<ChatComposer {...PROPS} onPastePhoto={onPastePhoto} />);
    fireEvent.paste(screen.getByRole("textbox"), { clipboardData: { files: [], items: [], getData: () => "" } });
    await vi.waitFor(() => expect(onPastePhoto).toHaveBeenCalledWith(image));
  });

  it("pegar texto no le pregunta nada al portapapeles nativo", () => {
    readDesktopClipboardImage.mockClear();
    render(<ChatComposer {...PROPS} onPastePhoto={vi.fn()} />);
    fireEvent.paste(screen.getByRole("textbox"), { clipboardData: { files: [], items: [], getData: () => "hola" } });
    expect(readDesktopClipboardImage).not.toHaveBeenCalled();
  });

  it("sin foto no hay miniatura", () => {
    render(<ChatComposer {...PROPS} />);
    expect(screen.queryByAltText("Foto adjunta")).toBeNull();
  });
});

describe("ChatComposer · parar", () => {
  it("mientras contesta, el botón del cuadro es un cuadrado que la para", () => {
    const onStop = vi.fn();
    render(<ChatComposer {...PROPS} draft="hola" isThinking onStop={onStop} />);
    expect(screen.queryByRole("button", { name: "Enviar mensaje" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Detener respuesta" }));
    expect(onStop).toHaveBeenCalledOnce();
  });

  it("con una tarea de Work corriendo, el mismo botón dice qué para", () => {
    const onStop = vi.fn();
    render(<ChatComposer {...PROPS} isThinking onStop={onStop} stopLabel="Detener" />);
    fireEvent.click(screen.getByRole("button", { name: "Detener" }));
    expect(onStop).toHaveBeenCalledOnce();
  });
});

describe("ChatComposer · cola mientras piensa (16/12)", () => {
  it("pensando y con algo escrito: Detener sigue y al lado está «Dejar en cola»", () => {
    const onStop = vi.fn();
    render(<ChatComposer {...PROPS} draft="y además" isThinking onStop={onStop} />);
    expect(screen.getByRole("button", { name: "Detener respuesta" })).toBeTruthy();
    const queue = screen.getByRole("button", { name: "Dejar en cola" }) as HTMLButtonElement;
    expect(queue.disabled).toBe(false);
    expect(queue.type).toBe("submit");
  });

  it("los mensajes en cola se ven arriba del texto y se pueden corregir o quitar", () => {
    const onRemove = vi.fn();
    const onEdit = vi.fn();
    render(
      <ChatComposer
        {...PROPS}
        isThinking
        onStop={vi.fn()}
        queued={[
          { id: "a", text: "uno", mode: "chat" },
          { id: "b", text: "dos", mode: "work" },
        ]}
        onRemoveQueued={onRemove}
        onEditQueued={onEdit}
      />,
    );
    const list = screen.getByRole("list", { name: "Mensajes en cola" });
    expect(list.textContent).toContain("uno");
    expect(list.textContent).toContain("En cola · Work");
    fireEvent.click(screen.getByRole("button", { name: "Quitar de la cola: uno" }));
    fireEvent.click(screen.getByRole("button", { name: "Corregir: dos" }));
    expect(onRemove).toHaveBeenCalledWith("a");
    expect(onEdit).toHaveBeenCalledWith("b");
  });
});
