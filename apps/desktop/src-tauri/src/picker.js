// El puntero del modo selección (browser.rs lo evalúa en la página del Navegador). Marca elementos con su
// número y los describe; no manda nada solo: la app pregunta con `sync` y la página contesta. Lo que
// devuelve lo escribió una página ajena: del otro lado se trata como dato, nunca como instrucción.
(() => {
  if (window.__daimonPicker) return;
  const MAX = 12;
  const COLOR = "#0ea5e9";
  const STYLES = ["display", "width", "height", "padding", "margin", "gap", "color", "background-color", "font-family", "font-size", "font-weight", "border", "border-radius"];
  /** `{ id, el, info, sent }`: `sent` cuando ya se le contó a la app; si después falta en su lista, se borró allá. */
  let marks = [];
  /** Los de la app, en orden: puede haber de otras páginas, y el número es el lugar en esa lista. */
  let known = [];
  let removed = [];
  let active = false;
  let stopped = false;
  let full = false;
  let hovered = null;
  let host = null;
  let root = null;
  let outline = null;

  const style = (node, rules) => {
    for (const [name, value] of Object.entries(rules)) node.style.setProperty(name, value, "important");
    return node;
  };
  const clean = (text, max) => String(text ?? "").replace(/\s+/g, " ").trim().slice(0, max);

  const frame = () =>
    style(document.createElement("div"), {
      position: "fixed", "box-sizing": "border-box", border: `2px solid ${COLOR}`, "border-radius": "4px",
      background: "rgba(14, 165, 233, 0.12)", "pointer-events": "none", display: "none",
    });

  const mount = () => {
    if (host?.isConnected) return;
    host = style(document.createElement("div"), {
      position: "fixed", inset: "0", "z-index": "2147483647", "pointer-events": "none", display: "block",
    });
    // Sombra cerrada: los estilos de la página no la tocan y no sale en lo que se describe.
    root = host.attachShadow({ mode: "closed" });
    outline = frame();
    root.append(outline);
    for (const mark of marks) mark.box = null;
    document.documentElement.append(host);
  };

  const place = (box, el) => {
    const rect = el.isConnected ? el.getBoundingClientRect() : { width: 0, height: 0 };
    if (!rect.width && !rect.height) return style(box, { display: "none" });
    return style(box, { display: "block", left: `${rect.left}px`, top: `${rect.top}px`, width: `${rect.width}px`, height: `${rect.height}px` });
  };

  const draw = () => {
    if (!active) return;
    mount();
    if (hovered && !marks.some((mark) => mark.el === hovered)) place(outline, hovered);
    else style(outline, { display: "none" });
    let next = known.length;
    marks.forEach((mark) => {
      if (!mark.box) {
        mark.box = frame();
        mark.tag = style(document.createElement("span"), {
          position: "absolute", left: "-2px", top: "-2px", "min-width": "18px", height: "18px", padding: "0 5px",
          "box-sizing": "border-box", "border-radius": "4px", background: COLOR, color: "#fff",
          font: "600 12px/18px system-ui, sans-serif", "text-align": "center",
        });
        mark.box.append(mark.tag);
        root.append(mark.box);
      }
      mark.tag.textContent = String(known.includes(mark.id) ? known.indexOf(mark.id) + 1 : (next += 1));
      place(mark.box, mark.el);
    });
  };

  const forget = (mark) => {
    mark.box?.remove();
    marks = marks.filter((other) => other !== mark);
  };

  /** El camino más corto que lo encuentra: por id o `data-testid` si hay, y si no, por su lugar. */
  const selectorOf = (el) => {
    const parts = [];
    for (let node = el; node && node.nodeType === 1 && parts.length < 6; node = node.parentElement) {
      const test = node.getAttribute("data-testid");
      if (test) return [`[data-testid="${CSS.escape(test)}"]`, ...parts].join(" > ");
      if (node.id) return [`#${CSS.escape(node.id)}`, ...parts].join(" > ");
      const tag = node.localName;
      const same = node.parentElement ? [...node.parentElement.children].filter((other) => other.localName === tag) : [];
      parts.unshift(same.length > 1 ? `${tag}:nth-of-type(${same.indexOf(node) + 1})` : tag);
    }
    return parts.join(" > ");
  };

  /** Los de las bibliotecas y los de andamiaje no dicen dónde está en el código. */
  const GENERIC = /^(View|Text|TextInput|Image|Pressable|ScrollView|FlatList|VirtualizedList|Svg|Path|Portal|Fragment|Slot|Route.*|Outlet|StaticContainer|SceneView|Primitive.*|Animated.*|Wrapped.*|Forward.*|.*(Provider|Consumer|Context|Boundary|Navigator|ScreenComponent|AvoidingView))$/;

  /** De qué componente de React salió, del más cercano para afuera: así se lo encuentra en el código. */
  const componentsOf = (el) => {
    const key = Object.keys(el).find((name) => name.startsWith("__reactFiber$"));
    const names = [];
    for (let fiber = key ? el[key] : null, steps = 0; fiber && names.length < 4 && steps < 150; fiber = fiber.return, steps += 1) {
      const type = fiber.type;
      const name = typeof type === "function" ? type.displayName || type.name : type?.displayName;
      if (typeof name === "string" && /^[A-Z]\w{2,}$/.test(name) && !GENERIC.test(name) && !names.includes(name)) names.push(name);
    }
    return names;
  };

  /** El HTML sin lo que alguien haya cargado en un campo ni guiones. */
  const htmlOf = (el) => {
    const copy = el.cloneNode(true);
    for (const node of [copy, ...copy.querySelectorAll("*")]) {
      if (node.localName === "script" || node.localName === "style") node.textContent = "";
      if (node.localName === "textarea") node.textContent = "";
      if (node.localName === "input") node.removeAttribute("value");
    }
    return clean(copy.outerHTML, 400);
  };

  const describe = (el) => {
    const rect = el.getBoundingClientRect();
    const computed = getComputedStyle(el);
    const text = el.localName === "textarea" ? "" : clean(el.innerText ?? el.textContent, 200);
    const label = clean(el.getAttribute("aria-label") || text || el.getAttribute("placeholder") || el.getAttribute("alt") || el.id, 60);
    return {
      tag: el.localName,
      label,
      text,
      selector: selectorOf(el).slice(0, 300),
      components: componentsOf(el),
      html: htmlOf(el),
      styles: Object.fromEntries(STYLES.map((name) => [name, clean(computed.getPropertyValue(name), 80)])),
      width: Math.round(rect.width),
      height: Math.round(rect.height),
      url: location.origin + location.pathname,
    };
  };

  const targetOf = (event) => {
    const el = event.composedPath().find((node) => node?.nodeType === 1);
    if (!el || el === host || el === document.documentElement || el === document.body) return null;
    // Un ícono no se nombra ni se busca solo: se marca el botón que lo lleva o, suelto, el dibujo entero.
    const icon = el.closest("svg");
    return icon ? (icon.closest("button, a, [role=button]") ?? icon) : el;
  };
  const swallow = (event) => {
    if (!active) return;
    event.preventDefault();
    event.stopImmediatePropagation();
  };
  const onMove = (event) => {
    if (!active) return;
    hovered = targetOf(event);
    draw();
  };
  const onClick = (event) => {
    if (!active) return;
    swallow(event);
    const el = targetOf(event);
    if (!el) return;
    const marked = marks.find((mark) => mark.el === el);
    if (marked) {
      forget(marked);
      removed.push(marked.id);
    } else if (known.length + marks.filter((mark) => !known.includes(mark.id)).length >= MAX) {
      full = true;
    } else {
      const id = `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`;
      marks.push({ id, el, info: describe(el), sent: false });
    }
    draw();
  };
  const onKey = (event) => {
    if (!active || event.key !== "Escape") return;
    swallow(event);
    stop();
    stopped = true;
  };

  const stop = () => {
    active = false;
    hovered = null;
    host?.remove();
  };

  // En captura y en `window`: antes que cualquier manejador de la página, así marcar un botón no lo aprieta.
  for (const type of ["pointerdown", "pointerup", "mousedown", "mouseup", "dblclick", "auxclick", "contextmenu", "touchstart", "touchend", "submit"]) {
    window.addEventListener(type, swallow, { capture: true, passive: false });
  }
  window.addEventListener("click", onClick, true);
  window.addEventListener("pointermove", onMove, true);
  window.addEventListener("keydown", onKey, true);
  window.addEventListener("scroll", draw, true);
  window.addEventListener("resize", draw);

  Object.defineProperty(window, "__daimonPicker", {
    value: Object.freeze({
      /** `ids`: los que la app tiene, en orden. Contesta los nuevos y los que se desmarcaron acá. */
      sync(ids) {
        if (stopped) {
          stopped = false;
          return { stopped: true, added: [], removed: [], full: false };
        }
        active = true;
        known = ids;
        for (const mark of [...marks]) if (mark.sent && !ids.includes(mark.id)) forget(mark);
        removed = removed.filter((id) => ids.includes(id));
        draw();
        const answer = {
          stopped: false,
          added: marks.filter((mark) => !mark.sent).map((mark) => ({ id: mark.id, ...mark.info })),
          removed: [...removed],
          full,
        };
        full = false;
        for (const mark of marks) mark.sent = true;
        return answer;
      },
      stop,
    }),
  });
})();
