//! La estela en Windows: la misma capa que `scripts/estela_overlay.py` dibuja en XWayland, pero
//! con Win32. Una ventana por monitor, `WS_POPUP` y por capas, encima de todo, que toma el mouse
//! y nunca el teclado ni el foco.
//!
//! El contrato es el del ayudante de Linux: órdenes por líneas (`start voz`, `start texto`,
//! `stop`; lo demás se ignora) y eventos JSON por líneas (`ready`, `pointer`, `stroke`, `cancel`,
//! `idle`). Por eso lo que se puede probar sin Windows —la máquina de estados, el color y el
//! dibujo sobre el lienzo— vive fuera de `#[cfg(windows)]`: `cargo test` lo corre en Linux.

use crate::estela::EstelaEvent;

/// Lo que tarda en irse la estela detrás del puntero. Es el `FADE_S` del Python.
const FADE_S: f64 = 0.45;
/// Una novedad del puntero como mucho cada 1/30 s, como `POINTER_EVERY_S` en el Python.
const POINTER_EVERY_S: f64 = 1.0 / 30.0;
/// El trazo marcado: más grueso que la estela (`STROKE_WIDTH` en el Python).
const STROKE_WIDTH: f32 = 5.0;
/// 20 s sin trazos y la capa se esconde sola (`IDLE_S` en el Python).
const IDLE_S: f64 = 20.0;
/// Los tres pasos del brillo: (ancho ×, alpha ×) del Python (`glow_line`).
const GLOW_PASSES: [(f32, f32); 3] = [(3.2, 0.18), (1.8, 0.35), (1.0, 1.0)];

/// El color en BGRA, que es el orden de un DIB de Windows.
type Bgra = [u8; 4];

/// El fondo del lienzo: negro con alpha 1/255. No es transparente del todo a propósito —una
/// ventana por capas sólo recibe el mouse donde el alpha no es cero— y se ve como nada.
const BACKGROUND: Bgra = [0, 0, 0, 1];

/// `#rrggbb` -> BGRA premultiplicado. El color no trae alpha, así que queda opaco (255) y cada
/// pasada del brillo aplica el suyo al mezclar.
pub fn parse_color(hex: &str) -> Option<Bgra> {
    let hex = hex.strip_prefix('#')?;
    if hex.len() != 6 || !hex.bytes().all(|byte| byte.is_ascii_hexdigit()) {
        return None;
    }
    let channel = |at: usize| u8::from_str_radix(&hex[at..at + 2], 16).ok();
    Some([channel(4)?, channel(2)?, channel(0)?, 255])
}

/// Qué hay que hacer con las capas después de una orden, un evento de mouse o un tick del reloj.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub enum Layers {
    #[default]
    Keep,
    /// Mostrarlas (`SW_SHOWNOACTIVATE`); la orden fue un `start`.
    Show,
    /// Esconderlas (`SW_HIDE`); hubo `stop` o se cumplieron los 20 s.
    Hide,
}

/// Lo que devuelve cada paso de la máquina: las novedades para la pantallita y qué hacer con las
/// capas. La pantallita las recibe en el mismo JSON que entiende `estela::parse_event`.
#[derive(Debug, Default, PartialEq, Eq)]
pub struct Update {
    pub events: Vec<EstelaEvent>,
    pub layers: Layers,
}

/// La estela y el trazo actual, sin Win32: se puede probar en cualquier sistema. Los tiempos son
/// segundos monótonos desde que arrancó el ayudante.
#[derive(Debug)]
pub struct Machine {
    active: bool,
    /// Puntos por los que pasó el mouse, con cuándo: la estela que se desvanece.
    trail: Vec<(i32, i32, f64)>,
    /// Trazos ya soltados: quedan dibujados hasta que se apaga la estela.
    strokes: Vec<Vec<(i32, i32)>>,
    /// El trazo que se está dibujando con el botón apretado.
    current: Option<Vec<(i32, i32)>>,
    pointer: Option<(i32, i32)>,
    /// Cuándo se le contó la última posición a la pantallita, para no mandar 60 por segundo.
    told: f64,
    /// Cuándo se soltó el último trazo (o se prendió): de acá salen los 20 s del idle.
    since: f64,
}

impl Default for Machine {
    fn default() -> Self {
        Self {
            active: false,
            trail: Vec::new(),
            strokes: Vec::new(),
            current: None,
            pointer: None,
            // El Python arranca con `told = 0.0` sobre un reloj enorme, así que el primer
            // movimiento siempre avisa. Con el reloj de acá (que empieza en cero) es -infinito.
            told: f64::NEG_INFINITY,
            since: 0.0,
        }
    }
}

impl Machine {
    #[cfg(test)]
    pub fn active(&self) -> bool {
        self.active
    }

    pub fn trail(&self) -> &[(i32, i32, f64)] {
        &self.trail
    }

    pub fn strokes(&self) -> &[Vec<(i32, i32)>] {
        &self.strokes
    }

    pub fn current(&self) -> Option<&[(i32, i32)]> {
        self.current.as_deref()
    }

    pub fn pointer(&self) -> Option<(i32, i32)> {
        self.pointer
    }

    /// Una orden del canal, como las lee el Python: `start voz`, `start texto`, `stop`. `ping` y
    /// cualquier otra cosa se ignoran sin romper nada.
    pub fn order(&mut self, line: &str, now: f64) -> Update {
        match line.split_whitespace().collect::<Vec<_>>().as_slice() {
            ["start", "voz"] | ["start", "texto"] => self.start(now),
            ["stop"] => self.stop(),
            _ => Update::default(),
        }
    }

    fn start(&mut self, now: f64) -> Update {
        self.active = true;
        self.trail.clear();
        self.strokes.clear();
        self.current = None;
        self.pointer = None;
        self.since = now;
        Update { events: Vec::new(), layers: Layers::Show }
    }

    fn stop(&mut self) -> Update {
        self.active = false;
        self.trail.clear();
        self.strokes.clear();
        self.current = None;
        self.pointer = None;
        Update { events: Vec::new(), layers: Layers::Hide }
    }

    /// El mouse se movió: deja estela, sigue el trazo si hay uno y, con el tope de 30 por
    /// segundo, le cuenta la posición a la pantallita.
    pub fn moved(&mut self, x: i32, y: i32, now: f64) -> Update {
        if !self.active {
            return Update::default();
        }
        self.pointer = Some((x, y));
        self.trail.push((x, y, now));
        if let Some(current) = self.current.as_mut() {
            current.push((x, y));
        }
        if now - self.told < POINTER_EVERY_S {
            return Update::default();
        }
        self.told = now;
        Update { events: vec![EstelaEvent::Pointer { x, y }], layers: Layers::Keep }
    }

    /// Botón izquierdo: empieza el trazo. Si no se mueve ni un píxel, al soltarlo no hay nada.
    pub fn left_pressed(&mut self, x: i32, y: i32) {
        if self.active {
            self.current = Some(vec![(x, y)]);
        }
    }

    /// Botón derecho: cancela, como el Python. No esconde la capa (eso lo hace el `stop`).
    pub fn right_pressed(&mut self) -> Update {
        Update { events: vec![EstelaEvent::Cancel], layers: Layers::Keep }
    }

    /// Se soltó el botón izquierdo: se avisa el trazo y la capa sigue, como en el Python. Hablando
    /// (Alt+Z) se pueden marcar varios; la captura se toma después del `stop` que manda la
    /// pantallita, con la capa ya escondida (spec §3). Un trazo de un solo punto no se avisa.
    pub fn released(&mut self, now: f64) -> Update {
        let Some(stroke) = self.current.take() else {
            return Update::default();
        };
        if stroke.len() < 2 {
            return Update::default();
        }
        self.strokes.push(stroke.clone());
        self.since = now;
        Update {
            events: vec![EstelaEvent::Stroke { points: stroke }],
            layers: Layers::Keep,
        }
    }

    /// El reloj del ayudante: tira lo que ya se desvaneció y, si nadie dibujó en 20 s, esconde
    /// la capa y lo dice. La cuenta es de acá y no de la pantallita, que queda tapada.
    pub fn tick(&mut self, now: f64) -> Update {
        if !self.active {
            return Update::default();
        }
        if self.current.is_none() && now - self.since >= IDLE_S {
            self.active = false;
            self.trail.clear();
            self.strokes.clear();
            self.current = None;
            self.pointer = None;
            return Update { events: vec![EstelaEvent::Idle], layers: Layers::Hide };
        }
        self.trail.retain(|(_, _, at)| now - at < FADE_S);
        Update::default()
    }
}

/// Un rectángulo en píxeles del lienzo: `x0..x1`, `y0..y1`, extremos finales excluidos.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
struct Rect {
    x0: i32,
    y0: i32,
    x1: i32,
    y1: i32,
}

impl Rect {
    fn around(a: (f32, f32), b: (f32, f32), margin: f32) -> Self {
        Self {
            x0: (a.0.min(b.0) - margin).floor() as i32,
            y0: (a.1.min(b.1) - margin).floor() as i32,
            x1: (a.0.max(b.0) + margin).ceil() as i32,
            y1: (a.1.max(b.1) + margin).ceil() as i32,
        }
    }

    fn around_circle(center: (f32, f32), radius: f32) -> Self {
        Self {
            x0: (center.0 - radius).floor() as i32,
            y0: (center.1 - radius).floor() as i32,
            x1: (center.0 + radius).ceil() as i32,
            y1: (center.1 + radius).ceil() as i32,
        }
    }

    fn is_empty(&self) -> bool {
        self.x1 <= self.x0 || self.y1 <= self.y0
    }

    fn intersect(self, other: Self) -> Option<Self> {
        let rect = Self {
            x0: self.x0.max(other.x0),
            y0: self.y0.max(other.y0),
            x1: self.x1.min(other.x1),
            y1: self.y1.min(other.y1),
        };
        (!rect.is_empty()).then_some(rect)
    }

    fn union(self, other: Self) -> Self {
        Self {
            x0: self.x0.min(other.x0),
            y0: self.y0.min(other.y0),
            x1: self.x1.max(other.x1),
            y1: self.y1.max(other.y1),
        }
    }
}

/// Lo que se dibuja: píxeles BGRA premultiplicados, fila de arriba abajo, como el DIB que come
/// `UpdateLayeredWindow`. El `dirty` es lo que se pintó la vez anterior: sólo se limpia eso y no
/// la pantalla entera a 60 por segundo.
pub struct Canvas {
    width: i32,
    height: i32,
    pixels: Vec<u8>,
    /// Máscara de cobertura para dibujar un trazo entero una sola vez (sin costuras dobles).
    coverage: Vec<u8>,
    dirty: Option<Rect>,
}

impl Canvas {
    pub fn new(width: i32, height: i32) -> Self {
        let len = (width.max(0) * height.max(0)) as usize;
        let mut canvas = Self {
            width,
            height,
            pixels: vec![0; len * 4],
            coverage: vec![0; len],
            dirty: None,
        };
        canvas.clear();
        canvas
    }

    pub fn pixels(&self) -> &[u8] {
        &self.pixels
    }

    fn bounds(&self) -> Rect {
        Rect { x0: 0, y0: 0, x1: self.width, y1: self.height }
    }

    pub fn clear(&mut self) {
        fill(&mut self.pixels, BACKGROUND);
        self.dirty = None;
    }

    fn clear_rect(&mut self, rect: Rect) {
        for y in rect.y0..rect.y1 {
            let start = ((y * self.width + rect.x0) * 4) as usize;
            let end = ((y * self.width + rect.x1) * 4) as usize;
            fill(&mut self.pixels[start..end], BACKGROUND);
        }
    }

    /// Un cuadro completo: limpia lo del cuadro anterior y dibuja la estela, los trazos y la
    /// punta que late, con los mismos tiempos, anchos y alphas que el dibujo del Python.
    pub fn render(&mut self, machine: &Machine, now: f64, origin: (i32, i32), color: Bgra) {
        if let Some(dirty) = self.dirty.take() {
            self.clear_rect(dirty);
        }

        let trail = machine.trail();
        for pair in trail.windows(2) {
            let (ax, ay, _) = pair[0];
            let (bx, by, at) = pair[1];
            let fade = 1.0 - (now - at) / FADE_S;
            if fade <= 0.0 {
                continue;
            }
            let fade = fade as f32;
            self.glow_segment(
                local((ax, ay), origin),
                local((bx, by), origin),
                2.0 + 6.0 * fade,
                0.9 * fade,
                color,
            );
        }

        for stroke in machine.strokes() {
            self.glow_polyline(stroke, origin, STROKE_WIDTH, 0.95, color);
        }
        if let Some(current) = machine.current() {
            self.glow_polyline(current, origin, STROKE_WIDTH, 0.95, color);
        }

        if let Some((x, y)) = machine.pointer() {
            // La punta late con la misma frecuencia que `sin(now * 5.5)` en el Python.
            let radius = 9.0 + (now * 5.5).sin() as f32 * 2.0;
            self.ring(local((x, y), origin), radius, 2.0, 0.9, color);
        }
    }

    fn glow_segment(&mut self, a: (f32, f32), b: (f32, f32), width: f32, alpha: f32, color: Bgra) {
        for (wide, visible) in GLOW_PASSES {
            self.capsule(a, b, width * wide * 0.5, alpha * visible, color);
        }
    }

    fn glow_polyline(&mut self, points: &[(i32, i32)], origin: (i32, i32), width: f32, alpha: f32, color: Bgra) {
        let points: Vec<(f32, f32)> = points.iter().map(|&point| local(point, origin)).collect();
        for (wide, visible) in GLOW_PASSES {
            self.polyline(&points, width * wide, alpha * visible, color);
        }
    }

    /// Un segmento de la estela, como cada `glow_line` separado del `draw()` del Python.
    fn capsule(&mut self, a: (f32, f32), b: (f32, f32), half: f32, alpha: f32, color: Bgra) {
        let Some(rect) = Rect::around(a, b, half + 1.0).intersect(self.bounds()) else {
            return;
        };
        for y in rect.y0..rect.y1 {
            for x in rect.x0..rect.x1 {
                let distance = segment_distance(x as f32 + 0.5, y as f32 + 0.5, a, b);
                let coverage = (half + 0.5 - distance).clamp(0.0, 1.0);
                if coverage > 0.0 {
                    self.blend(x, y, color, alpha * coverage);
                }
            }
        }
        self.mark(rect);
    }

    /// Un trazo entero en una sola pasada: la cobertura se acumula con `max` y se mezcla una
    /// vez, para que las puntas redondeadas de los segmentos no se sumen en cada vértice.
    fn polyline(&mut self, points: &[(f32, f32)], width: f32, alpha: f32, color: Bgra) {
        if points.len() < 2 {
            return;
        }
        let half = width * 0.5;
        let mut bounds = None;
        for segment in points.windows(2) {
            let rect = Rect::around(segment[0], segment[1], half + 1.0);
            bounds = Some(bounds.map_or(rect, |bounds: Rect| bounds.union(rect)));
        }
        let Some(bounds) = bounds.and_then(|bounds| bounds.intersect(self.bounds())) else {
            return;
        };
        for y in bounds.y0..bounds.y1 {
            let start = (y * self.width + bounds.x0) as usize;
            let end = (y * self.width + bounds.x1) as usize;
            self.coverage[start..end].fill(0);
        }
        for segment in points.windows(2) {
            self.mask_segment(segment[0], segment[1], half, bounds);
        }
        for y in bounds.y0..bounds.y1 {
            for x in bounds.x0..bounds.x1 {
                let covered = self.coverage[(y * self.width + x) as usize];
                if covered > 0 {
                    self.blend(x, y, color, alpha * covered as f32 / 255.0);
                }
            }
        }
        self.mark(bounds);
    }

    fn mask_segment(&mut self, a: (f32, f32), b: (f32, f32), half: f32, bounds: Rect) {
        let Some(rect) = Rect::around(a, b, half + 1.0).intersect(bounds) else {
            return;
        };
        for y in rect.y0..rect.y1 {
            for x in rect.x0..rect.x1 {
                let distance = segment_distance(x as f32 + 0.5, y as f32 + 0.5, a, b);
                let coverage = ((half + 0.5 - distance).clamp(0.0, 1.0) * 255.0 + 0.5) as u8;
                let slot = &mut self.coverage[(y * self.width + x) as usize];
                *slot = (*slot).max(coverage);
            }
        }
    }

    /// La punta: un anillo de 2 px que late en el puntero while Daimon mira.
    fn ring(&mut self, center: (f32, f32), radius: f32, width: f32, alpha: f32, color: Bgra) {
        let half = width * 0.5;
        let Some(rect) = Rect::around_circle(center, radius + half + 1.0).intersect(self.bounds()) else {
            return;
        };
        for y in rect.y0..rect.y1 {
            for x in rect.x0..rect.x1 {
                let dx = x as f32 + 0.5 - center.0;
                let dy = y as f32 + 0.5 - center.1;
                let distance = (dx * dx + dy * dy).sqrt();
                let coverage = (half + 0.5 - (distance - radius).abs()).clamp(0.0, 1.0);
                if coverage > 0.0 {
                    self.blend(x, y, color, alpha * coverage);
                }
            }
        }
        self.mark(rect);
    }

    /// Mezcla una fuente premultiplicada sobre el píxel (`over`), como el `OVER` de Cairo.
    fn blend(&mut self, x: i32, y: i32, color: Bgra, alpha: f32) {
        let alpha = alpha.clamp(0.0, 1.0);
        if alpha <= 0.0 {
            return;
        }
        let at = ((y * self.width + x) * 4) as usize;
        let inverse = 1.0 - alpha;
        for (pixel, source) in self.pixels[at..at + 4].iter_mut().zip(color) {
            let source = source as f32 / 255.0 * alpha;
            let below = *pixel as f32 / 255.0 * inverse;
            let mixed = (source + below).clamp(0.0, 1.0);
            *pixel = (mixed * 255.0).round() as u8;
        }
    }

    fn mark(&mut self, rect: Rect) {
        self.dirty = Some(self.dirty.map_or(rect, |dirty| dirty.union(rect)));
    }
}

fn local(point: (i32, i32), origin: (i32, i32)) -> (f32, f32) {
    ((point.0 - origin.0) as f32, (point.1 - origin.1) as f32)
}

fn fill(slice: &mut [u8], pixel: Bgra) {
    for chunk in slice.as_chunks_mut::<4>().0 {
        *chunk = pixel;
    }
}

fn segment_distance(px: f32, py: f32, a: (f32, f32), b: (f32, f32)) -> f32 {
    let dx = b.0 - a.0;
    let dy = b.1 - a.1;
    let length = dx * dx + dy * dy;
    let t = if length == 0.0 {
        0.0
    } else {
        (((px - a.0) * dx + (py - a.1) * dy) / length).clamp(0.0, 1.0)
    };
    let nearest_x = a.0 + t * dx;
    let nearest_y = a.1 + t * dy;
    ((px - nearest_x).powi(2) + (py - nearest_y).powi(2)).sqrt()
}

#[cfg(windows)]
mod win32 {
    use std::sync::mpsc::{self, Receiver, Sender, TryRecvError};
    use std::sync::OnceLock;
    use std::time::Instant;

    use windows::core::{BOOL, PCWSTR};
    use windows::Win32::Foundation::{
        COLORREF, HINSTANCE, HWND, LPARAM, LRESULT, POINT, RECT, SIZE, WPARAM,
    };
    use windows::Win32::Graphics::Gdi::{
        CreateCompatibleDC, CreateDIBSection, DeleteDC, DeleteObject, EnumDisplayMonitors, GetDC,
        GetMonitorInfoW, ReleaseDC, SelectObject, BITMAPINFO, BITMAPINFOHEADER, BI_RGB,
        DIB_RGB_COLORS, HBITMAP, HDC, HGDIOBJ, HMONITOR, MONITORINFO,
    };
    use windows::Win32::System::LibraryLoader::GetModuleHandleW;
    use windows::Win32::UI::WindowsAndMessaging::{
        CreateWindowExW, DefWindowProcW, DestroyWindow, DispatchMessageW, GetMessageW,
        GetWindowLongPtrW, KillTimer, LoadCursorW, RegisterClassW, SetTimer, SetWindowLongPtrW,
        ShowWindow, TranslateMessage, UpdateLayeredWindow, GWLP_USERDATA, IDC_ARROW,
        MA_NOACTIVATE, MSG, SW_HIDE, SW_SHOWNOACTIVATE, ULW_ALPHA, WM_LBUTTONDOWN, WM_LBUTTONUP,
        WM_MOUSEACTIVATE, WM_MOUSEMOVE, WM_RBUTTONDOWN, WM_TIMER, WNDCLASSW, WNDCLASS_STYLES,
        WS_EX_LAYERED, WS_EX_NOACTIVATE, WS_EX_TOOLWINDOW, WS_EX_TOPMOST, WS_POPUP,
    };

    use super::{parse_color, Bgra, Canvas, Layers, Machine, Update};
    use crate::estela::EstelaEvent;

    /// Cada cuánto se mira el reloj, se drenan las órdenes y se redibuja. 16 ms es el mismo
    /// `GLib.timeout_add(16, tick)` del Python.
    const TICK_MS: u32 = 16;
    const TIMER_ID: usize = 1;
    const CLASS_NAME: &str = "DaimonEstela";

    /// Una ventana por monitor y su lienzo. `_state` es la caja que el `window_proc` encuentra
    /// por `GWLP_USERDATA`; vive acá para que su dirección no cambie.
    struct Layer {
        hwnd: HWND,
        origin: (i32, i32),
        width: i32,
        height: i32,
        dib: Dib,
        canvas: Canvas,
        _state: Box<WindowState>,
    }

    /// Lo que el procedimiento de ventana necesita saber: dónde está su monitor y quién es el
    /// estado compartido del hilo (la estela es una sola para todas las capas).
    struct WindowState {
        runtime: *mut Runtime,
        origin: (i32, i32),
    }

    struct Runtime {
        machine: Machine,
        layers: Vec<Layer>,
        orders: Receiver<String>,
        events: Sender<String>,
        color: Bgra,
        started: Instant,
        visible: bool,
        done: bool,
    }

    impl Runtime {
        fn new(orders: Receiver<String>, events: Sender<String>, color: Bgra) -> Self {
            Self {
                machine: Machine::default(),
                layers: Vec::new(),
                orders,
                events,
                color,
                started: Instant::now(),
                visible: false,
                done: false,
            }
        }

        fn say(&self, event: EstelaEvent) {
            if let Ok(line) = serde_json::to_string(&event) {
                let _ = self.events.send(line);
            }
        }

        /// Aplica un paso de la máquina: primero las capas y después los avisos, para que quien
        /// recibe un `idle` ya no tenga la capa delante.
        fn apply(&mut self, update: Update) {
            match update.layers {
                Layers::Show => self.show(),
                Layers::Hide => self.hide(),
                Layers::Keep => {}
            }
            for event in update.events {
                self.say(event);
            }
        }

        fn show(&mut self) {
            self.visible = true;
            for layer in &mut self.layers {
                // Se muestra con el fondo ya limpio y subido: nada de un cuadro viejo.
                layer.canvas.clear();
                layer.upload();
                unsafe {
                    let _ = ShowWindow(layer.hwnd, SW_SHOWNOACTIVATE);
                }
            }
        }

        fn hide(&mut self) {
            self.visible = false;
            for layer in &mut self.layers {
                unsafe {
                    let _ = ShowWindow(layer.hwnd, SW_HIDE);
                }
                layer.canvas.clear();
            }
        }

        fn paint(&mut self, now: f64) {
            let machine = &self.machine;
            let color = self.color;
            for layer in &mut self.layers {
                layer.canvas.render(machine, now, layer.origin, color);
                layer.upload();
            }
        }

        /// El tick del reloj: las órdenes que dejó el canal, el desvanecido y los 20 s.
        fn tick(&mut self) {
            let now = self.started.elapsed().as_secs_f64();
            loop {
                match self.orders.try_recv() {
                    Ok(line) => {
                        let update = self.machine.order(&line, now);
                        self.apply(update);
                        if self.done {
                            return;
                        }
                    }
                    Err(TryRecvError::Empty) => break,
                    // La app soltó el `Sender` (se cerró o se reemplazó el ayudante): se
                    // destruyen las ventanas y el hilo termina; eso cierra el canal de salida
                    // y estela.rs avisa `cancel`, como cuando muere el Python.
                    Err(TryRecvError::Disconnected) => {
                        self.done = true;
                        return;
                    }
                }
            }
            let update = self.machine.tick(now);
            self.apply(update);
            if self.visible && !self.done {
                self.paint(now);
            }
        }
    }

    impl Layer {
        fn create(runtime: *mut Runtime, monitor: &Monitor) -> Result<Self, String> {
            let mut dib = Dib::default();
            unsafe {
                dib.screen = GetDC(None);
                if dib.screen.is_invalid() {
                    return Err("No se pudo acceder a la pantalla.".into());
                }
                dib.memory = CreateCompatibleDC(Some(dib.screen));
                if dib.memory.is_invalid() {
                    return Err("No se pudo preparar la capa de la estela.".into());
                }
                let info = BITMAPINFO {
                    bmiHeader: BITMAPINFOHEADER {
                        biSize: std::mem::size_of::<BITMAPINFOHEADER>() as u32,
                        biWidth: monitor.width,
                        // Altura negativa: las filas del DIB van de arriba abajo, como el lienzo.
                        biHeight: -monitor.height,
                        biPlanes: 1,
                        biBitCount: 32,
                        biCompression: BI_RGB.0,
                        ..Default::default()
                    },
                    ..Default::default()
                };
                dib.bitmap = CreateDIBSection(Some(dib.memory), &info, DIB_RGB_COLORS, &mut dib.bits, None, 0)
                    .map_err(|error| format!("No se pudo reservar la capa de la estela ({error})."))?;
                if dib.bits.is_null() {
                    return Err("No se pudo reservar la capa de la estela.".into());
                }
                dib.previous = SelectObject(dib.memory, HGDIOBJ(dib.bitmap.0));
                if dib.previous.is_invalid() {
                    return Err("No se pudo preparar la capa de la estela.".into());
                }
            }

            let state = Box::new(WindowState { runtime, origin: (monitor.x, monitor.y) });
            let state_pointer = Box::into_raw(state);
            let class = class_name();
            let title = title_name();
            let hwnd = unsafe {
                CreateWindowExW(
                    WS_EX_LAYERED | WS_EX_TOPMOST | WS_EX_TOOLWINDOW | WS_EX_NOACTIVATE,
                    PCWSTR(class.as_ptr()),
                    PCWSTR(title.as_ptr()),
                    WS_POPUP,
                    monitor.x,
                    monitor.y,
                    monitor.width,
                    monitor.height,
                    None,
                    None,
                    Some(module()),
                    Some(state_pointer as *const core::ffi::c_void),
                )
            };
            let hwnd = match hwnd {
                Ok(hwnd) => hwnd,
                Err(error) => {
                    drop(unsafe { Box::from_raw(state_pointer) });
                    return Err(format!("No se pudo crear la capa de la estela ({error})."));
                }
            };
            unsafe {
                SetWindowLongPtrW(hwnd, GWLP_USERDATA, state_pointer as isize);
            }

            Ok(Self {
                hwnd,
                origin: (monitor.x, monitor.y),
                width: monitor.width,
                height: monitor.height,
                dib,
                canvas: Canvas::new(monitor.width, monitor.height),
                _state: unsafe { Box::from_raw(state_pointer) },
            })
        }

        fn upload(&self) {
            let len = self.canvas.pixels().len();
            if len != (self.width * self.height * 4) as usize {
                return;
            }
            unsafe {
                std::ptr::copy_nonoverlapping(
                    self.canvas.pixels().as_ptr(),
                    self.dib.bits.cast::<u8>(),
                    len,
                );
                let destination = POINT { x: self.origin.0, y: self.origin.1 };
                let size = SIZE { cx: self.width, cy: self.height };
                let source = POINT { x: 0, y: 0 };
                let blend = windows::Win32::Graphics::Gdi::BLENDFUNCTION {
                    BlendOp: windows::Win32::Graphics::Gdi::AC_SRC_OVER as u8,
                    BlendFlags: 0,
                    SourceConstantAlpha: 255,
                    AlphaFormat: windows::Win32::Graphics::Gdi::AC_SRC_ALPHA as u8,
                };
                let _ = UpdateLayeredWindow(
                    self.hwnd,
                    Some(self.dib.screen),
                    Some(&destination),
                    Some(&size),
                    Some(self.dib.memory),
                    Some(&source),
                    COLORREF(0),
                    Some(&blend),
                    ULW_ALPHA,
                );
            }
        }
    }

    impl Drop for Layer {
        fn drop(&mut self) {
            unsafe {
                let _ = DestroyWindow(self.hwnd);
            }
        }
    }

    /// Los recursos GDI de una capa, para soltarlos también si algo falla a mitad de crearla.
    #[derive(Default)]
    struct Dib {
        screen: HDC,
        memory: HDC,
        bitmap: HBITMAP,
        previous: HGDIOBJ,
        bits: *mut core::ffi::c_void,
    }

    impl Drop for Dib {
        fn drop(&mut self) {
            unsafe {
                if !self.memory.is_invalid() {
                    // El bitmap no se puede borrar mientras siga elegido en el DC.
                    if !self.previous.is_invalid() {
                        SelectObject(self.memory, self.previous);
                    }
                    if !self.bitmap.is_invalid() {
                        let _ = DeleteObject(HGDIOBJ(self.bitmap.0));
                    }
                    let _ = DeleteDC(self.memory);
                }
                if !self.screen.is_invalid() {
                    ReleaseDC(None, self.screen);
                }
            }
        }
    }

    #[derive(Debug, Clone, Copy)]
    struct Monitor {
        x: i32,
        y: i32,
        width: i32,
        height: i32,
    }

    /// El procedimiento de TODAS las capas: el estado compartido está en `GWLP_USERDATA`.
    unsafe extern "system" fn window_proc(hwnd: HWND, message: u32, wparam: WPARAM, lparam: LPARAM) -> LRESULT {
        if message == WM_MOUSEACTIVATE {
            // Que el click no active la capa: el teclado y el foco se quedan donde estaban.
            return LRESULT(MA_NOACTIVATE as isize);
        }
        let pointer = unsafe { GetWindowLongPtrW(hwnd, GWLP_USERDATA) } as *mut WindowState;
        if pointer.is_null() {
            return unsafe { DefWindowProcW(hwnd, message, wparam, lparam) };
        }
        let (origin, runtime) = unsafe { ((*pointer).origin, (*pointer).runtime) };
        let runtime = unsafe { &mut *runtime };
        let now = runtime.started.elapsed().as_secs_f64();
        let point = (origin.0 + low(lparam), origin.1 + high(lparam));
        match message {
            WM_MOUSEMOVE => {
                let update = runtime.machine.moved(point.0, point.1, now);
                runtime.apply(update);
            }
            WM_LBUTTONDOWN => runtime.machine.left_pressed(point.0, point.1),
            WM_LBUTTONUP => {
                let update = runtime.machine.released(now);
                runtime.apply(update);
            }
            WM_RBUTTONDOWN => {
                let update = runtime.machine.right_pressed();
                runtime.apply(update);
            }
            _ => return unsafe { DefWindowProcW(hwnd, message, wparam, lparam) },
        }
        LRESULT(0)
    }

    /// El punto de un `WM_MOUSEMOVE` viene en dos enteros de 16 bits con signo en `lParam`.
    fn low(lparam: LPARAM) -> i32 {
        ((lparam.0 as u32 & 0xffff) as u16 as i16) as i32
    }

    fn high(lparam: LPARAM) -> i32 {
        (((lparam.0 as u32 >> 16) & 0xffff) as u16 as i16) as i32
    }

    fn class_name() -> Vec<u16> {
        format!("{CLASS_NAME}\0").encode_utf16().collect()
    }

    fn title_name() -> Vec<u16> {
        "Daimon estela\0".encode_utf16().collect()
    }

    fn module() -> HINSTANCE {
        // El `hInstance` del proceso: `GetModuleHandleW(NULL)`.
        unsafe { GetModuleHandleW(None) }.map_or(HINSTANCE::default(), |module| HINSTANCE(module.0))
    }

    /// La clase de ventana se registra una sola vez por proceso; las capas de los siguientes
    /// ayudantes reusan la misma. Si no se pudo registrar, no hay nada que hacer.
    fn register() -> u16 {
        static ATOM: OnceLock<u16> = OnceLock::new();
        *ATOM.get_or_init(|| unsafe {
            let class = class_name();
            let cursor = LoadCursorW(None, IDC_ARROW).unwrap_or_default();
            let window_class = WNDCLASSW {
                style: WNDCLASS_STYLES(0),
                lpfnWndProc: Some(window_proc),
                cbClsExtra: 0,
                cbWndExtra: 0,
                hInstance: module(),
                hIcon: Default::default(),
                hCursor: cursor,
                hbrBackground: Default::default(),
                lpszMenuName: PCWSTR::null(),
                lpszClassName: PCWSTR(class.as_ptr()),
            };
            RegisterClassW(&window_class)
        })
    }

    /// Los monitores en píxeles físicos del escritorio virtual, igual que la captura de Windows
    /// (`CapturedScreen`): así un punto de la capa y el mismo punto de la captura coinciden.
    /// Que las dos hablen en físicos depende de que el proceso quede per-monitor DPI aware v2;
    /// eso lo declara `main.rs::declare_dpi_awareness` antes de crear ventanas.
    fn monitors() -> Vec<Monitor> {
        unsafe extern "system" fn collect(monitor: HMONITOR, _dc: HDC, _rect: *mut RECT, data: LPARAM) -> BOOL {
            // SAFETY: `data` es el `Vec` que vive en `monitors` durante toda la enumeración.
            let monitors = unsafe { &mut *(data.0 as *mut Vec<Monitor>) };
            let mut info = MONITORINFO {
                cbSize: std::mem::size_of::<MONITORINFO>() as u32,
                ..Default::default()
            };
            if unsafe { GetMonitorInfoW(monitor, &mut info) }.as_bool() {
                // El área de trabajo, como `get_workarea()` del Python: la capa toma el mouse, y con
                // el monitor entero se tragaba los clics de la barra de tareas.
                let rect = info.rcWork;
                monitors.push(Monitor {
                    x: rect.left,
                    y: rect.top,
                    width: rect.right - rect.left,
                    height: rect.bottom - rect.top,
                });
            }
            // Un monitor que no contesta no cancela las capas de los demás.
            BOOL(1)
        }

        let mut monitors: Vec<Monitor> = Vec::new();
        let found = unsafe {
            EnumDisplayMonitors(None, None, Some(collect), LPARAM(&mut monitors as *mut _ as isize))
        };
        if !found.as_bool() {
            eprintln!("[daimon] estela: no se pudieron listar las pantallas");
        }
        monitors.retain(|monitor| monitor.width > 0 && monitor.height > 0);
        monitors
    }

    /// Arranca el ayudante en su propio hilo y devuelve el canal de órdenes y el de líneas JSON.
    pub fn spawn(color: &str) -> (Sender<String>, Receiver<String>) {
        let (orders, incoming) = mpsc::channel();
        let (outgoing, events) = mpsc::channel();
        let parsed = parse_color(color);
        std::thread::spawn(move || run(incoming, outgoing, parsed));
        (orders, events)
    }

    fn run(orders: Receiver<String>, events: Sender<String>, color: Option<Bgra>) {
        let Some(color) = color else {
            eprintln!("[daimon] estela: el color de la estela no es #rrggbb");
            return;
        };
        if register() == 0 {
            eprintln!("[daimon] estela: no se pudo registrar la ventana de la capa");
            return;
        }
        let spaces = monitors();
        if spaces.is_empty() {
            eprintln!("[daimon] estela: no hay pantallas donde dibujar");
            return;
        }

        let mut runtime = Box::new(Runtime::new(orders, events, color));
        let pointer = &mut *runtime as *mut Runtime;
        for monitor in &spaces {
            match Layer::create(pointer, monitor) {
                Ok(layer) => runtime.layers.push(layer),
                Err(error) => {
                    eprintln!("[daimon] estela: {error}");
                    return;
                }
            }
        }

        // El reloj antes del `ready`: si no se puede, es mejor no decir que está listo y que
        // estela.rs cuente el fracaso, en vez de dejar una capa que nunca va a dibujar.
        let timer = unsafe { SetTimer(None, TIMER_ID, TICK_MS, None) };
        if timer == 0 {
            eprintln!("[daimon] estela: no se pudo arrancar el reloj de la capa");
            return;
        }
        runtime.say(EstelaEvent::Ready);

        let mut message = MSG::default();
        loop {
            let result = unsafe { GetMessageW(&mut message, None, 0, 0) };
            // -1 es error; 0 es WM_QUIT. En los dos casos se termina.
            if result.0 == -1 || !result.as_bool() {
                break;
            }
            if message.hwnd.is_invalid() && message.message == WM_TIMER {
                runtime.tick();
                if runtime.done {
                    break;
                }
                continue;
            }
            unsafe {
                let _ = TranslateMessage(&message);
                DispatchMessageW(&message);
            }
        }

        let _ = unsafe { KillTimer(None, timer) };
        // Destruye las ventanas (el `Drop` de cada capa) y cierra el canal de salida.
        runtime.layers.clear();
    }
}

#[cfg(windows)]
pub use win32::spawn;

#[cfg(test)]
mod tests {
    use super::{parse_color, Canvas, Layers, Machine, Update, BACKGROUND, IDLE_S};
    use crate::estela::{parse_event, EstelaEvent};

    fn started() -> Machine {
        let mut machine = Machine::default();
        assert_eq!(machine.order("start voz", 0.0), Update { events: Vec::new(), layers: Layers::Show });
        machine
    }

    #[test]
    fn the_orders_are_the_ones_the_python_helper_accepts() {
        let mut machine = Machine::default();
        // `ping` deja listo al ayudante; cualquier cosa se ignora sin romper nada.
        assert_eq!(machine.order("ping", 0.0), Update::default());
        assert_eq!(machine.order("start", 0.0), Update::default());
        assert_eq!(machine.order("start rojo", 0.0), Update::default());
        // `stop` esconde aunque no estuviera prendida, como el `stop()` del Python.
        assert_eq!(machine.order("stop", 0.0).layers, Layers::Hide);
        assert!(!machine.active());
        assert_eq!(machine.order("start voz", 1.0).layers, Layers::Show);
        assert!(machine.active());
        assert_eq!(machine.order("start texto", 2.0).layers, Layers::Show);
        assert_eq!(machine.order("stop", 3.0).layers, Layers::Hide);
        assert!(!machine.active());
    }

    #[test]
    fn a_click_without_moving_is_not_a_stroke() {
        let mut machine = started();
        machine.left_pressed(10, 20);
        assert_eq!(machine.released(0.1), Update::default());
        assert!(machine.strokes().is_empty());
        // Tampoco se esconde nada: no hay trazo, y el Python se queda esperando a que dibujes.
        assert!(machine.active());
    }

    #[test]
    fn a_stroke_is_sent_on_release_and_the_layer_stays_for_more() {
        let mut machine = started();
        machine.left_pressed(10, 20);
        machine.moved(30, 40, 0.01);
        machine.moved(50, 60, 0.02);
        let update = machine.released(0.03);
        assert_eq!(update.layers, Layers::Keep);
        assert_eq!(
            update.events,
            [EstelaEvent::Stroke { points: vec![(10, 20), (30, 40), (50, 60)] }]
        );
        assert_eq!(machine.strokes().len(), 1);
        assert!(machine.current().is_none());
    }

    #[test]
    fn the_pointer_is_told_at_most_thirty_times_per_second() {
        let mut machine = started();
        let mut told = 0;
        for (index, at) in [0.0, 0.01, 0.02, 0.03, 0.04, 0.07].into_iter().enumerate() {
            told += machine.moved(index as i32, 0, at).events.len();
        }
        // 0.0 y 0.04: a los 0.07 todavía no pasaron los 1/30 s desde el último aviso.
        assert_eq!(told, 2);
    }

    #[test]
    fn twenty_seconds_without_strokes_hide_the_layer_and_say_idle() {
        let mut machine = started();
        assert!(machine.tick(19.999).events.is_empty());
        let update = machine.tick(IDLE_S);
        assert_eq!(update.events, [EstelaEvent::Idle]);
        assert_eq!(update.layers, Layers::Hide);
        assert!(!machine.active());
    }

    #[test]
    fn a_drag_never_goes_idle() {
        let mut machine = started();
        machine.left_pressed(0, 0);
        machine.moved(1, 1, 0.1);
        assert!(machine.tick(30.0).events.is_empty());
        assert!(machine.active());
        assert!(machine.current().is_some());
    }

    #[test]
    fn the_right_button_cancels_without_hiding() {
        let mut machine = started();
        assert_eq!(
            machine.right_pressed(),
            Update { events: vec![EstelaEvent::Cancel], layers: Layers::Keep }
        );
    }

    #[test]
    fn stop_hides_and_clears_everything() {
        let mut machine = started();
        machine.left_pressed(0, 0);
        machine.moved(5, 5, 0.1);
        machine.released(0.2);
        assert_eq!(machine.order("stop", 0.3).layers, Layers::Hide);
        assert!(machine.strokes().is_empty());
        assert!(machine.pointer().is_none());
        assert!(machine.current().is_none());
    }

    #[test]
    fn the_trail_forgets_what_has_already_faded() {
        let mut machine = started();
        machine.moved(1, 1, 0.1);
        machine.moved(2, 2, 0.2);
        assert_eq!(machine.trail().len(), 2);
        machine.tick(0.1 + 0.45);
        // Justo en 0.45 s el primero ya no está; el segundo todavía.
        assert_eq!(machine.trail().len(), 1);
    }

    #[test]
    fn the_color_is_the_fluor_yellow_in_bgra() {
        assert_eq!(parse_color("#e8ff2e"), Some([0x2e, 0xff, 0xe8, 0xff]));
        assert_eq!(parse_color("#E8FF2E"), Some([0x2e, 0xff, 0xe8, 0xff]));
        assert_eq!(parse_color("e8ff2e"), None);
        assert_eq!(parse_color("#e8ff2"), None);
        assert_eq!(parse_color("#e8ff2e0"), None);
        assert_eq!(parse_color("#gggggg"), None);
    }

    /// El fondo no es transparente del todo: con alpha 0 la ventana por capas no recibiría el
    /// mouse en ninguna parte y la estela no podría dibujar.
    #[test]
    fn the_empty_layer_is_almost_transparent_but_receives_the_mouse() {
        let canvas = Canvas::new(4, 3);
        assert_eq!(canvas.pixels().len(), 4 * 3 * 4);
        for pixel in canvas.pixels().as_chunks::<4>().0 {
            assert_eq!(*pixel, BACKGROUND);
            assert_ne!(pixel[3], 0);
        }
    }

    #[test]
    fn a_stroke_is_painted_in_the_fluor_yellow() {
        let mut canvas = Canvas::new(64, 64);
        let mut machine = started();
        machine.left_pressed(10, 32);
        machine.moved(50, 32, 0.1);
        canvas.render(&machine, 0.1, (0, 0), parse_color("#e8ff2e").unwrap());
        let pixel = &canvas.pixels()[(32 * 64 + 30) * 4..][..4];
        assert!(pixel[3] > 200, "el trazo tiene que ser casi opaco: {pixel:?}");
        // BGRA del amarillo: el rojo y el verde están por encima del azul.
        assert!(pixel[1] > pixel[0] && pixel[2] > pixel[0], "{pixel:?}");
    }

    /// Lo que dice la máquina de Windows tiene que ser exactamente lo que `estela.rs` entiende
    /// y manda a la pantallita: si cambia un nombre de evento, la estela se apaga sin error.
    #[test]
    fn the_events_speak_the_same_json_as_the_python_helper() {
        let mut machine = started();
        let mut events = machine.moved(1, 2, 0.0).events;
        machine.left_pressed(1, 2);
        machine.moved(3, 4, 0.1);
        events.extend(machine.released(0.2).events);
        events.extend(machine.right_pressed().events);
        events.extend(machine.tick(30.0).events);
        for event in &events {
            let line = serde_json::to_string(event).unwrap();
            assert_eq!(parse_event(&line).as_ref(), Some(event), "no se releyó {line}");
        }
        assert_eq!(
            events.iter().filter(|event| matches!(event, EstelaEvent::Idle)).count(),
            1
        );
    }
}
