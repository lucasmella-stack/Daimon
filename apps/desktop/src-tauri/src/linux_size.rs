//! La ventana que agranda el sistema y la app no se entera (29/11/2026).
//!
//! En GNOME, con la app en XWayland: después de minimizarla y volver, si el sistema le cambia el
//! tamaño (arrastrarla arriba, Súper+↑, el mosaico) la ventana X pasa a medir lo nuevo pero GTK
//! sigue con lo de antes, y la página queda dibujada en una esquina sobre un fondo negro.
//! `gnome-shell` anota «Frame has assigned frame counter but no frame drawn time» cada vez. Con el
//! botón de la propia barra (`toggleMaximize`, que lo pide GTK) no pasa, y sin haber minimizado
//! antes tampoco.
//!
//! Reproducido mandándole a la ventana los mismos pedidos que manda el gestor (`_NET_WM_STATE`):
//! X decía 1920×1080 y la página 1280×820, y quedaba así unas siete veces de cada diez. GDK sí
//! sabe que está maximizada; lo que no cambia es lo que GTK le asigna a la ventana. No se encontró
//! por qué. Se probó pedirle a GTK el tamaño real, uno apenas distinto, traerla al frente,
//! re-maximizarla, redimensionar la ventana de GDK y destrabar sus actualizaciones: nada la mueve.
//! Lo único que la arregla es ocultarla y volver a mostrarla, que le hace rehacer todo.
//!
//! Así que se mira: cada medio segundo se le pregunta al servidor X cuánto mide de verdad la
//! ventana, y si dos veces seguidas no coincide con lo que GTK tiene asignado, se oculta y se
//! muestra. Es un parpadeo, una vez. Efecto conocido: al sacarla después de maximizada, GNOME le
//! da su tamaño por defecto y no el que tenía antes.

use std::time::Duration;

use gtk::glib;
use gtk::prelude::{GtkWindowExt, WidgetExt};
use tauri::WebviewWindow;

/// Cada cuánto se compara. Dos lecturas seguidas distintas son ~1 s: más que cualquier cambio de
/// tamaño en curso, menos que lo que tarda alguien en notar el recorte.
const EVERY: Duration = Duration::from_millis(500);
const READINGS_TO_ACT: u8 = 2;

/// Lo que el vigía recuerda entre una lectura y la siguiente.
#[derive(Debug, Default, PartialEq)]
pub(crate) struct Watch {
    /// Lecturas seguidas con desfase y el MISMO tamaño real.
    mismatched: u8,
    /// El tamaño real de la última lectura con desfase. Mientras alguien arrastra el borde cada
    /// lectura trae otro: eso es un cambio en curso, no una ventana trabada, y rehacerla ahí la
    /// haría parpadear en plena mano.
    last_real: Option<(i32, i32)>,
    /// El tamaño real para el que ya se intentó y no alcanzó: no se insiste (sería un parpadeo
    /// cada segundo) hasta que la ventana cambie otra vez.
    gave_up_on: Option<(i32, i32)>,
}

impl Watch {
    /// Si con esta lectura ya toca rehacer la ventana.
    pub(crate) fn step(&mut self, real: (i32, i32), assigned: (i32, i32)) -> bool {
        // Una ventana sin tamaño todavía (recién creada, 1×1) no se corrige.
        if real == assigned || real.0 <= 1 || real.1 <= 1 {
            *self = Self::default();
            return false;
        }
        if self.gave_up_on == Some(real) {
            return false;
        }
        if self.last_real != Some(real) {
            self.mismatched = 0;
            self.last_real = Some(real);
        }
        self.mismatched += 1;
        if self.mismatched < READINGS_TO_ACT {
            return false;
        }
        self.mismatched = 0;
        self.gave_up_on = Some(real);
        true
    }
}

/// Vigila la ventana mientras viva. Hay que llamarla desde el hilo principal (el de GTK).
pub(crate) fn watch(window: &WebviewWindow) {
    let Ok(gtk_window) = window.gtk_window() else {
        return;
    };
    let weak = glib::object::ObjectExt::downgrade(&gtk_window);
    let mut state = Watch::default();
    glib::timeout_add_local(EVERY, move || {
        let Some(gtk_window) = weak.upgrade() else {
            return glib::ControlFlow::Break;
        };
        let Some(native) = gtk_window.window().filter(|_| gtk_window.is_visible()) else {
            state = Watch::default();
            return glib::ControlFlow::Continue;
        };
        // `geometry` le pregunta al servidor X; lo asignado es lo que GTK cree.
        let (_, _, width, height) = native.geometry();
        let assigned = (gtk_window.allocated_width(), gtk_window.allocated_height());
        if state.step((width, height), assigned) {
            eprintln!(
                "[daimon] ventana: X mide {width}×{height} y GTK tenía {}×{}; se oculta y se muestra para que se rehaga",
                assigned.0, assigned.1
            );
            gtk_window.hide();
            gtk_window.show();
            gtk_window.present();
        }
        glib::ControlFlow::Continue
    });
}

#[cfg(test)]
mod tests {
    use super::Watch;

    const SMALL: (i32, i32) = (1280, 820);
    const BIG: (i32, i32) = (1920, 1080);

    #[test]
    fn con_el_mismo_tamano_no_pasa_nada() {
        let mut watch = Watch::default();
        assert!(!watch.step(SMALL, SMALL));
        assert!(!watch.step(SMALL, SMALL));
        assert_eq!(watch, Watch::default());
    }

    #[test]
    fn un_desfase_suelto_espera_y_dos_seguidos_rehacen_la_ventana() {
        let mut watch = Watch::default();
        // El primero puede ser un cambio de tamaño en curso.
        assert!(!watch.step(BIG, SMALL));
        assert!(watch.step(BIG, SMALL));
        // Arreglada, todo vuelve a cero y un desfase nuevo se atiende igual.
        assert!(!watch.step(BIG, BIG));
        assert!(!watch.step(SMALL, BIG));
        assert!(watch.step(SMALL, BIG));
    }

    #[test]
    fn un_desfase_que_se_corrige_solo_no_cuenta() {
        let mut watch = Watch::default();
        assert!(!watch.step(BIG, SMALL));
        assert!(!watch.step(BIG, BIG));
        assert!(!watch.step(BIG, SMALL));
    }

    #[test]
    fn si_rehacerla_no_alcanzo_no_se_insiste_hasta_que_cambie_otra_vez() {
        let mut watch = Watch::default();
        assert!(!watch.step(BIG, SMALL));
        assert!(watch.step(BIG, SMALL));
        // Sigue igual: no parpadea cada segundo.
        for _ in 0..6 {
            assert!(!watch.step(BIG, SMALL));
        }
        // Otro tamaño real es otro episodio.
        assert!(!watch.step((1600, 900), SMALL));
        assert!(watch.step((1600, 900), SMALL));
    }

    #[test]
    fn mientras_el_tamano_real_sigue_cambiando_no_se_toca() {
        // /optimus 29/11: dos lecturas con desfase alcanzaban aunque fueran de tamaños distintos
        // (alguien arrastrando el borde), y la ventana se ocultaba y mostraba a mitad del arrastre.
        let mut watch = Watch::default();
        assert!(!watch.step((1300, 830), SMALL));
        assert!(!watch.step((1400, 850), SMALL));
        assert!(!watch.step((1500, 900), SMALL));
        // Soltó y quedó trabada en ese tamaño: ahora sí.
        assert!(watch.step((1500, 900), SMALL));
    }

    #[test]
    fn una_ventana_sin_tamano_todavia_no_se_corrige() {
        let mut watch = Watch::default();
        assert!(!watch.step((1, 1), SMALL));
        assert!(!watch.step((1, 1), SMALL));
        assert!(!watch.step((0, 600), SMALL));
        assert!(!watch.step((600, 1), SMALL));
        assert!(!watch.step((600, 1), SMALL));
    }
}
