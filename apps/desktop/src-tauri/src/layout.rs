//! Geometría PURA de la ventana de la pantallita: cuánto mide en cada modo, dónde cae el centro de
//! la pantallita dentro de ella, y a qué posición hay que mover la ventana al cambiar de tamaño
//! para que la pantallita NO se mueva de la pantalla.
//!
//! Sin Tauri: acá está la matemática que rompía la UI, y es lo que se puede testear.

/// El margen transparente es a propósito: el halo/órbita de la burbuja pertenece a la pantallita,
/// no a una ventana nativa recortada a los 72px del monitor (el mismo tamaño que en Ideas y Ayuda).
/// Y al costado van los dos botones (señalar y guardar): 44px del centro + 38 de ancho = 82,
/// que con 172 entran con aire. El shell lo comprueba (`bubble/presence.ts`, `SCREEN_COMPACT_SIZE`).
pub const SCREEN_COMPACT_SIZE: f64 = 172.0;

/// Chat: la ventana se estira a lo ancho para que el panel se despliegue AL LADO de la pantallita.
pub const SCREEN_CHAT_W: f64 = 520.0;
pub const SCREEN_CHAT_H: f64 = 200.0;

/// Bloque (izquierdo) donde queda la pantallita en modo chat. Ajustado para que el panel arranque
/// PEGADO a ella: la pantallita mide 72px, así que con 126 el borde queda a ~27px del panel.
/// El shell dibuja el bloque con este mismo número (`bubble/presence.ts`, `CHAT_ORB_BLOCK`).
pub const SCREEN_CHAT_ORB_BLOCK: f64 = 126.0;

/// Tamaño de la ventana + dónde cae el centro de la pantallita DENTRO de ella, en px lógicos.
///
/// El centro importa porque en el modo chat la pantallita YA NO está en el medio de la ventana
/// (vive en el bloque izquierdo): recentrar a ciegas la haría saltar de lugar.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct ScreenLayout {
    pub width: f64,
    pub height: f64,
    pub center_x: f64,
    pub center_y: f64,
}

impl ScreenLayout {
    pub fn square(size: f64) -> Self {
        Self {
            width: size,
            height: size,
            center_x: size / 2.0,
            center_y: size / 2.0,
        }
    }

    pub fn compact() -> Self {
        Self::square(SCREEN_COMPACT_SIZE)
    }

    pub fn chat() -> Self {
        Self {
            width: SCREEN_CHAT_W,
            height: SCREEN_CHAT_H,
            center_x: SCREEN_CHAT_ORB_BLOCK / 2.0,
            center_y: SCREEN_CHAT_H / 2.0,
        }
    }

    /// El layout que corresponde a un modo abierto/cerrado; cerrado siempre vuelve a compacta.
    pub fn toggled(open: bool, opened: Self) -> Self {
        if open {
            opened
        } else {
            Self::compact()
        }
    }
}

/// Área útil del monitor en px físicos (la del SO, ya sin la barra de tareas).
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct WorkArea {
    pub x: i32,
    pub y: i32,
    pub width: i32,
    pub height: i32,
}

/// Nueva esquina superior-izquierda (px físicos) para que el CENTRO de la pantallita se quede
/// QUIETO en la pantalla al cambiar el tamaño de la ventana, clampeada al área de trabajo.
///
/// Resuelve dos bugs: (1) al crecer, Windows fija la esquina superior-izquierda, así que la
/// pantallita se corría sola y —pegada al borde derecho— la ventana agrandada se salía del monitor y se veía
/// CORTADA; (2) en modo chat la pantallita no está en el centro de la ventana, así que anclar por
/// el centro de la VENTANA la haría saltar. Anclamos por el centro REAL de la pantallita.
pub fn anchored_origin(
    origin: (i32, i32),
    scale: f64,
    old_center: (f64, f64),
    layout: ScreenLayout,
    work_area: Option<WorkArea>,
) -> (i32, i32) {
    let to_px = |value: f64| (value * scale).round() as i32;

    // Dónde está el centro de la pantallita en la pantalla AHORA.
    let screen_x = origin.0 + to_px(old_center.0);
    let screen_y = origin.1 + to_px(old_center.1);

    let mut x = screen_x - to_px(layout.center_x);
    let mut y = screen_y - to_px(layout.center_y);

    if let Some(area) = work_area {
        // `max()` sobre el mínimo: si la ventana es MÁS GRANDE que el área útil, el máximo
        // queda por detrás del mínimo y `clamp` entraría en pánico.
        let max_x = (area.x + area.width - to_px(layout.width)).max(area.x);
        let max_y = (area.y + area.height - to_px(layout.height)).max(area.y);
        x = x.clamp(area.x, max_x);
        y = y.clamp(area.y, max_y);
    }

    (x, y)
}

/// La ventana agrandada, estacionada: dónde estaba Daimon antes de agrandarla (`home`, su
/// centro en la pantalla) y en qué esquina quedó la ventana grande (`at`).
///
/// Hace falta porque cerca de un borde la ventana grande no entra anclada a Daimon y se corre
/// para entrar en el monitor. Al achicarla, anclar por el centro de ESA ventana dejaba a Daimon
/// donde había quedado la ventana y no donde estaba: abriendo la caja desde una esquina
/// terminaba cada vez más cerca del medio de la pantalla.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Parked {
    pub home: (i32, i32),
    pub at: (i32, i32),
}

/// Cuánto puede diferir la esquina de la ventana de donde la dejamos sin que cuente como
/// "la movieron": el gestor de ventanas redondea.
const PARKED_SLACK_PX: i32 = 2;

/// La esquina para el layout nuevo y, si la ventana queda agrandada, dónde volver después.
///
/// Si la ventana sigue donde quedó estacionada, Daimon vuelve a donde estaba antes de
/// agrandarla. Si la persona la arrastró mientras tanto, manda donde está ahora.
pub fn relayout(
    origin: (i32, i32),
    scale: f64,
    old_center: (f64, f64),
    layout: ScreenLayout,
    work_area: Option<WorkArea>,
    parked: Option<Parked>,
) -> ((i32, i32), Option<Parked>) {
    let to_px = |value: f64| (value * scale).round() as i32;
    let untouched = |spot: &Parked| {
        (spot.at.0 - origin.0).abs() <= PARKED_SLACK_PX && (spot.at.1 - origin.1).abs() <= PARKED_SLACK_PX
    };
    let home = parked
        .filter(untouched)
        .map(|spot| spot.home)
        .unwrap_or((origin.0 + to_px(old_center.0), origin.1 + to_px(old_center.1)));

    let next = anchored_origin(home, scale, (0.0, 0.0), layout, work_area);
    let parked = (layout != ScreenLayout::compact()).then_some(Parked { home, at: next });
    (next, parked)
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Una vista agrandada y centrada, para ejercitar el ancla con algo mucho más grande que
    /// la compacta.
    const BIG_W: f64 = 960.0;
    const BIG_H: f64 = 600.0;

    fn big() -> ScreenLayout {
        ScreenLayout {
            width: BIG_W,
            height: BIG_H,
            center_x: BIG_W / 2.0,
            center_y: BIG_H / 2.0,
        }
    }

    const FULL_HD: WorkArea = WorkArea {
        x: 0,
        y: 0,
        width: 1920,
        height: 1040,
    };

    /// Centro de la pantallita en pantalla, para chequear que no se movió.
    fn sphere_center(origin: (i32, i32), layout: ScreenLayout, scale: f64) -> (i32, i32) {
        (
            origin.0 + (layout.center_x * scale).round() as i32,
            origin.1 + (layout.center_y * scale).round() as i32,
        )
    }

    #[test]
    fn compact_centers_the_sphere_in_the_window() {
        assert_eq!(ScreenLayout::compact().center_x, SCREEN_COMPACT_SIZE / 2.0);
        assert_eq!(ScreenLayout::compact().center_y, SCREEN_COMPACT_SIZE / 2.0);
    }

    #[test]
    fn chat_puts_the_sphere_in_the_left_block_not_in_the_middle() {
        let chat = ScreenLayout::chat();
        assert_eq!(chat.width, SCREEN_CHAT_W);
        assert_eq!(chat.center_x, SCREEN_CHAT_ORB_BLOCK / 2.0);
        assert!(
            chat.center_x < chat.width / 2.0,
            "el panel se despliega a la DERECHA de la pantallita"
        );
    }

    #[test]
    fn toggled_always_falls_back_to_compact() {
        assert_eq!(
            ScreenLayout::toggled(true, ScreenLayout::chat()),
            ScreenLayout::chat()
        );
        assert_eq!(
            ScreenLayout::toggled(false, ScreenLayout::chat()),
            ScreenLayout::compact()
        );
    }

    #[test]
    fn growing_to_a_big_view_leaves_the_sphere_where_it_was() {
        let compact = ScreenLayout::compact();
        let origin = (600, 400);
        let before = sphere_center(origin, compact, 1.0);

        let moved = anchored_origin(
            origin,
            1.0,
            (compact.center_x, compact.center_y),
            big(),
            Some(FULL_HD),
        );

        assert_eq!(sphere_center(moved, big(), 1.0), before);
    }

    #[test]
    fn opening_the_chat_leaves_the_sphere_where_it_was() {
        let compact = ScreenLayout::compact();
        let origin = (300, 300);
        let before = sphere_center(origin, compact, 1.0);

        let moved = anchored_origin(
            origin,
            1.0,
            (compact.center_x, compact.center_y),
            ScreenLayout::chat(),
            Some(FULL_HD),
        );

        assert_eq!(sphere_center(moved, ScreenLayout::chat(), 1.0), before);
        assert_eq!(moved.1, 300 + 86 - 100, "el alto también se ancla");
    }

    #[test]
    fn shrinking_back_from_the_chat_leaves_the_sphere_where_it_was() {
        let chat = ScreenLayout::chat();
        let origin = (300, 282);
        let before = sphere_center(origin, chat, 1.0);

        let moved = anchored_origin(
            origin,
            1.0,
            (chat.center_x, chat.center_y),
            ScreenLayout::compact(),
            Some(FULL_HD),
        );

        assert_eq!(sphere_center(moved, ScreenLayout::compact(), 1.0), before);
    }

    /// Una vista grande tiene que entrar entera en el monitor
    /// aunque la pantallita esté en una esquina, y volver a su lugar al cerrar.
    #[test]
    fn a_big_view_fits_the_monitor_from_a_corner_and_comes_back() {
        let compact = ScreenLayout::compact();
        let origin = (FULL_HD.width - 172, FULL_HD.height - 172);

        let opened = anchored_origin(
            origin,
            1.0,
            (compact.center_x, compact.center_y),
            big(),
            Some(FULL_HD),
        );
        assert!(opened.0 >= FULL_HD.x && opened.0 + BIG_W as i32 <= FULL_HD.x + FULL_HD.width);
        assert!(opened.1 >= FULL_HD.y && opened.1 + BIG_H as i32 <= FULL_HD.y + FULL_HD.height);

        // Sin tocar el borde (lejos de la esquina) abre y cierra sin mover a Daimon.
        let middle = (600, 300);
        let center = sphere_center(middle, compact, 1.0);
        let grown = anchored_origin(middle, 1.0, (compact.center_x, compact.center_y), big(), Some(FULL_HD));
        let snip = big();
        let back = anchored_origin(grown, 1.0, (snip.center_x, snip.center_y), compact, Some(FULL_HD));
        assert_eq!(sphere_center(back, compact, 1.0), center);
    }

    /// El bug original: con la pantallita pegada al borde derecho, la ventana agrandada se
    /// salía del monitor.
    #[test]
    fn a_grown_window_never_falls_off_the_right_edge() {
        let compact = ScreenLayout::compact();
        let origin = (1920 - 172, 500);

        let (x, y) = anchored_origin(
            origin,
            1.0,
            (compact.center_x, compact.center_y),
            big(),
            Some(FULL_HD),
        );

        assert_eq!(x, 1920 - BIG_W as i32, "clampeada al borde derecho del área útil");
        assert!(x + BIG_W as i32 <= FULL_HD.width, "la vista entra entera");
        assert!(y >= 0 && y + BIG_H as i32 <= FULL_HD.height);
    }

    #[test]
    fn a_grown_window_never_falls_off_the_top_left_corner() {
        let compact = ScreenLayout::compact();
        let (x, y) = anchored_origin(
            (0, 0),
            1.0,
            (compact.center_x, compact.center_y),
            big(),
            Some(FULL_HD),
        );

        assert_eq!((x, y), (0, 0));
    }

    #[test]
    fn clamps_into_a_secondary_monitor_with_a_negative_origin() {
        let area = WorkArea {
            x: -1920,
            y: -200,
            width: 1920,
            height: 1080,
        };
        let compact = ScreenLayout::compact();

        let (x, y) = anchored_origin(
            (-1920, -200),
            1.0,
            (compact.center_x, compact.center_y),
            big(),
            Some(area),
        );

        assert_eq!(
            (x, y),
            (-1920, -200),
            "no se escapa por arriba del monitor 2"
        );
    }

    /// Sin este `max()` el `clamp` entraba en pánico (min > max) y se llevaba puesta la app.
    #[test]
    fn survives_a_work_area_smaller_than_the_window() {
        let tiny = WorkArea {
            x: 10,
            y: 20,
            width: 100,
            height: 100,
        };
        let compact = ScreenLayout::compact();

        let (x, y) = anchored_origin(
            (0, 0),
            1.0,
            (compact.center_x, compact.center_y),
            big(),
            Some(tiny),
        );

        assert_eq!((x, y), (10, 20));
    }

    #[test]
    fn honours_the_dpi_scale_when_anchoring() {
        let compact = ScreenLayout::compact();
        let origin = (600, 400);
        let before = sphere_center(origin, compact, 1.5);

        let moved = anchored_origin(
            origin,
            1.5,
            (compact.center_x, compact.center_y),
            big(),
            Some(WorkArea {
                x: 0,
                y: 0,
                width: 2880,
                height: 1560,
            }),
        );

        assert_eq!(sphere_center(moved, big(), 1.5), before);
    }

    #[test]
    fn without_a_monitor_it_still_anchors_but_does_not_clamp() {
        let compact = ScreenLayout::compact();
        let (x, y) = anchored_origin(
            (0, 0),
            1.0,
            (compact.center_x, compact.center_y),
            big(),
            None,
        );

        assert_eq!(
            (x, y),
            (86 - BIG_W as i32 / 2, 86 - BIG_H as i32 / 2),
            "sin monitor no hay a qué clampear"
        );
    }

    /// Cerca de un borde la ventana grande se corre para entrar en el monitor. Al cerrarla,
    /// Daimon vuelve a donde estaba, no a donde quedó la ventana.
    #[test]
    fn closing_a_view_that_had_to_shift_puts_daimon_back_where_it_was() {
        let compact = ScreenLayout::compact();
        let corner = (FULL_HD.width - 172, FULL_HD.height - 172);
        let before = sphere_center(corner, compact, 1.0);

        for opened in [big(), ScreenLayout::chat()] {
            let (grown, parked) = relayout(corner, 1.0, (compact.center_x, compact.center_y), opened, Some(FULL_HD), None);
            assert!(grown.0 + opened.width as i32 <= FULL_HD.width, "la vista entra en el monitor");
            let (back, left) = relayout(grown, 1.0, (opened.center_x, opened.center_y), compact, Some(FULL_HD), parked);

            assert_eq!(sphere_center(back, compact, 1.0), before);
            assert_eq!(left, None, "compacta no deja nada estacionado");
        }
    }

    /// Pasar de una vista agrandada a otra no
    /// pierde de dónde salió Daimon.
    #[test]
    fn going_through_two_views_still_comes_back_home() {
        let compact = ScreenLayout::compact();
        let corner = (FULL_HD.width - 172, 0);
        let before = sphere_center(corner, compact, 1.0);

        let chat = ScreenLayout::chat();
        let snip = big();
        let (at_chat, parked) = relayout(corner, 1.0, (compact.center_x, compact.center_y), chat, Some(FULL_HD), None);
        let (at_snip, parked) = relayout(at_chat, 1.0, (chat.center_x, chat.center_y), snip, Some(FULL_HD), parked);
        let (back, _) = relayout(at_snip, 1.0, (snip.center_x, snip.center_y), compact, Some(FULL_HD), parked);

        assert_eq!(sphere_center(back, compact, 1.0), before);
    }

    /// Si la persona arrastró la ventana agrandada, lo estacionado ya no vale: Daimon se
    /// queda donde lo dejó, no salta a donde estaba antes.
    #[test]
    fn a_view_dragged_while_open_stays_where_it_was_left() {
        let compact = ScreenLayout::compact();
        let chat = ScreenLayout::chat();
        let corner = (FULL_HD.width - 172, FULL_HD.height - 172);
        let (_, parked) = relayout(corner, 1.0, (compact.center_x, compact.center_y), chat, Some(FULL_HD), None);

        let dragged = (300, 400);
        let (back, _) = relayout(dragged, 1.0, (chat.center_x, chat.center_y), compact, Some(FULL_HD), parked);

        assert_eq!(sphere_center(back, compact, 1.0), sphere_center(dragged, chat, 1.0));
    }

    /// Sin nada estacionado es el ancla de siempre.
    #[test]
    fn with_nothing_parked_it_anchors_like_before() {
        let compact = ScreenLayout::compact();
        let origin = (600, 300);
        let (next, parked) = relayout(origin, 1.25, (compact.center_x, compact.center_y), ScreenLayout::chat(), Some(FULL_HD), None);

        assert_eq!(next, anchored_origin(origin, 1.25, (compact.center_x, compact.center_y), ScreenLayout::chat(), Some(FULL_HD)));
        assert_eq!(parked.map(|spot| spot.at), Some(next));
    }
}
