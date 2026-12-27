use daimon_traje::busqueda::{
    CAPAS_MOE, CTX_MAX, Escalon, FallaCarga, Medidor, Presupuesto, calibrar_papel, piso,
};
use daimon_traje::{Libre, Medicion, Papel, Perillas};
use serde_json::{Value, json};

/// MoE falso calibrado al punto medido del catálogo (Mellum: 3,4 GB con 21 expertos afuera):
/// 1500 + 3523 * (1 - 21/48) = 3482 MB, que son 3,4 GB. Denso fijo, expertos reparten.
const DENSO_MOE_FALSO_MB: f64 = 1500.0;
const EXPERTOS_MOE_FALSO_MB: f64 = 3523.0;
/// Capas del modelo denso falso: `capas_placa / CAPAS_DENSO_FALSO` es la parte en placa.
const CAPAS_DENSO_FALSO: u32 = 34;

/// Simula una placa de `vram_fisica_mb`. El denso pide `vram_mb * capas / total`. El MoE pide
/// `denso + expertos * (1 - n_cpu_moe / 48)`, con capas en placa; sin capas en placa, nada.
/// La velocidad baja linealmente con lo que va al procesador.
struct MedidorFalso {
    vram_fisica_mb: u64,
    ctx_maximo: u32,
    tps_placa: f64,
    tps_cpu: f64,
    /// MB de caché por cada 1024 de contexto (0: el contexto no pesa en placa).
    kv_mb_por_k: f64,
    no_arranca: Vec<String>,
    /// Un `model_id` por cada vez que la búsqueda pidió una medición.
    medidas: Vec<String>,
}

impl MedidorFalso {
    fn con_placa(vram_fisica_mb: u64) -> Self {
        Self {
            vram_fisica_mb,
            ctx_maximo: CTX_MAX,
            tps_placa: 40.0,
            tps_cpu: 6.0,
            kv_mb_por_k: 0.0,
            no_arranca: vec![],
            medidas: vec![],
        }
    }
}

fn fraccion_en_cpu(e: &Escalon, p: &Perillas) -> f64 {
    if e.moe {
        if p.capas_placa == 0 {
            1.0
        } else {
            p.n_cpu_moe.unwrap_or(0) as f64 / CAPAS_MOE as f64
        }
    } else {
        1.0 - p.capas_placa.min(CAPAS_DENSO_FALSO) as f64 / CAPAS_DENSO_FALSO as f64
    }
}

fn vram_falsa(e: &Escalon, p: &Perillas) -> u64 {
    if e.moe {
        if p.capas_placa == 0 {
            return 0;
        }
        let n = p.n_cpu_moe.unwrap_or(0) as f64;
        (DENSO_MOE_FALSO_MB + EXPERTOS_MOE_FALSO_MB * (1.0 - n / CAPAS_MOE as f64)).round() as u64
    } else {
        let capas = p.capas_placa.min(CAPAS_DENSO_FALSO) as f64;
        (e.vram_mb as f64 * capas / CAPAS_DENSO_FALSO as f64).round() as u64
    }
}

impl Medidor for MedidorFalso {
    fn medir(&mut self, _papel: Papel, e: &Escalon, p: &Perillas) -> Result<Medicion, FallaCarga> {
        self.medidas.push(e.model_id.clone());
        if self.no_arranca.contains(&e.model_id) {
            return Err(FallaCarga::NoArranca(format!("{} no arranca", e.model_id)));
        }
        let vram = vram_falsa(e, p) + (self.kv_mb_por_k * p.ctx as f64 / 1024.0).round() as u64;
        if vram > self.vram_fisica_mb || p.ctx > self.ctx_maximo {
            return Err(FallaCarga::SinMemoria);
        }
        let cpu = fraccion_en_cpu(e, p);
        let hilos = p.hilos.min(6) as f64 / 6.0;
        let ubatch = if p.ubatch == 512 { 1.0 } else { 0.95 };
        let tps = (self.tps_placa * (1.0 - cpu) + self.tps_cpu * cpu) * hilos * ubatch;
        Ok(Medicion {
            escribe_tps: tps,
            lee_tps: tps * 2.0,
            vram_mb: vram,
            ram_mb: e.ram_mb,
            segundos_imagen: Some(60.0 / tps),
        })
    }
}

fn escalon(valor: Value) -> Escalon {
    Escalon::desde_json(&valor).expect("el fixture tiene que leerse")
}

/// Charla rank 1: e4b, 4 GB en placa. Instalado para el test (en el catálogo real no lo está).
fn e4b() -> Escalon {
    escalon(json!({
        "role": "charla", "rank": 1, "model_id": "gemma-4-e4b",
        "files": {"DAIMON_CHARLA_GGUF": "gemma-4-E4B-it-Q4_0.gguf"},
        "vram_gb": 4.0, "ram_gb": 10.0, "basis": "medido",
        "moe": false, "installed": true, "downloadable": true
    }))
}

/// Charla rank 2: E2B de daimon-o, 1,6 GB en placa.
fn e2b() -> Escalon {
    escalon(json!({
        "role": "charla", "rank": 2, "model_id": "daimon-o",
        "files": {"DAIMON_CHARLA_GGUF": "gemma-4-E2B_q4_0-it.gguf"},
        "vram_gb": 1.6, "ram_gb": 4.4, "basis": "medido",
        "moe": false, "installed": true, "downloadable": true
    }))
}

/// Código rank 1: Mellum MoE. `vram_gb` 3.4 y `ram_gb` 8.3 son los del catálogo
/// (`services/host/daimon_host/model_catalog.py`, escalera de código, el punto medido de
/// `motor-mellum-codigo.md`: 3,4 GB de VRAM con 21 capas de expertos afuera).
fn mellum() -> Escalon {
    escalon(json!({
        "role": "codigo", "rank": 1, "model_id": "daimon-o",
        "files": {"DAIMON_LLM_GGUF": "Mellum2.1-12B-A2.5B-Thinking-MTP-Q4_K_M.gguf"},
        "vram_gb": 3.4, "ram_gb": 8.3, "basis": "estimado",
        "moe": true, "installed": true, "downloadable": true
    }))
}

fn glm_ocr() -> Escalon {
    escalon(json!({
        "role": "capturas", "rank": 1, "model_id": "daimon-o",
        "files": {"DAIMON_OCR_GGUF": "GLM-OCR-Q8_0.gguf"},
        "vram_gb": 1.4, "ram_gb": 1.4, "basis": "estimado",
        "moe": false, "installed": true, "downloadable": true
    }))
}

fn qwen_vista() -> Escalon {
    escalon(json!({
        "role": "imagenes", "rank": 1, "model_id": "daimon-o",
        "files": {"DAIMON_VISTA_GGUF": "Qwen3VL-2B-Instruct-Q4_K_M.gguf"},
        "vram_gb": 1.6, "ram_gb": 1.6, "basis": "estimado",
        "moe": false, "installed": true, "downloadable": true
    }))
}

#[test]
fn ram_por_encima_del_presupuesto_no_se_mide() {
    // e4b pide 10 GB de RAM y sólo hay 9856 libres: cargarlo para medir rompe el margen. Aunque
    // su VRAM entre, no tiene que llegar al medidor. e2b (4,4 GB de RAM) sí se mide.
    let pres = Presupuesto::desde_libre(
        Libre {
            vram_mb: 8192,
            ram_mb: 16000,
        },
        6,
    );
    let mut med = MedidorFalso::con_placa(8192);

    let perfil = calibrar_papel(Papel::Charla, &[e4b(), e2b()], &pres, &mut med)
        .perfil
        .expect("E2B tenía que entrar");

    assert_eq!(perfil.rank, 2);
    assert!(
        med.medidas.iter().all(|m| m != "gemma-4-e4b"),
        "e4b no debía medirse: {:?}",
        med.medidas
    );
}

#[test]
fn placa_4gb_mellum_reparte_expertos() {
    let pres = Presupuesto::desde_libre(
        Libre {
            vram_mb: 4096,
            ram_mb: 16000,
        },
        6,
    );
    let mut med = MedidorFalso::con_placa(4096);

    let r = calibrar_papel(Papel::Codigo, &[mellum()], &pres, &mut med);

    let perfil = r.perfil.expect("Mellum tenía que entrar en 4 GB");
    let n = perfil.perillas.n_cpu_moe.expect("un MoE lleva n_cpu_moe");
    // El fake está calibrado a 21 expertos afuera (el punto del catálogo, 3,4 GB). El rango
    // admite ±1 por el redondeo de 3,4 GB. Que la 1650 real dé 26..=30 con la charla al lado se
    // comprueba en la Tarea 10, con placa.
    assert!(
        (20..=22).contains(&n),
        "n_cpu_moe = {n}, tiene que caer cerca del punto medido (21)"
    );
    assert!(!perfil.lento);
}

#[test]
fn codigo_grilla_gana_el_mas_rapido() {
    let pres = Presupuesto::desde_libre(
        Libre {
            vram_mb: 4096,
            ram_mb: 16000,
        },
        6,
    );
    let mut med = MedidorFalso::con_placa(4096);

    let perfil = calibrar_papel(Papel::Codigo, &[mellum()], &pres, &mut med)
        .perfil
        .expect("Mellum tenía que entrar");

    // Con 6 núcleos la grilla es hilos {2, 4} y ubatch {256, 512}: gana 512 con 4 hilos.
    assert_eq!(perfil.perillas.ubatch, 512);
    assert_eq!(perfil.perillas.hilos, 4);
}

#[test]
fn placa_8gb_charla_sube_de_escalon() {
    let pres = Presupuesto::desde_libre(
        Libre {
            vram_mb: 8192,
            ram_mb: 18000,
        },
        6,
    );
    let mut med = MedidorFalso::con_placa(8192);

    let perfil = calibrar_papel(Papel::Charla, &[e4b(), e2b()], &pres, &mut med)
        .perfil
        .expect("la charla tenía que entrar");

    assert_eq!(perfil.rank, 1);
    assert_eq!(perfil.model_id, "gemma-4-e4b");
}

#[test]
fn placa_2gb_charla_baja_de_escalon() {
    // RAM libre alta para que e4b no se descarte por RAM: así se prueba el piso de velocidad.
    let pres = Presupuesto::desde_libre(
        Libre {
            vram_mb: 2048,
            ram_mb: 18000,
        },
        6,
    );
    let mut med = MedidorFalso::con_placa(2048);

    let perfil = calibrar_papel(Papel::Charla, &[e4b(), e2b()], &pres, &mut med)
        .perfil
        .expect("la charla tenía que entrar");

    assert_eq!(perfil.rank, 2, "e4b con 2 GB no llega a 20 tok/s");
    assert_eq!(perfil.model_id, "daimon-o");
    assert!(!perfil.lento);
}

#[test]
fn sin_placa_todo_procesador() {
    let pres = Presupuesto::desde_libre(
        Libre {
            vram_mb: 0,
            ram_mb: 16000,
        },
        6,
    );
    let casos = [
        (Papel::Charla, vec![e4b(), e2b()]),
        (Papel::Codigo, vec![mellum()]),
        (Papel::Capturas, vec![glm_ocr()]),
        (Papel::Imagenes, vec![qwen_vista()]),
    ];
    for (papel, escalera) in casos {
        let mut med = MedidorFalso::con_placa(0);
        if let Some(perfil) = calibrar_papel(papel, &escalera, &pres, &mut med).perfil {
            assert_eq!(
                perfil.perillas.capas_placa, 0,
                "{papel:?} sin placa tiene que quedar todo en el procesador"
            );
        }
    }
}

#[test]
fn nada_llega_al_piso_queda_lento() {
    let pres = Presupuesto::desde_libre(
        Libre {
            vram_mb: 8192,
            ram_mb: 18000,
        },
        6,
    );
    let mut med = MedidorFalso {
        tps_placa: 3.0,
        tps_cpu: 1.0,
        ..MedidorFalso::con_placa(8192)
    };

    let perfil = calibrar_papel(Papel::Charla, &[e4b()], &pres, &mut med)
        .perfil
        .expect("sin piso igual queda el más rápido, marcado como lento");

    assert!(perfil.lento);
    assert!(perfil.medicion.is_some());
}

#[test]
fn nada_entra_queda_apagado() {
    // Sin RAM libre no entra nada: ni con todo en el procesador.
    let pres = Presupuesto::desde_libre(
        Libre {
            vram_mb: 8192,
            ram_mb: 1000,
        },
        6,
    );
    let mut med = MedidorFalso::con_placa(8192);

    let r = calibrar_papel(Papel::Charla, &[e4b(), e2b()], &pres, &mut med);

    assert!(r.perfil.is_none(), "None significa apagado");
}

#[test]
fn no_arranca_salta_escalon() {
    let pres = Presupuesto::desde_libre(
        Libre {
            vram_mb: 8192,
            ram_mb: 18000,
        },
        6,
    );
    let mut med = MedidorFalso {
        no_arranca: vec!["gemma-4-e4b".into()],
        ..MedidorFalso::con_placa(8192)
    };

    let perfil = calibrar_papel(Papel::Charla, &[e4b(), e2b()], &pres, &mut med)
        .perfil
        .expect("E2B tenía que entrar");

    assert_eq!(perfil.rank, 2);
    assert_eq!(perfil.model_id, "daimon-o");
}

#[test]
fn codigo_no_baja_de_16k() {
    let pres = Presupuesto::desde_libre(
        Libre {
            vram_mb: 4096,
            ram_mb: 16000,
        },
        6,
    );

    // Si ni con 16384 entra, el código queda apagado: no baja de 16k.
    let mut med = MedidorFalso {
        ctx_maximo: 8192,
        ..MedidorFalso::con_placa(4096)
    };
    assert!(
        calibrar_papel(Papel::Codigo, &[mellum()], &pres, &mut med)
            .perfil
            .is_none()
    );

    // Con 16384 sí entra: el contexto queda en 16384, no más abajo.
    let mut med = MedidorFalso {
        ctx_maximo: 20000,
        ..MedidorFalso::con_placa(4096)
    };
    let perfil = calibrar_papel(Papel::Codigo, &[mellum()], &pres, &mut med)
        .perfil
        .expect("con 16k tenía que entrar");
    assert_eq!(perfil.perillas.ctx, 16384);
}

#[test]
fn piso_aplica_los_pisos_de_las_restricciones() {
    let med = |tps: f64, seg: Option<f64>| Medicion {
        escribe_tps: tps,
        lee_tps: tps,
        vram_mb: 0,
        ram_mb: 0,
        segundos_imagen: seg,
    };

    assert!(piso(Papel::Charla, &med(20.0, None), 2048));
    assert!(!piso(Papel::Charla, &med(19.9, None), 2048));
    assert!(piso(Papel::Codigo, &med(10.0, None), 16384));
    assert!(
        !piso(Papel::Codigo, &med(30.0, None), 8192),
        "código con ctx < 16k no cumple"
    );
    assert!(piso(Papel::Imagenes, &med(0.0, Some(15.0)), 2048));
    assert!(!piso(Papel::Capturas, &med(0.0, Some(15.1)), 2048));
    assert!(
        !piso(Papel::Capturas, &med(0.0, None), 2048),
        "sin medir la imagen no cumple"
    );
}

#[test]
fn desde_json_traduce_gb_basis_e_instalado() {
    let e = e4b();
    assert_eq!(e.vram_mb, 4096);
    assert_eq!(e.ram_mb, 10240);
    assert!(!e.estimado);
    assert!(e.instalado);
    assert_eq!(e.archivos["DAIMON_CHARLA_GGUF"], "gemma-4-E4B-it-Q4_0.gguf");

    let m = mellum();
    assert!(m.moe);
    assert!(m.estimado);
}

#[test]
fn desde_libre_descuenta_los_margenes() {
    let pres = Presupuesto::desde_libre(
        Libre {
            vram_mb: 4096,
            ram_mb: 16000,
        },
        6,
    );
    assert_eq!(pres.vram_mb, 3496);
    assert_eq!(pres.ram_mb, 9856);
    assert_eq!(pres.nucleos, 6);

    let chico = Presupuesto::desde_libre(
        Libre {
            vram_mb: 100,
            ram_mb: 100,
        },
        2,
    );
    assert_eq!(chico.vram_mb, 0, "nunca negativo");
    assert_eq!(chico.ram_mb, 0);
}

/// Graba el contexto de cada carga pedida y mide bien: sólo importa el primer pedido.
struct Grabador {
    ctx: Vec<u32>,
}

impl Medidor for Grabador {
    fn medir(&mut self, _papel: Papel, _e: &Escalon, p: &Perillas) -> Result<Medicion, FallaCarga> {
        self.ctx.push(p.ctx);
        Ok(Medicion {
            escribe_tps: 100.0,
            lee_tps: 100.0,
            vram_mb: 1,
            ram_mb: 1,
            segundos_imagen: Some(1.0),
        })
    }
}

#[test]
fn ctx_inicial_es_el_techo_de_cada_papel() {
    let presu = daimon_traje::busqueda::Presupuesto {
        vram_mb: 8000,
        ram_mb: 20000,
        nucleos: 8,
    };
    let casos = [
        (Papel::Charla, e4b(), 8192),
        (Papel::Capturas, glm_ocr(), 4096),
        (Papel::Imagenes, qwen_vista(), 4096),
        (Papel::Codigo, mellum(), 32768),
    ];
    for (papel, esc, esperado) in casos {
        let mut g = Grabador { ctx: Vec::new() };
        daimon_traje::busqueda::calibrar_papel(papel, std::slice::from_ref(&esc), &presu, &mut g);
        assert_eq!(g.ctx.first().copied(), Some(esperado), "{papel:?}");
    }
}

#[test]
fn pasarse_del_presupuesto_tambien_baja_el_contexto() {
    // Carga, pero se pasa de lo que queda: es falta de memoria igual que un OOM. Con 32k no entra
    // ni con todos los expertos afuera; con 16k sí (1650 real, 15/12: quedaba apagado).
    let pres = Presupuesto {
        vram_mb: 1700,
        ram_mb: 16000,
        nucleos: 6,
    };
    let mut med = MedidorFalso {
        kv_mb_por_k: 10.0,
        ..MedidorFalso::con_placa(4096)
    };

    let perfil = calibrar_papel(Papel::Codigo, &[mellum()], &pres, &mut med)
        .perfil
        .expect("con 16k entraba: no tenía que quedar apagado");

    assert_eq!(perfil.perillas.ctx, 16384);
    assert_eq!(perfil.perillas.n_cpu_moe, Some(CAPAS_MOE));
    assert!(perfil.perillas.capas_placa > 0);
}

#[test]
fn moe_que_no_entra_en_placa_va_al_procesador() {
    // Queda placa, pero ni con todos los expertos afuera entra: igual que sin placa, el MoE
    // corre entero en el procesador en vez de quedar apagado.
    let pres = Presupuesto {
        vram_mb: 500,
        ram_mb: 16000,
        nucleos: 6,
    };
    let mut med = MedidorFalso::con_placa(4096);

    let perfil = calibrar_papel(Papel::Codigo, &[mellum()], &pres, &mut med)
        .perfil
        .expect("en el procesador entraba: no tenía que quedar apagado");

    assert_eq!(perfil.perillas.capas_placa, 0);
    assert_eq!(perfil.perillas.n_cpu_moe, Some(CAPAS_MOE));
}

#[test]
fn sin_vram_libre_el_denso_no_recorre_capas() {
    // Sin placa (o sin nvidia-smi) el motor corre en el procesador aunque le pidan capas: cada
    // carga "entra" con 0 MB. Recorrer 0..99 eran 8 cargas para nada y el perfil quedaba con
    // capas 99 sin placa (1650 sin nvidia-smi, 15/12). Sin VRAM se mide una vez, con 0 capas.
    let pres = Presupuesto {
        vram_mb: 0,
        ram_mb: 16000,
        nucleos: 6,
    };
    let mut med = MedidorFalso::con_placa(8192);

    let perfil = calibrar_papel(Papel::Charla, &[e2b()], &pres, &mut med)
        .perfil
        .expect("en el procesador entraba");

    assert_eq!(perfil.perillas.capas_placa, 0);
    assert_eq!(med.medidas.len(), 1, "una sola carga: {:?}", med.medidas);
}
