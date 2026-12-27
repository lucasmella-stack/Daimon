use std::collections::BTreeMap;
use std::fs;
use std::net::TcpListener;
use std::path::{Path, PathBuf};

use daimon_traje::busqueda::{Escalon, FallaCarga, Medidor};
use daimon_traje::medidor::{
    MedidorReal, PLAZO_CARGA, argumentos, medicion_de, plazo_de, vmhwm_mb, vram_del_pid,
};
use daimon_traje::{Papel, Perillas};
use serde_json::{Value, json};

fn fixture(nombre: &str) -> PathBuf {
    Path::new(env!("CARGO_MANIFEST_DIR"))
        .join("tests/fixtures")
        .join(nombre)
}

fn escalon(valor: Value) -> Escalon {
    Escalon::desde_json(&valor).expect("el fixture tiene que leerse")
}

fn escalon_mellum() -> Escalon {
    escalon(json!({
        "role": "codigo", "rank": 1, "model_id": "daimon-o",
        "files": {"DAIMON_LLM_GGUF": "Mellum2.1-12B-A2.5B-Thinking-MTP-Q4_K_M.gguf"},
        "vram_gb": 3.4, "ram_gb": 8.3, "basis": "estimado",
        "moe": true, "installed": true, "downloadable": true
    }))
}

fn escalon_charla() -> Escalon {
    escalon(json!({
        "role": "charla", "rank": 2, "model_id": "daimon-o",
        "files": {"DAIMON_CHARLA_GGUF": "gemma-4-E2B_q4_0-it.gguf"},
        "vram_gb": 1.6, "ram_gb": 4.4, "basis": "medido",
        "moe": false, "installed": true, "downloadable": true
    }))
}

fn escalon_vista() -> Escalon {
    escalon(json!({
        "role": "imagenes", "rank": 1, "model_id": "daimon-o",
        "files": {
            "DAIMON_VISTA_GGUF": "Qwen3VL-2B-Instruct-Q4_K_M.gguf",
            "DAIMON_VISTA_MMPROJ": "mmproj-Qwen3VL-2B-Instruct-Q8_0.gguf"
        },
        "vram_gb": 1.6, "ram_gb": 1.6, "basis": "estimado",
        "moe": false, "installed": true, "downloadable": true
    }))
}

fn perillas(n_cpu_moe: Option<u32>) -> Perillas {
    Perillas {
        capas_placa: 99,
        n_cpu_moe,
        ctx: 32768,
        ubatch: 512,
        hilos: 6,
    }
}

fn rutas(pares: &[(&str, &str)]) -> BTreeMap<String, PathBuf> {
    pares
        .iter()
        .map(|(k, v)| (k.to_string(), PathBuf::from(v)))
        .collect()
}

fn en_par(args: &[String], clave: &str, valor: &str) -> bool {
    args.windows(2)
        .any(|w| w[0].as_str() == clave && w[1].as_str() == valor)
}

/// Carpeta de modelos con los archivos metidos en una subcarpeta (la búsqueda es recursiva).
fn modelos_con(nombres: &[&str]) -> tempfile::TempDir {
    let dir = tempfile::tempdir().unwrap();
    let sub = dir.path().join("candidatos").join("mellum2.1");
    fs::create_dir_all(&sub).unwrap();
    for nombre in nombres {
        fs::write(sub.join(nombre), b"gguf de prueba").unwrap();
    }
    dir
}

fn puerto_libre(puerto: u16) -> bool {
    TcpListener::bind(("127.0.0.1", puerto)).is_ok()
}

#[test]
fn argumentos_mellum_con_moe() {
    let r = rutas(&[(
        "DAIMON_LLM_GGUF",
        "/modelos/Mellum2.1-12B-A2.5B-Thinking-MTP-Q4_K_M.gguf",
    )]);
    let a = argumentos(
        Papel::Codigo,
        &escalon_mellum(),
        &perillas(Some(28)),
        8090,
        &r,
    );
    assert!(en_par(
        &a,
        "--model",
        "/modelos/Mellum2.1-12B-A2.5B-Thinking-MTP-Q4_K_M.gguf"
    ));
    assert!(en_par(&a, "-ngl", "99"));
    assert!(en_par(&a, "--n-cpu-moe", "28"));
    assert!(en_par(&a, "-c", "32768"));
    assert!(en_par(&a, "-ub", "512"));
    assert!(en_par(&a, "-t", "6"));
    assert!(en_par(&a, "--port", "8090"));
    assert!(en_par(&a, "--spec-type", "draft-mtp,ngram-mod"));
    assert!(en_par(&a, "--spec-draft-n-max", "1"));
    assert!(en_par(&a, "--reasoning-budget", "0"));
    assert!(!a.iter().any(|x| x.as_str() == "--mmproj"));
}

#[test]
fn argumentos_vista_lleva_mmproj() {
    let r = rutas(&[
        ("DAIMON_VISTA_GGUF", "/modelos/Qwen3VL.gguf"),
        ("DAIMON_VISTA_MMPROJ", "/modelos/mmproj-Qwen3VL.gguf"),
    ]);
    let a = argumentos(Papel::Imagenes, &escalon_vista(), &perillas(None), 8091, &r);
    assert!(en_par(&a, "--mmproj", "/modelos/mmproj-Qwen3VL.gguf"));
    assert!(en_par(&a, "--model", "/modelos/Qwen3VL.gguf"));
    assert!(!a.iter().any(|x| x.as_str() == "--spec-type"));
    assert!(!a.iter().any(|x| x.as_str() == "--n-cpu-moe"));
}

#[test]
fn argumentos_charla_sin_moe_ni_draft() {
    let r = rutas(&[("DAIMON_CHARLA_GGUF", "/modelos/gemma.gguf")]);
    let a = argumentos(Papel::Charla, &escalon_charla(), &perillas(None), 8090, &r);
    assert!(!a.iter().any(|x| x.as_str() == "--n-cpu-moe"));
    assert!(!a.iter().any(|x| x.as_str() == "--spec-type"));
    assert!(!a.iter().any(|x| x.as_str() == "--mmproj"));
}

#[test]
fn oom_en_salida_es_sin_memoria() {
    let dir = modelos_con(&["Mellum2.1-12B-A2.5B-Thinking-MTP-Q4_K_M.gguf"]);
    let mut m = MedidorReal {
        motor: fixture("motor-oom.sh"),
        carpeta_modelos: dir.path().to_path_buf(),
        puerto: 8090,
    };
    let r = m.medir(Papel::Codigo, &escalon_mellum(), &perillas(Some(28)));
    assert_eq!(r, Err(FallaCarga::SinMemoria));
}

#[test]
fn motor_inexistente_es_no_arranca() {
    let dir = modelos_con(&["Mellum2.1-12B-A2.5B-Thinking-MTP-Q4_K_M.gguf"]);
    let mut m = MedidorReal {
        motor: PathBuf::from("/nonexistent/llama-server"),
        carpeta_modelos: dir.path().to_path_buf(),
        puerto: 8092,
    };
    let r = m.medir(Papel::Codigo, &escalon_mellum(), &perillas(Some(28)));
    assert!(matches!(r, Err(FallaCarga::NoArranca(_))), "{r:?}");
}

#[test]
fn falta_archivo_es_no_arranca_con_el_nombre() {
    let dir = modelos_con(&[]);
    let mut m = MedidorReal {
        motor: fixture("motor-falso.py"),
        carpeta_modelos: dir.path().to_path_buf(),
        puerto: 8093,
    };
    match m.medir(Papel::Codigo, &escalon_mellum(), &perillas(Some(28))) {
        Err(FallaCarga::NoArranca(msg)) => assert!(msg.contains("falta Mellum2.1"), "{msg}"),
        otro => panic!("{otro:?}"),
    }
}

#[test]
fn medicion_con_motor_falso_mide_y_mata() {
    let dir = modelos_con(&["gemma-4-E2B_q4_0-it.gguf"]);
    let mut m = MedidorReal {
        motor: fixture("motor-falso.py"),
        carpeta_modelos: dir.path().to_path_buf(),
        puerto: 8094,
    };
    let med = m
        .medir(Papel::Charla, &escalon_charla(), &perillas(None))
        .expect("el motor falso tiene que medir");
    assert_eq!(med.escribe_tps, 24.0);
    assert_eq!(med.lee_tps, 310.5);
    assert!(med.segundos_imagen.is_none());
    assert!(
        puerto_libre(8094),
        "el proceso tiene que morir y soltar el puerto"
    );
}

#[test]
fn medicion_de_imagen_da_segundos() {
    let dir = modelos_con(&[
        "Qwen3VL-2B-Instruct-Q4_K_M.gguf",
        "mmproj-Qwen3VL-2B-Instruct-Q8_0.gguf",
    ]);
    let mut m = MedidorReal {
        motor: fixture("motor-falso.py"),
        carpeta_modelos: dir.path().to_path_buf(),
        puerto: 8095,
    };
    let med = m
        .medir(Papel::Imagenes, &escalon_vista(), &perillas(None))
        .expect("el motor falso tiene que medir la imagen");
    assert!(med.segundos_imagen.is_some_and(|s| s > 0.0));
    assert!(puerto_libre(8095));
}

#[test]
fn medicion_de_lee_los_timings() {
    let respuesta = json!({"timings": {"prompt_per_second": 300.0, "predicted_per_second": 21.5}});
    let m = medicion_de(&respuesta, 1000, 2000, None).expect("hay timings");
    assert_eq!(m.escribe_tps, 21.5);
    assert_eq!(m.lee_tps, 300.0);
    assert_eq!(m.vram_mb, 1000);
    assert_eq!(m.ram_mb, 2000);
}

#[test]
fn medicion_de_sin_timings_es_no_arranca() {
    let r = medicion_de(&json!({"choices": []}), 0, 0, None);
    assert!(matches!(r, Err(FallaCarga::NoArranca(_))), "{r:?}");
}

#[test]
fn vram_del_pid_filtra_por_pid() {
    let salida = "1234, 2048\n999, 4000\n";
    assert_eq!(vram_del_pid(salida, 1234), 2048);
    assert_eq!(vram_del_pid(salida, 5), 0);
}

#[test]
fn vmhwm_se_pasa_a_mb() {
    let estado = "Name:\tllama-server\nVmHWM:\t 2048000 kB\nVmRSS:\t 1000 kB\n";
    assert_eq!(vmhwm_mb(estado), 2000);
}

#[test]
#[ignore = "necesita placa y modelos reales: sólo en la Tarea 10"]
fn medicion_real() {
    let motor = std::env::var("DAIMON_TRAJE_MOTOR").expect("DAIMON_TRAJE_MOTOR");
    let modelos = std::env::var("DAIMON_TRAJE_MODELOS").expect("DAIMON_TRAJE_MODELOS");
    let mut m = MedidorReal {
        motor: PathBuf::from(motor),
        carpeta_modelos: PathBuf::from(modelos),
        puerto: 8090,
    };
    let med = m.medir(Papel::Codigo, &escalon_mellum(), &perillas(Some(28)));
    println!("{med:?}");
}

fn fixture_dormido() -> PathBuf {
    fixture("motor-oom-dormido.sh")
}

#[test]
fn argumentos_mellum_flags_de_produccion() {
    let r = rutas(&[("DAIMON_LLM_GGUF", "/m/mellum.gguf")]);
    let a = argumentos(
        Papel::Codigo,
        &escalon_mellum(),
        &perillas(Some(28)),
        8090,
        &r,
    );
    assert!(en_par(&a, "-ctk", "q8_0"));
    assert!(en_par(&a, "-ctv", "q8_0"));
    assert!(en_par(&a, "--parallel", "2"));
    assert!(a.iter().any(|x| x.as_str() == "--kv-unified"));
}

#[test]
fn argumentos_charla_techo_8192() {
    let r = rutas(&[("DAIMON_CHARLA_GGUF", "/m/gemma.gguf")]);
    let a = argumentos(Papel::Charla, &escalon_charla(), &perillas(None), 8090, &r);
    assert!(en_par(&a, "-c", "8192"), "{a:?}");
    assert!(en_par(&a, "--parallel", "1"));
    assert!(en_par(&a, "--poll", "0"));
    assert!(a.iter().any(|x| x.as_str() == "--jinja"));
}

#[test]
fn argumentos_vista_techo_4096_y_flags_nucleo() {
    let r = rutas(&[
        ("DAIMON_VISTA_GGUF", "/m/q.gguf"),
        ("DAIMON_VISTA_MMPROJ", "/m/mm.gguf"),
    ]);
    let a = argumentos(Papel::Imagenes, &escalon_vista(), &perillas(None), 8090, &r);
    assert!(en_par(&a, "-c", "4096"), "{a:?}");
    assert!(en_par(&a, "--parallel", "1"));
    assert!(en_par(&a, "--poll", "0"));
    assert!(a.iter().any(|x| x.as_str() == "--jinja"));
}

#[test]
fn elegir_puerto_salta_ocupados() {
    use daimon_traje::medidor::elegir_puerto;
    assert_eq!(elegir_puerto(8090, |p| p != 8090 && p != 8091), Some(8092));
    assert_eq!(elegir_puerto(8090, |_| false), None);
    // Desde un preferido del medio, da la vuelta dentro del rango.
    assert_eq!(elegir_puerto(8097, |p| p == 8090), Some(8090));
}

#[test]
fn puerto_ocupado_mide_en_otro() {
    let _ocupado = TcpListener::bind(("127.0.0.1", 8090)).expect("el test ocupa 8090");
    let dir = modelos_con(&["gemma-4-E2B_q4_0-it.gguf"]);
    let mut m = MedidorReal {
        motor: fixture("motor-falso.py"),
        carpeta_modelos: dir.path().to_path_buf(),
        puerto: 8090,
    };
    let med = m
        .medir(Papel::Charla, &escalon_charla(), &perillas(None))
        .expect("tiene que medir en otro puerto del rango");
    assert_eq!(med.escribe_tps, 24.0);
}

#[test]
fn oom_con_proceso_vivo_es_sin_memoria_rapido() {
    let dir = modelos_con(&["Mellum2.1-12B-A2.5B-Thinking-MTP-Q4_K_M.gguf"]);
    let mut m = MedidorReal {
        motor: fixture_dormido(),
        carpeta_modelos: dir.path().to_path_buf(),
        puerto: 8090,
    };
    let inicio = std::time::Instant::now();
    let r = m.medir(Papel::Codigo, &escalon_mellum(), &perillas(Some(28)));
    assert_eq!(r, Err(FallaCarga::SinMemoria));
    assert!(
        inicio.elapsed().as_secs() < 30,
        "tardó {:?}",
        inicio.elapsed()
    );
}

#[test]
fn sin_capas_en_placa_mide_con_dev_none() {
    // Producción corre en el procesador con `device = none` (`start-nucleo.sh`): así no abre
    // contexto de CUDA. Medir sólo con `-ngl 0` contaba 112–162 MB de placa que en producción no
    // se gastan, y la visión quedaba apagada en la 1650 (Tarea 10, 15/12).
    let r = rutas(&[
        ("DAIMON_VISTA_GGUF", "/m/q.gguf"),
        ("DAIMON_VISTA_MMPROJ", "/m/mm.gguf"),
    ]);
    let al_procesador = Perillas {
        capas_placa: 0,
        ..perillas(None)
    };
    let a = argumentos(Papel::Imagenes, &escalon_vista(), &al_procesador, 8090, &r);
    assert!(en_par(&a, "-dev", "none"), "{a:?}");

    let en_placa = argumentos(Papel::Imagenes, &escalon_vista(), &perillas(None), 8090, &r);
    assert!(
        !en_placa.iter().any(|x| x.as_str() == "-dev"),
        "{en_placa:?}"
    );
}

#[test]
fn todo_en_el_procesador_tiene_plazo_largo() {
    // Mellum entero en el procesador lee la prueba en 86 s y escribe a 11 tok/s (arriba del piso):
    // con 90 s se pasaba del plazo y el código quedaba apagado sin placa (15/12).
    let en_placa = perillas(Some(28));
    let al_procesador = Perillas {
        capas_placa: 0,
        ..perillas(Some(48))
    };
    assert_eq!(plazo_de(&en_placa), PLAZO_CARGA);
    assert!(plazo_de(&al_procesador) >= std::time::Duration::from_secs(240));
}
