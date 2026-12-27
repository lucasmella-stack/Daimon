use daimon_traje::nube::recomendacion;
use daimon_traje::{Huella, Papel, PapelPerfil, Perfil, Perillas};

fn papel(lento: bool, apagado: bool) -> PapelPerfil {
    PapelPerfil {
        model_id: "m".into(),
        rank: 1,
        perillas: Perillas {
            capas_placa: 0,
            n_cpu_moe: None,
            ctx: 16384,
            ubatch: 512,
            hilos: 4,
        },
        medicion: None,
        lento,
        apagado,
        fijo: false,
        fecha: "2026-12-15".into(),
    }
}

fn perfil(charla: (bool, bool), codigo: (bool, bool)) -> Perfil {
    let mut p = Perfil::nuevo(Huella {
        placa: None,
        vram_mb: 0,
        ram_mb: 8000,
        nucleos: 4,
        motor: "b1".into(),
    });
    p.papeles.insert(Papel::Charla, papel(charla.0, charla.1));
    p.papeles.insert(Papel::Codigo, papel(codigo.0, codigo.1));
    // La visión apagada sola no alcanza para mandar a la nube: la charla y el código mandan.
    p.papeles.insert(Papel::Imagenes, papel(false, true));
    p
}

#[test]
fn con_charla_y_codigo_bien_no_recomienda_la_nube() {
    assert_eq!(recomendacion(&perfil((false, false), (false, false))), None);
}

#[test]
fn codigo_apagado_recomienda_la_nube_y_dice_por_que() {
    let motivo = recomendacion(&perfil((false, false), (false, true))).expect("recomienda");
    assert!(motivo.contains("código"), "{motivo}");
}

#[test]
fn charla_lenta_recomienda_la_nube() {
    let motivo = recomendacion(&perfil((true, false), (false, false))).expect("recomienda");
    assert!(motivo.contains("charla"), "{motivo}");
}

#[test]
fn sin_papeles_en_el_perfil_recomienda_la_nube() {
    let mut p = perfil((false, false), (false, false));
    p.papeles.clear();
    assert!(recomendacion(&p).is_some());
}
