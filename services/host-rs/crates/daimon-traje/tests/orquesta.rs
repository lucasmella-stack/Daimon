//! Orquesta del traje con un Medidor falso y un python falso (`DAIMON_TRAJE_PYTHON`): nunca corre
//! un motor ni toca el directorio de configuración real.

use std::cell::Cell;
use std::fs;
use std::panic::{AssertUnwindSafe, catch_unwind};
use std::path::{Path, PathBuf};
use std::time::Duration;

use daimon_traje::busqueda::{FallaCarga, Medidor};
use daimon_traje::orquesta::{
    self, Equipo, MARCA, Opciones, TOPE_CALIBRACION, adoptar, calibrar, estado,
};
use daimon_traje::{Huella, Libre, Medicion, Papel, PapelPerfil, Perfil, Perillas};
use serde_json::{Value, json};

/// Un Medidor que no corre nada: devuelve lo que se le pide y anota qué se midió.
struct Falso {
    falla_en: Option<Papel>,
    vram_mb: u64,
    escribe_tps: f64,
    /// (papel, rank, ctx) de cada medición.
    llamadas: Vec<(Papel, u32, u32)>,
}

impl Falso {
    fn bueno() -> Falso {
        Falso {
            falla_en: None,
            vram_mb: 2000,
            escribe_tps: 30.0,
            llamadas: Vec::new(),
        }
    }
}

impl Medidor for Falso {
    fn medir(
        &mut self,
        papel: Papel,
        escalon: &daimon_traje::busqueda::Escalon,
        perillas: &Perillas,
    ) -> Result<Medicion, FallaCarga> {
        if self.falla_en == Some(papel) {
            panic!("pánico simulado en {papel:?}");
        }
        self.llamadas.push((papel, escalon.rank, perillas.ctx));
        Ok(Medicion {
            escribe_tps: self.escribe_tps,
            lee_tps: 100.0,
            vram_mb: self.vram_mb,
            ram_mb: 1000,
            segundos_imagen: Some(3.0),
        })
    }
}

fn huella() -> Huella {
    Huella {
        placa: Some("NVIDIA GeForce GTX 1650".into()),
        vram_mb: 4096,
        ram_mb: 31445,
        nucleos: 6,
        motor: "llama.cpp b12847".into(),
    }
}

/// Lo que imprime `daimon_o escalera`: charla con dos puestos, y los demás con uno.
fn escalera(bajable_charla_1: bool) -> Value {
    let puesto = |papel: &str, rank: u64, modelo: &str, archivo: &str, instalado: bool| {
        json!({
            "role": papel, "rank": rank, "model_id": modelo,
            "files": { "X": archivo }, "vram_gb": 1.6, "ram_gb": 2.0,
            "basis": "medido", "moe": papel == "codigo",
            "installed": instalado, "downloadable": true,
        })
    };
    json!({
        "charla": [
            puesto("charla", 1, "gemma-4-e4b", "gemma-4-E4B-it-Q4_0.gguf", !bajable_charla_1),
            puesto("charla", 2, "daimon-o", "gemma-4-E2B_q4_0-it.gguf", true),
        ],
        "codigo": [puesto("codigo", 1, "daimon-o", "Mellum2.1-12B-A2.5B-Thinking-MTP-Q4_K_M.gguf", true)],
        "capturas": [puesto("capturas", 1, "daimon-o", "GLM-OCR-Q8_0.gguf", true)],
        "imagenes": [puesto("imagenes", 1, "daimon-o", "Qwen3VL-2B-Instruct-Q4_K_M.gguf", true)],
    })
}

/// Un python falso para todos los tests. Se escribe una sola vez por proceso: si cada test escribe su
/// propio script, otro hilo puede hacer fork con el archivo abierto y la ejecución da «Text file busy».
/// Lee lo que necesita del directorio actual (que es único por test): `escalera.json`, `bajar.codigo`,
/// y anota cada llamada en `llamadas.log`.
fn script_falso() -> &'static Path {
    static SCRIPT: std::sync::OnceLock<PathBuf> = std::sync::OnceLock::new();
    SCRIPT.get_or_init(|| {
        use std::os::unix::fs::PermissionsExt;
        let ruta = Path::new(env!("CARGO_TARGET_TMPDIR")).join("python-falso.sh");
        let cuerpo = "#!/bin/sh\necho \"$@\" >> llamadas.log\ncase \"$3\" in\n  escalera) cat escalera.json ;;\n  bajar) exit \"$(cat bajar.codigo)\" ;;\n  escribir-perfil) case \"$*\" in *--simular*) echo 'ERROR: Faltan archivos de charla: gemma-4-E2B_q4_0-it.gguf'; exit 1 ;; esac ;;\n  *) echo '{}' ;;\nesac\n";
        fs::write(&ruta, cuerpo).unwrap();
        fs::set_permissions(&ruta, fs::Permissions::from_mode(0o755)).unwrap();
        ruta
    })
}

/// Las opciones con todo bajo `dir`: config, repo (con `services/host`, donde corre el python falso,
/// que lee la escalera y el código de bajar de ahí) y modelos y motor falsos.
fn opciones(dir: &Path, escalera_json: &Value, codigo_bajar: i32) -> Opciones {
    let repo = dir.join("repo");
    let host = repo.join("services/host");
    fs::create_dir_all(&host).unwrap();
    fs::write(host.join("escalera.json"), escalera_json.to_string()).unwrap();
    fs::write(host.join("bajar.codigo"), codigo_bajar.to_string()).unwrap();
    Opciones {
        config: dir.join("config"),
        repo,
        python: script_falso().display().to_string(),
        motor: dir.join("llama-server"),
        carpeta_modelos: dir.join("modelos"),
        papeles: Vec::new(),
        puede_bajar: false,
        tope: TOPE_CALIBRACION,
    }
}

fn llamadas(dir: &Path) -> String {
    fs::read_to_string(dir.join("repo/services/host/llamadas.log")).unwrap_or_default()
}

fn equipo() -> Equipo {
    Equipo {
        huella: huella(),
        libre: Libre {
            vram_mb: 3800,
            ram_mb: 20000,
        },
    }
}

fn sin_reloj() -> impl Fn() -> Duration {
    || Duration::ZERO
}

/// Una descarga que no pasa nada (los tests que no bajan).
fn no_baja(_modelo: &str) -> bool {
    false
}

fn papel(modelo: &str, rank: u32, ctx: u32, fijo: bool) -> PapelPerfil {
    PapelPerfil {
        model_id: modelo.into(),
        rank,
        perillas: Perillas {
            capas_placa: 0,
            n_cpu_moe: None,
            ctx,
            ubatch: 512,
            hilos: 4,
        },
        medicion: None,
        lento: false,
        apagado: false,
        fijo,
        fecha: "2026-12-14".into(),
    }
}

#[test]
fn calibrar_guarda_tras_cada_papel() {
    let dir = tempfile::tempdir().unwrap();
    let opts = opciones(dir.path(), &escalera(false), 0);
    let ruta = opts.config.join("perfil-maquina.json");
    let mut falso = Falso {
        falla_en: Some(Papel::Capturas),
        ..Falso::bueno()
    };
    let equipo = equipo();
    let reloj = sin_reloj();

    // El tercer papel (capturas) revienta: lo que ya se midió tiene que quedar guardado.
    let resultado = catch_unwind(AssertUnwindSafe(|| {
        calibrar(&opts, &equipo, &mut falso, &reloj, &no_baja)
    }));

    assert!(
        resultado.is_err(),
        "el pánico simulado tiene que propagarse"
    );
    let guardado = Perfil::cargar(&ruta)
        .unwrap()
        .expect("el perfil quedó guardado");
    assert!(guardado.papeles.contains_key(&Papel::Charla));
    assert!(guardado.papeles.contains_key(&Papel::Codigo));
    assert!(!guardado.papeles.contains_key(&Papel::Capturas));
}

#[test]
fn tope_de_tiempo_deja_prudente() {
    let dir = tempfile::tempdir().unwrap();
    let opts = opciones(dir.path(), &escalera(false), 0);
    let mut falso = Falso::bueno();
    let equipo = equipo();
    // El reloj: al principio no pasó nada; después, el tope entero.
    let llamadas = Cell::new(0);
    let reloj = || {
        let n = llamadas.get();
        llamadas.set(n + 1);
        if n == 0 {
            Duration::ZERO
        } else {
            TOPE_CALIBRACION
        }
    };

    let perfil = calibrar(&opts, &equipo, &mut falso, &reloj, &no_baja).unwrap();

    assert!(
        perfil.papeles[&Papel::Charla].medicion.is_some(),
        "la charla se midió antes del tope"
    );
    let codigo = &perfil.papeles[&Papel::Codigo];
    assert!(codigo.medicion.is_none(), "después del tope no se mide");
    assert_eq!(codigo.perillas.capas_placa, 0);
    assert_eq!(codigo.perillas.ctx, 16384);
    assert!(falso.llamadas.iter().all(|(p, _, _)| *p == Papel::Charla));
}

#[test]
fn fijo_no_se_mueve() {
    let dir = tempfile::tempdir().unwrap();
    let opts = opciones(dir.path(), &escalera(false), 0);
    // Un perfil anterior con la charla elegida a mano (`usar-modelo`): fijo, en el rank 2.
    let mut anterior = Perfil::nuevo(huella());
    anterior
        .papeles
        .insert(Papel::Charla, papel("daimon-o", 2, 4096, true));
    anterior
        .guardar(&opts.config.join("perfil-maquina.json"))
        .unwrap();
    let mut falso = Falso::bueno();

    let perfil = calibrar(&opts, &equipo(), &mut falso, &sin_reloj(), &no_baja).unwrap();

    assert_eq!(
        perfil.papeles[&Papel::Charla],
        papel("daimon-o", 2, 4096, true)
    );
    assert!(
        falso.llamadas.iter().all(|(p, _, _)| *p != Papel::Charla),
        "la charla fijo no se mide"
    );
}

#[test]
fn presupuesto_se_reparte_en_orden() {
    let dir = tempfile::tempdir().unwrap();
    let opts = opciones(dir.path(), &escalera(false), 0);
    // Cada medición ocupa 2000 MB de VRAM. Lo libre es 3800 menos 600 de margen = 3200: la charla
    // (primera en PRIORIDAD) deja 1200, y el código ya no entra en lo que queda.
    let mut falso = Falso::bueno();

    let perfil = calibrar(&opts, &equipo(), &mut falso, &sin_reloj(), &no_baja).unwrap();

    assert!(perfil.papeles[&Papel::Charla].medicion.is_some());
    assert!(
        perfil.papeles[&Papel::Codigo].apagado,
        "con el presupuesto gastado, el código no entra"
    );
}

#[test]
fn sin_bajar_el_escalon_que_falta_no_se_mide() {
    let dir = tempfile::tempdir().unwrap();
    // El puesto 1 de la charla no está en disco y `bajar` falla (sale 5): se salta y se mide el 2.
    let opts = Opciones {
        puede_bajar: true,
        papeles: vec![Papel::Charla],
        ..opciones(dir.path(), &escalera(true), 5)
    };
    let mut falso = Falso::bueno();
    let bajar = |modelo: &str| orquesta::bajar_modelo(&opts, modelo);

    let perfil = calibrar(&opts, &equipo(), &mut falso, &sin_reloj(), &bajar).unwrap();

    assert!(falso.llamadas.iter().all(|(_, rank, _)| *rank == 2));
    assert_eq!(perfil.papeles[&Papel::Charla].rank, 2);
    let log = llamadas(dir.path());
    assert!(
        log.contains("bajar gemma-4-e4b"),
        "intentó bajar el puesto que falta: {log}"
    );
}

#[test]
fn estado_dice_que_falta_y_que_puede_subir() {
    let dir = tempfile::tempdir().unwrap();
    let opts = opciones(dir.path(), &escalera(false), 0);
    // Código en el puesto 2 cuando el 1 está instalado: puede subir. Charla en el mejor instalado.
    let mut anterior = Perfil::nuevo(huella());
    anterior
        .papeles
        .insert(Papel::Charla, papel("gemma-4-e4b", 1, 8192, false));
    anterior
        .papeles
        .insert(Papel::Codigo, papel("daimon-o", 2, 32768, false));
    anterior
        .guardar(&opts.config.join("perfil-maquina.json"))
        .unwrap();
    // Nucleo.env con la marca del traje; el del código sin marca (lo afinó alguien).
    fs::create_dir_all(&opts.config).unwrap();
    fs::write(opts.config.join("nucleo.env"), format!("{MARCA}\nX=1\n")).unwrap();
    fs::write(opts.config.join("local-model.codigo.env"), "X=2\n").unwrap();

    let e = estado(&opts, &huella()).unwrap();

    assert!(e.calibrado);
    assert!(!e.huella_cambio);
    assert_eq!(e.puede_subir, vec![Papel::Codigo]);
    assert_eq!(e.sin_marca, vec!["local-model.codigo.env".to_string()]);
}

#[test]
fn estado_sin_perfil_no_esta_calibrado() {
    let dir = tempfile::tempdir().unwrap();
    let opts = opciones(dir.path(), &escalera(false), 0);

    let e = estado(&opts, &huella()).unwrap();

    assert!(!e.calibrado);
    assert!(e.perfil.is_none());
    assert!(e.puede_subir.is_empty());
}

#[test]
fn adoptar_llama_a_python_con_la_config() {
    let dir = tempfile::tempdir().unwrap();
    let opts = opciones(dir.path(), &escalera(false), 0);

    adoptar(&opts).unwrap();

    let log = llamadas(dir.path());
    assert!(log.contains("adoptar --config"), "{log}");
}

#[test]
fn descargar_no_gasta_el_tope() {
    // Lo que tarda `bajar` no cuenta para los 15 min: el tiempo de la descarga se descuenta.
    let dir = tempfile::tempdir().unwrap();
    let opts = Opciones {
        puede_bajar: true,
        ..opciones(dir.path(), &escalera(true), 0)
    };
    let reloj_virtual = Cell::new(Duration::ZERO);
    let bajar = |_modelo: &str| {
        reloj_virtual.set(reloj_virtual.get() + Duration::from_secs(20 * 60));
        true
    };
    let reloj = || reloj_virtual.get();
    // Mediciones chicas: que el presupuesto no sea lo que decide, sólo el tope.
    let mut falso = Falso {
        vram_mb: 500,
        ..Falso::bueno()
    };

    let perfil = calibrar(&opts, &equipo(), &mut falso, &reloj, &bajar).unwrap();

    assert_eq!(
        perfil.papeles[&Papel::Charla].rank,
        1,
        "bajó el puesto que faltaba y lo midió"
    );
    assert!(
        perfil.papeles[&Papel::Codigo].medicion.is_some(),
        "tras la descarga sigue midiendo"
    );
    assert!(perfil.papeles[&Papel::Capturas].medicion.is_some());
    assert!(perfil.papeles[&Papel::Imagenes].medicion.is_some());
}

#[test]
fn estado_no_sube_lo_fijo_a_mano() {
    let dir = tempfile::tempdir().unwrap();
    let opts = opciones(dir.path(), &escalera(false), 0);
    // Código fijo a mano en el rank 2, con el 1 instalado: no se le sugiere subir.
    let mut anterior = Perfil::nuevo(huella());
    anterior
        .papeles
        .insert(Papel::Codigo, papel("daimon-o", 2, 32768, true));
    anterior
        .guardar(&opts.config.join("perfil-maquina.json"))
        .unwrap();

    let e = estado(&opts, &huella()).unwrap();

    assert!(
        e.puede_subir.is_empty(),
        "lo fijo no sube: {:?}",
        e.puede_subir
    );
}

#[test]
fn estado_avisa_si_falta_un_archivo_y_sigue() {
    let dir = tempfile::tempdir().unwrap();
    let opts = opciones(dir.path(), &escalera(false), 0);
    Perfil::nuevo(huella())
        .guardar(&opts.config.join("perfil-maquina.json"))
        .unwrap();
    fs::write(opts.config.join("nucleo.env"), "X=1\n").unwrap();

    // El simulado falla porque falta un archivo del puesto: `estado` no cae, dice por qué.
    let e = estado(&opts, &huella()).expect("estado no tiene que fallar por un archivo que falta");

    assert!(e.calibrado);
    assert!(e.cambiaria.is_none());
    let aviso = e.aviso.expect("tiene que decir qué falta");
    assert!(aviso.contains("Faltan archivos"), "{aviso}");
}

/// Soltado, se puede tomar de nuevo. No al instante: las otras pruebas lanzan programas desde este proceso y,
/// entre el fork y el exec, el hijo tiene una copia del candado.
fn al_soltarse<T, E: std::fmt::Display>(tomar: impl Fn() -> Result<T, E>) {
    let limite = std::time::Instant::now() + std::time::Duration::from_secs(2);
    while let Err(error) = tomar() {
        assert!(std::time::Instant::now() < limite, "sigue tomado: {error}");
        std::thread::sleep(std::time::Duration::from_millis(5));
    }
}

#[test]
fn dos_calibraciones_no_corren_a_la_vez() {
    // El vigía y `daimon-traje calibrar` pueden pedir la calibración a la vez: el segundo tiene que
    // quedar afuera con un error legible, no esperar ni pisar el perfil.
    let dir = tempfile::tempdir().unwrap();
    let primero =
        daimon_traje::orquesta::tomar_candado(dir.path()).expect("el primero toma el candado");
    let error = daimon_traje::orquesta::tomar_candado(dir.path())
        .expect_err("con el candado tomado, el segundo no entra");
    assert!(
        error.to_string().contains("otra calibración en curso"),
        "{error}"
    );
    drop(primero);
    al_soltarse(|| daimon_traje::orquesta::tomar_candado(dir.path()));
}

#[test]
fn un_solo_vigia_por_carpeta() {
    // La app de escritorio corre su `daimon up` al abrirse: con otro `up` en curso quedaban dos
    // vigías reiniciando los mismos motores (15/12). El segundo tiene que irse.
    let dir = tempfile::tempdir().unwrap();
    let primero =
        daimon_traje::orquesta::tomar_candado_vigia(dir.path()).expect("el primero vigila");
    let segundo = daimon_traje::orquesta::tomar_candado_vigia(dir.path());
    assert!(
        segundo
            .as_ref()
            .is_err_and(|e| e.to_string().contains("ya hay un vigía")),
        "{segundo:?}"
    );
    // El vigía no bloquea una calibración: son candados distintos.
    assert!(daimon_traje::orquesta::tomar_candado(dir.path()).is_ok());
    drop(primero);
    al_soltarse(|| daimon_traje::orquesta::tomar_candado_vigia(dir.path()));
}

#[test]
fn solo_nube_no_sugiere_subir_y_lo_dice() {
    // Quien usa sólo la nube (marca en la carpeta del traje) no recalibra al arrancar (15/12).
    let dir = tempfile::tempdir().unwrap();
    let opts = opciones(dir.path(), &escalera(false), 0);
    let mut anterior = Perfil::nuevo(huella());
    anterior
        .papeles
        .insert(Papel::Codigo, papel("daimon-o", 2, 32768, false));
    anterior
        .guardar(&opts.config.join("perfil-maquina.json"))
        .unwrap();
    assert!(!estado(&opts, &huella()).unwrap().solo_nube);

    fs::write(
        opts.config.join(daimon_traje::orquesta::MARCA_SOLO_NUBE),
        "",
    )
    .unwrap();
    let e = estado(&opts, &huella()).unwrap();
    assert!(e.solo_nube);
    assert!(e.puede_subir.is_empty());
}

#[test]
fn mecanico_nadie_apaga_las_reparaciones_y_sin_eleccion_quedan_prendidas() {
    // 16/12: «Mecánico: nube, local o nadie». Nadie = el vigía no repara nada solo.
    let dir = tempfile::tempdir().unwrap();
    assert!(!orquesta::mecanico_apagado(dir.path()));
    fs::write(dir.path().join("cuidador.json"), r#"{"modelo": "local"}"#).unwrap();
    assert!(!orquesta::mecanico_apagado(dir.path()));
    fs::write(dir.path().join("cuidador.json"), r#"{"modelo": "ninguno"}"#).unwrap();
    assert!(orquesta::mecanico_apagado(dir.path()));
    fs::write(dir.path().join("cuidador.json"), "roto").unwrap();
    assert!(!orquesta::mecanico_apagado(dir.path()));
}
