use std::path::Path;

use daimon_traje::equipo;
use daimon_traje::{Huella, Medicion, Papel, PapelPerfil, Perfil, Perillas};

fn huella_de_prueba() -> Huella {
    Huella {
        placa: Some("NVIDIA GeForce GTX 1650".into()),
        vram_mb: 4096,
        ram_mb: 16000,
        nucleos: 6,
        motor: "llama.cpp b12847".into(),
    }
}

fn perfil_de_prueba() -> Perfil {
    let mut perfil = Perfil::nuevo(huella_de_prueba());
    perfil.papeles.insert(
        Papel::Charla,
        PapelPerfil {
            model_id: "daimon-o".into(),
            rank: 1,
            perillas: Perillas {
                capas_placa: 99,
                n_cpu_moe: Some(28),
                ctx: 32768,
                ubatch: 512,
                hilos: 6,
            },
            medicion: Some(Medicion {
                escribe_tps: 24.5,
                lee_tps: 180.0,
                vram_mb: 3000,
                ram_mb: 4000,
                segundos_imagen: None,
            }),
            lento: false,
            apagado: false,
            fijo: false,
            fecha: "2026-12-14".into(),
        },
    );
    perfil
}

#[test]
fn perfil_ida_y_vuelta() {
    let dir = tempfile::tempdir().unwrap();
    let ruta = dir.path().join("perfil-maquina.json");
    let perfil = perfil_de_prueba();

    perfil.guardar(&ruta).unwrap();
    let cargado = Perfil::cargar(&ruta).unwrap();

    assert_eq!(cargado, Some(perfil));
}

#[test]
fn perfil_inexistente_da_none() {
    let dir = tempfile::tempdir().unwrap();
    let ruta = dir.path().join("perfil-maquina.json");

    assert_eq!(Perfil::cargar(&ruta).unwrap(), None);
}

#[test]
fn perfil_roto_se_aparta() {
    let dir = tempfile::tempdir().unwrap();
    let ruta = dir.path().join("perfil-maquina.json");
    std::fs::write(&ruta, "{ esto no es json").unwrap();

    let cargado = Perfil::cargar(&ruta).unwrap();

    assert_eq!(cargado, None);
    assert!(!ruta.exists(), "el perfil roto debía salir de su lugar");
    assert!(dir.path().join("perfil-maquina.json.roto").exists());
}

#[test]
fn version_vieja_se_aparta() {
    let dir = tempfile::tempdir().unwrap();
    let ruta = dir.path().join("perfil-maquina.json");
    let mut valor = serde_json::to_value(perfil_de_prueba()).unwrap();
    valor["version"] = serde_json::json!(0);
    std::fs::write(&ruta, valor.to_string()).unwrap();

    let cargado = Perfil::cargar(&ruta).unwrap();

    assert_eq!(cargado, None);
    assert!(!ruta.exists(), "la versión vieja debía apartarse");
    assert!(dir.path().join("perfil-maquina.json.roto").exists());
}

#[test]
fn con_anterior_guarda_un_solo_nivel() {
    let previo = perfil_de_prueba();
    let actual = previo
        .clone()
        .con_anterior(Perfil::nuevo(huella_de_prueba()));
    assert_eq!(actual.anterior.as_deref(), Some(&previo));

    let tercero = actual
        .clone()
        .con_anterior(Perfil::nuevo(huella_de_prueba()));
    let anterior = tercero.anterior.as_deref().expect("debía haber anterior");
    assert!(
        anterior.anterior.is_none(),
        "el anterior no guarda otro anterior"
    );
}

#[test]
fn huella_sin_placa_cuando_nvidia_smi_falla() {
    let meminfo = "MemTotal:       16384000 kB\nMemAvailable:    8388608 kB\n";
    let cpuinfo = "processor\t: 0\nphysical id\t: 0\ncore id\t\t: 0\n";

    let huella = equipo::huella_con(
        |_: &str, _: &[&str]| -> Option<String> { None },
        Path::new("/usr/bin/llama-server"),
        meminfo,
        cpuinfo,
        None,
    );

    assert_eq!(huella.placa, None);
    assert_eq!(huella.vram_mb, 0);
    assert_eq!(huella.ram_mb, 16000);
    assert_eq!(huella.motor, "");
}

#[test]
fn huella_con_placa_vram_y_motor() {
    let meminfo = "MemTotal:       16384000 kB\n";
    let cpuinfo = "processor\t: 0\nphysical id\t: 0\ncore id\t\t: 0\n";
    let correr = |cmd: &str, _args: &[&str]| -> Option<String> {
        if cmd.ends_with("nvidia-smi") {
            Some("NVIDIA GeForce GTX 1650, 4096\n".into())
        } else {
            Some("version: 4321 (abc123)\nbuilt with gcc\n".into())
        }
    };

    let huella = equipo::huella_con(
        correr,
        Path::new("/opt/llama/llama-server"),
        meminfo,
        cpuinfo,
        None,
    );

    assert_eq!(huella.placa.as_deref(), Some("NVIDIA GeForce GTX 1650"));
    assert_eq!(huella.vram_mb, 4096);
    assert_eq!(huella.motor, "version: 4321 (abc123)");
}

#[test]
fn nucleos_cuenta_fisicos_no_hilos() {
    // Cuatro procesadores: dos núcleos físicos con dos hilos cada uno.
    let cpuinfo = "processor\t: 0\nphysical id\t: 0\ncore id\t\t: 0\n\n\
processor\t: 1\nphysical id\t: 0\ncore id\t\t: 0\n\n\
processor\t: 2\nphysical id\t: 0\ncore id\t\t: 1\n\n\
processor\t: 3\nphysical id\t: 0\ncore id\t\t: 1\n";
    let sin_correr = |_: &str, _: &[&str]| -> Option<String> { None };
    let meminfo = "MemTotal:       16384000 kB\n";
    let motor = Path::new("llama-server");

    let todos = equipo::huella_con(sin_correr, motor, meminfo, cpuinfo, None);
    assert_eq!(todos.nucleos, 2);

    let dos_hilos: std::collections::BTreeSet<usize> = [0usize, 1].into_iter().collect();
    let solo_hilos_de_un_nucleo =
        equipo::huella_con(sin_correr, motor, meminfo, cpuinfo, Some(&dos_hilos));
    assert_eq!(solo_hilos_de_un_nucleo.nucleos, 1);
}

#[test]
fn libre_lee_vram_y_memavailable() {
    let meminfo = "MemTotal:       16384000 kB\nMemAvailable:    8388608 kB\n";
    let correr = |_: &str, _: &[&str]| -> Option<String> { Some("4096, 2048\n".into()) };

    let libre = equipo::libre_con(correr, meminfo);

    assert_eq!(libre.vram_mb, 2048);
    assert_eq!(libre.ram_mb, 8192);
}

#[test]
fn perfil_con_bytes_no_utf8_se_aparta() {
    let dir = tempfile::tempdir().unwrap();
    let ruta = dir.path().join("perfil-maquina.json");
    std::fs::write(&ruta, [0xFFu8, 0xFE, 0x00, 0x7B]).unwrap();

    let cargado = Perfil::cargar(&ruta).unwrap();

    assert_eq!(cargado, None);
    assert!(!ruta.exists(), "los bytes inválidos debían apartarse");
    assert!(dir.path().join("perfil-maquina.json.roto").exists());
}

#[test]
fn comando_colgado_vence_el_plazo() {
    let inicio = std::time::Instant::now();

    let salida = equipo::correr_con_plazo("sleep", &["30"], std::time::Duration::from_millis(300));

    assert_eq!(salida, None);
    assert!(
        inicio.elapsed() < std::time::Duration::from_secs(5),
        "el comando colgado debía cortarse por el plazo, tardó {:?}",
        inicio.elapsed()
    );
}

#[test]
fn comando_que_responde_a_tiempo_da_su_salida() {
    let salida = equipo::correr_con_plazo("echo", &["hola"], std::time::Duration::from_secs(5));

    assert_eq!(salida.as_deref(), Some("hola\n"));
}

#[test]
fn guardar_no_pisa_un_temporal_ajeno_y_no_deja_sobras() {
    // Dos escritores (la calibración y el vigía) no pueden compartir el temporal: el de otro no se
    // toca y el nuestro no queda tirado al terminar.
    let dir = tempfile::tempdir().unwrap();
    let ruta = dir.path().join("perfil-maquina.json");
    let ajeno = dir.path().join("perfil-maquina.json.tmp");
    std::fs::write(&ajeno, "de otro escritor").unwrap();

    perfil_de_prueba().guardar(&ruta).unwrap();

    assert_eq!(std::fs::read_to_string(&ajeno).unwrap(), "de otro escritor");
    let sobras: Vec<_> = std::fs::read_dir(dir.path())
        .unwrap()
        .map(|e| e.unwrap().file_name().to_string_lossy().into_owned())
        .filter(|n| {
            n.contains("perfil-maquina.json")
                && n != "perfil-maquina.json"
                && n != "perfil-maquina.json.tmp"
        })
        .collect();
    assert!(sobras.is_empty(), "quedaron temporales: {sobras:?}");
}
