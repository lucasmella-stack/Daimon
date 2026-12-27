//! Vigía: `decidir` es puro, así que se prueba con señales armadas a mano. Los lectores se
//! prueban con texto y archivos temporales. Nunca corre un motor ni toca `.daimon-runtime`.

use std::collections::BTreeMap;
use std::fs;

use daimon_traje::perfil::{Medicion, Perillas};
use daimon_traje::senales::{
    Puertos, carga1, leer_con, oom_en_log, parse_puerto, pids_de_proc, pids_por_rol, psi_avg60,
    slots_ocupados_de, velocidad_por_papel,
};
use daimon_traje::vigia::{Accion, Memoria, Senales, decidir};
use daimon_traje::{Huella, Papel, PapelPerfil, Perfil};
use serde_json::json;

const T: u64 = 100_000;

fn sanas(ahora: u64) -> Senales {
    let papeles = [
        Papel::Charla,
        Papel::Codigo,
        Papel::Capturas,
        Papel::Imagenes,
    ];
    Senales {
        ahora,
        motor_vivo: papeles.iter().map(|p| (*p, true)).collect(),
        motor_desde: papeles.iter().map(|p| (*p, ahora - 1000)).collect(),
        oom_en_log: BTreeMap::new(),
        velocidad: BTreeMap::new(),
        mem_disponible_mb: 20_000,
        psi_avg60: 0.0,
        carga1: 1.0,
        nucleos: 8,
        slots_ocupados: BTreeMap::new(),
    }
}

fn medicion(tps: f64, ram_mb: u64) -> Medicion {
    Medicion {
        escribe_tps: tps,
        lee_tps: 100.0,
        vram_mb: 1000,
        ram_mb,
        segundos_imagen: None,
    }
}

fn papel(model: &str, rank: u32, medicion: Option<Medicion>) -> PapelPerfil {
    PapelPerfil {
        model_id: model.into(),
        rank,
        perillas: Perillas {
            capas_placa: 99,
            n_cpu_moe: None,
            ctx: 16384,
            ubatch: 512,
            hilos: 4,
        },
        medicion,
        lento: false,
        apagado: false,
        fijo: false,
        fecha: "2026-12-14".into(),
    }
}

fn perfil(tps_codigo: f64) -> Perfil {
    let huella = Huella {
        placa: Some("RTX de prueba".into()),
        vram_mb: 4096,
        ram_mb: 16_000,
        nucleos: 8,
        motor: "b1".into(),
    };
    let mut p = Perfil::nuevo(huella);
    p.papeles.insert(
        Papel::Charla,
        papel("daimon-charla", 1, Some(medicion(30.0, 2000))),
    );
    p.papeles.insert(
        Papel::Codigo,
        papel("mellum2.1", 1, Some(medicion(tps_codigo, 3000))),
    );
    p.papeles.insert(
        Papel::Capturas,
        papel("daimon-ocr", 1, Some(medicion(20.0, 2000))),
    );
    p.papeles.insert(
        Papel::Imagenes,
        papel("daimon-vista", 1, Some(medicion(20.0, 2000))),
    );
    p
}

fn con_oom_codigo(mut s: Senales) -> Senales {
    s.oom_en_log.insert(Papel::Codigo, true);
    s
}

#[test]
fn oom_reinicia_y_despues_recalibra() {
    let p = perfil(40.0);
    let mut mem = Memoria::default();
    let a = decidir(&con_oom_codigo(sanas(T)), &p, &mut mem);
    assert_eq!(a, Accion::Reiniciar(Papel::Codigo));
    let b = decidir(&con_oom_codigo(sanas(T + 130)), &p, &mut mem);
    assert_eq!(b, Accion::Recalibrar(Papel::Codigo));
}

#[test]
fn escalera_de_acciones_en_orden() {
    let p = perfil(40.0);
    let mut mem = Memoria::default();
    let mut acciones = Vec::new();
    for i in 0..5 {
        // Cada intento se separa más de una hora: así la regla de una recalibración por hora no
        // corta la escalera, y lo que se prueba es sólo el orden.
        let s = con_oom_codigo(sanas(T + i * 3601));
        acciones.push(decidir(&s, &p, &mut mem));
    }
    assert_eq!(
        acciones,
        vec![
            Accion::Reiniciar(Papel::Codigo),
            Accion::Recalibrar(Papel::Codigo),
            Accion::BajarEscalon(Papel::Codigo),
            Accion::AlProcesador(Papel::Codigo),
            Accion::Apagar(Papel::Codigo),
        ]
    );
}

#[test]
fn no_actua_con_slots_ocupados() {
    let p = perfil(40.0);
    let mut mem = Memoria::default();
    let mut s = con_oom_codigo(sanas(T));
    s.slots_ocupados.insert("llm", true);
    assert_eq!(decidir(&s, &p, &mut mem), Accion::Nada);
    assert!(
        mem.ultimo_intento.is_empty(),
        "con slots ocupados no se anota nada"
    );
}

#[test]
fn una_recalibracion_por_hora() {
    let p = perfil(40.0);
    let mut mem = Memoria::default();
    assert_eq!(
        decidir(&con_oom_codigo(sanas(T)), &p, &mut mem),
        Accion::Reiniciar(Papel::Codigo)
    );
    assert_eq!(
        decidir(&con_oom_codigo(sanas(T + 130)), &p, &mut mem),
        Accion::Recalibrar(Papel::Codigo)
    );
    // Pasó el enfriamiento de 120 s, pero no la hora: la siguiente recalibración espera.
    assert_eq!(
        decidir(&con_oom_codigo(sanas(T + 250)), &p, &mut mem),
        Accion::Nada
    );
    // Pasada la hora desde la recalibración, sí baja de escalón.
    assert_eq!(
        decidir(&con_oom_codigo(sanas(T + 130 + 3600)), &p, &mut mem),
        Accion::BajarEscalon(Papel::Codigo)
    );
}

#[test]
fn gracia_de_120s_al_arrancar() {
    let p = perfil(40.0);
    let mut mem = Memoria::default();
    let mut en_gracia = sanas(T);
    en_gracia.motor_vivo.insert(Papel::Codigo, false);
    en_gracia.motor_desde.insert(Papel::Codigo, T - 60);
    assert_eq!(decidir(&en_gracia, &p, &mut mem), Accion::Nada);

    let mut fuera_de_gracia = sanas(T);
    fuera_de_gracia.motor_vivo.insert(Papel::Codigo, false);
    fuera_de_gracia.motor_desde.insert(Papel::Codigo, T - 121);
    assert_eq!(
        decidir(&fuera_de_gracia, &p, &mut mem),
        Accion::Reiniciar(Papel::Codigo)
    );
}

#[test]
fn presion_sostenida_5min_y_no_4() {
    let p = perfil(40.0);
    let mut mem = Memoria::default();
    let mut presionada = sanas(T);
    presionada.mem_disponible_mb = 5000;
    assert_eq!(decidir(&presionada, &p, &mut mem), Accion::Nada);

    let mut a_los_4 = sanas(T + 240);
    a_los_4.mem_disponible_mb = 5000;
    assert_eq!(
        decidir(&a_los_4, &p, &mut mem),
        Accion::Nada,
        "a los 4 min todavía no"
    );

    let mut a_los_5 = sanas(T + 300);
    a_los_5.mem_disponible_mb = 5000;
    // Se corta el papel de menor prioridad que está corriendo.
    assert_eq!(
        decidir(&a_los_5, &p, &mut mem),
        Accion::BajarEscalon(Papel::Imagenes)
    );
}

#[test]
fn velocidad_bajo_50_por_ciento() {
    let p = perfil(40.0);
    // Charla calibrada en 30 tok/s: el promedio de 10 turnos debe bajar de 15.
    let mut lenta = sanas(T);
    lenta.velocidad.insert(Papel::Charla, vec![14.0; 10]);
    let mut mem = Memoria::default();
    assert_eq!(
        decidir(&lenta, &p, &mut mem),
        Accion::Reiniciar(Papel::Charla)
    );

    let mut justo = sanas(T);
    justo.velocidad.insert(Papel::Charla, vec![16.0; 10]);
    let mut mem = Memoria::default();
    assert_eq!(decidir(&justo, &p, &mut mem), Accion::Nada);
}

#[test]
fn no_actua_con_maquina_cargada() {
    let p = perfil(40.0);
    let mut mem = Memoria::default();
    let mut por_carga = sanas(T);
    por_carga.motor_vivo.insert(Papel::Codigo, false);
    por_carga.motor_desde.insert(Papel::Codigo, T - 1000);
    por_carga.carga1 = 9.0; // más de 8 / 2
    assert_eq!(decidir(&por_carga, &p, &mut mem), Accion::Nada);

    // MemAvailable 8000 MB < 6144 + 3000 que pide el código: también está cargada.
    let mut por_memoria = sanas(T);
    por_memoria.motor_vivo.insert(Papel::Codigo, false);
    por_memoria.motor_desde.insert(Papel::Codigo, T - 1000);
    por_memoria.mem_disponible_mb = 8000;
    assert_eq!(decidir(&por_memoria, &p, &mut mem), Accion::Nada);
}

#[test]
fn fijo_no_baja_de_escalon() {
    let mut p = perfil(40.0);
    p.papeles.get_mut(&Papel::Codigo).unwrap().fijo = true;
    let mut mem = Memoria::default();
    let mut acciones = Vec::new();
    for i in 0..3 {
        acciones.push(decidir(&con_oom_codigo(sanas(T + i * 3601)), &p, &mut mem));
    }
    // Se reinicia, como mucho una vez por hora; nunca baja, cambia de modelo ni se apaga.
    assert_eq!(acciones[0], Accion::Reiniciar(Papel::Codigo));
    assert!(
        acciones
            .iter()
            .all(|a| matches!(a, Accion::Reiniciar(Papel::Codigo) | Accion::Nada)),
        "{acciones:?}"
    );
}

#[test]
fn fijo_que_cae_de_nuevo_se_reinicia_una_vez_por_hora() {
    // Un papel fijado a mano que sigue cayendo no queda mudo para siempre: cada hora admite un
    // reinicio, y entre medio no hace nada más.
    let mut p = perfil(40.0);
    p.papeles.get_mut(&Papel::Codigo).unwrap().fijo = true;
    let mut mem = Memoria::default();
    let caido = |ahora: u64| {
        let mut s = sanas(ahora);
        s.motor_vivo.insert(Papel::Codigo, false);
        s.motor_desde.insert(Papel::Codigo, T - 1000);
        s
    };
    assert_eq!(
        decidir(&caido(T), &p, &mut mem),
        Accion::Reiniciar(Papel::Codigo)
    );
    assert_eq!(decidir(&caido(T + 1800), &p, &mut mem), Accion::Nada);
    assert_eq!(
        decidir(&caido(T + 3660), &p, &mut mem),
        Accion::Reiniciar(Papel::Codigo)
    );
}

#[test]
fn peor_despues_vuelve_al_anterior() {
    // El perfil actual trae Mellum en 40 tok/s y el anterior en 50: tras la recalibración, los
    // últimos 10 turnos salieron en 30, peor que el anterior.
    let mut p = perfil(40.0);
    p.anterior = Some(Box::new(perfil(50.0)));
    let mut mem = Memoria::default();
    mem.ultimo_intento.insert(Papel::Codigo, (T - 200, 1));
    let mut s = sanas(T);
    s.velocidad.insert(Papel::Codigo, vec![30.0; 10]);
    assert_eq!(decidir(&s, &p, &mut mem), Accion::VolverAlAnterior);

    // Si el anterior era apenas 25, los 30 no son peores: no se vuelve.
    let mut p_sin_peor = perfil(40.0);
    p_sin_peor.anterior = Some(Box::new(perfil(25.0)));
    let mut mem = Memoria::default();
    mem.ultimo_intento.insert(Papel::Codigo, (T - 200, 1));
    assert_ne!(decidir(&s, &p_sin_peor, &mut mem), Accion::VolverAlAnterior);
}

#[test]
fn senales_de_texto_y_archivos() {
    assert!(
        (psi_avg60("some avg10=1.00 avg60=12.34 avg300=2.00 total=1\nfull avg10=0 avg60=0")
            - 12.34)
            .abs()
            < 1e-9
    );
    assert!((carga1("0.52 0.40 0.31 1/500 999") - 0.52).abs() < 1e-9);

    assert!(slots_ocupados_de(
        &json!([{"is_processing": false}, {"is_processing": true}])
    ));
    assert!(!slots_ocupados_de(&json!([{"is_processing": false}])));
    assert!(
        slots_ocupados_de(&json!({"error": "no es una lista"})),
        "lo que no se entiende cuenta como ocupado"
    );

    let salida =
        "  llama-server   1234 1240\n  núcleo local (charla y visión)  4321\n  voz (Daimon)  —\n";
    let pids = pids_por_rol(salida);
    assert_eq!(pids.get("llm"), Some(&vec![1234, 1240]));
    assert_eq!(pids.get("nucleo"), Some(&vec![4321]));
    assert!(pids.get("llm").is_some_and(|v| !v.is_empty()));

    let dir = tempfile::tempdir().unwrap();
    let vel = dir.path().join("velocidad.jsonl");
    fs::write(
        &vel,
        "{\"t\": 50, \"model\": \"mellum2.1\", \"escribe_tps\": 11.0, \"n\": 3}\n\
         linea rota\n\
         {\"t\": 150, \"model\": \"daimon-charla\", \"escribe_tps\": 22.5, \"n\": 9}\n\
         {\"t\": 160, \"model\": \"desconocido\", \"escribe_tps\": 1.0, \"n\": 1}\n",
    )
    .unwrap();
    let todo = velocidad_por_papel(&vel, &BTreeMap::new());
    assert_eq!(todo.get(&Papel::Codigo), Some(&vec![11.0]));
    assert_eq!(todo.get(&Papel::Charla), Some(&vec![22.5]));
    let desde_100: BTreeMap<Papel, u64> = [(Papel::Codigo, 100)].into_iter().collect();
    let filtrado = velocidad_por_papel(&vel, &desde_100);
    assert_eq!(
        filtrado.get(&Papel::Codigo),
        None,
        "el turno de antes de la acción no cuenta"
    );

    let log = dir.path().join("llm.log");
    fs::write(&log, "arranque\nCUDA error: out of memory\n").unwrap();
    assert!(oom_en_log(&log, None));
    fs::write(&log, "arranque\nlisto\n").unwrap();
    assert!(!oom_en_log(&log, None));
}

#[test]
fn nucleo_caido_con_oom_no_se_bloquea_por_slots_inaccesibles() {
    // El núcleo se cayó por OOM: su /slots no responde (cuenta como ocupado), pero el motor no
    // está vivo, así que no está ocupado y el vigía sí lo reinicia.
    let p = perfil(40.0);
    let mut mem = Memoria::default();
    let mut s = sanas(T);
    for papel in [Papel::Charla, Papel::Capturas, Papel::Imagenes] {
        s.motor_vivo.insert(papel, false);
    }
    s.slots_ocupados.insert("charla", true);
    s.oom_en_log.insert(Papel::Charla, true);
    assert_eq!(decidir(&s, &p, &mut mem), Accion::Reiniciar(Papel::Charla));
}

#[test]
fn llm_ocupado_no_bloquea_al_nucleo() {
    let p = perfil(40.0);
    let mut mem = Memoria::default();
    let mut s = sanas(T);
    s.slots_ocupados.insert("llm", true);
    s.slots_ocupados.insert("charla", false);
    s.oom_en_log.insert(Papel::Charla, true);
    assert_eq!(decidir(&s, &p, &mut mem), Accion::Reiniciar(Papel::Charla));
}

#[test]
fn oom_del_nucleo_da_un_solo_reinicio_por_motor() {
    let p = perfil(40.0);
    let mut mem = Memoria::default();
    let mut s = sanas(T);
    for papel in [Papel::Charla, Papel::Capturas, Papel::Imagenes] {
        s.oom_en_log.insert(papel, true);
    }
    assert_eq!(decidir(&s, &p, &mut mem), Accion::Reiniciar(Papel::Charla));
    // Mismo instante: el motor del núcleo ya se reinició, los otros tres papeles esperan.
    let otra_vez = decidir(&s, &p, &mut mem);
    assert!(!matches!(otra_vez, Accion::Reiniciar(_)), "{otra_vez:?}");
}

/// Un servidor que atiende una sola conexión con `cuerpo` como `/slots`. Usa el primer puerto libre
/// de 8090 a 8099 (nunca los de los motores reales).
fn servidor_slots(cuerpo: &'static str) -> u16 {
    use std::io::{Read, Write};
    let (oyente, puerto) = (8090..=8099)
        .find_map(|p| {
            std::net::TcpListener::bind(("127.0.0.1", p))
                .ok()
                .map(|o| (o, p))
        })
        .expect("no hay puerto libre de 8090 a 8099");
    std::thread::spawn(move || {
        if let Ok((mut conexion, _)) = oyente.accept() {
            let mut pedido = [0u8; 2048];
            let _ = conexion.read(&mut pedido);
            let respuesta = format!(
                "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{cuerpo}",
                cuerpo.len()
            );
            let _ = conexion.write_all(respuesta.as_bytes());
        }
    });
    puerto
}

/// Un puerto que no escucha nadie (para simular un motor caído).
fn puerto_cerrado() -> u16 {
    std::net::TcpListener::bind("127.0.0.1:0")
        .unwrap()
        .local_addr()
        .unwrap()
        .port()
}

#[test]
fn parse_puerto_acepta_solo_puertos_validos() {
    assert_eq!(parse_puerto("8000"), Ok(8000));
    assert!(parse_puerto("0").is_err());
    assert!(parse_puerto("70000").is_err());
    assert!(parse_puerto("abc").is_err());
}

#[test]
fn leer_con_mapea_slots_por_motor_y_marca_lo_caido() {
    let dir = tempfile::tempdir().unwrap();
    let llm = servidor_slots("[{\"is_processing\": true}]");
    let nucleo = puerto_cerrado();
    fs::write(
        dir.path().join("llm.log"),
        "arranque\nCUDA error: out of memory\n",
    )
    .unwrap();
    fs::write(
        dir.path().join("velocidad.jsonl"),
        "{\"t\": 5, \"model\": \"mellum2.1\", \"escribe_tps\": 12.0, \"n\": 3}\n",
    )
    .unwrap();
    let pid = std::process::id();
    let pids = format!("  llama-server  {pid}\n  núcleo local (charla y visión)  {pid}\n");
    let s = leer_con(
        &pids,
        &Puertos { llm, nucleo },
        dir.path(),
        &perfil(40.0),
        &Memoria::default(),
        1_000_000_000,
    );
    assert_eq!(s.slots_ocupados.get("llm"), Some(&true));
    // Puerto cerrado: no se sabe, así que cuenta como ocupado (no actuar a ciegas).
    assert_eq!(s.slots_ocupados.get("charla"), Some(&true));
    assert_eq!(s.motor_vivo.get(&Papel::Codigo), Some(&true));
    assert_eq!(s.oom_en_log.get(&Papel::Codigo), Some(&true));
    assert_eq!(s.velocidad.get(&Papel::Codigo), Some(&vec![12.0]));
}

#[test]
fn leer_con_motor_nucleo_sin_pids_no_mira_sus_slots() {
    let dir = tempfile::tempdir().unwrap();
    let llm = servidor_slots("[{\"is_processing\": false}]");
    let pid = std::process::id();
    let pids = format!("  llama-server  {pid}\n  núcleo local (charla y visión)  —\n");
    let s = leer_con(
        &pids,
        &Puertos {
            llm,
            nucleo: puerto_cerrado(),
        },
        dir.path(),
        &perfil(40.0),
        &Memoria::default(),
        1_000_000_000,
    );
    assert_eq!(s.motor_vivo.get(&Papel::Charla), Some(&false));
    assert_eq!(s.slots_ocupados.get("llm"), Some(&false));
    assert!(
        !s.slots_ocupados.contains_key("charla"),
        "un motor caído no se consulta"
    );
}

/// Un núcleo en modo enrutador, como el real: `/slots` sin `?model=` responde 400; con `?model=<id>`
/// responde la lista de slots de ese modelo, que procesa sólo si es `procesando`. Atiende `pedidos`
/// conexiones y se cierra. Usa el primer puerto libre de 8090 a 8099.
fn servidor_nucleo(procesando: &'static str, pedidos: usize) -> u16 {
    use std::io::{Read, Write};
    let (oyente, puerto) = (8090..=8099)
        .find_map(|p| {
            std::net::TcpListener::bind(("127.0.0.1", p))
                .ok()
                .map(|o| (o, p))
        })
        .expect("no hay puerto libre de 8090 a 8099");
    std::thread::spawn(move || {
        for _ in 0..pedidos {
            let Ok((mut conexion, _)) = oyente.accept() else {
                return;
            };
            let mut pedido = [0u8; 2048];
            let leido = conexion.read(&mut pedido).unwrap_or(0);
            let linea = String::from_utf8_lossy(&pedido[..leido])
                .lines()
                .next()
                .unwrap_or("")
                .to_string();
            let (estado, cuerpo) = match linea.split_once("?model=") {
                None => (
                    "400 Bad Request",
                    "{\"error\": \"model name is missing\"}".to_string(),
                ),
                Some((_, resto)) => {
                    let modelo = resto.split(' ').next().unwrap_or("");
                    let ocupado = modelo == procesando;
                    ("200 OK", format!("[{{\"is_processing\": {ocupado}}}]"))
                }
            };
            let respuesta = format!(
                "HTTP/1.1 {estado}\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{cuerpo}",
                cuerpo.len()
            );
            let _ = conexion.write_all(respuesta.as_bytes());
        }
    });
    puerto
}

#[test]
fn leer_con_consulta_los_slots_del_nucleo_por_modelo() {
    // Con el núcleo en modo enrutador, /slots sin modelo da 400. Cada papel del núcleo se pregunta
    // por su modelo: el que procesa es el de capturas, y charla e imágenes están libres.
    let dir = tempfile::tempdir().unwrap();
    let nucleo = servidor_nucleo("daimon-ocr", 3);
    let pid = std::process::id();
    let pids = format!("  llama-server  {pid}\n  núcleo local (charla y visión)  {pid}\n");
    let s = leer_con(
        &pids,
        &Puertos {
            llm: puerto_cerrado(),
            nucleo,
        },
        dir.path(),
        &perfil(40.0),
        &Memoria::default(),
        1_000_000_000,
    );
    assert_eq!(
        s.slots_ocupados.get("charla"),
        Some(&false),
        "{:?}",
        s.slots_ocupados
    );
    assert_eq!(
        s.slots_ocupados.get("capturas"),
        Some(&true),
        "{:?}",
        s.slots_ocupados
    );
    assert_eq!(
        s.slots_ocupados.get("imagenes"),
        Some(&false),
        "{:?}",
        s.slots_ocupados
    );
}

/// Un núcleo como el real en uso: el router sólo conoce los alias que registra `start-nucleo.sh`.
/// `?model=daimon-charla` responde la lista (libre); cualquier otro modelo, 400. Atiende `pedidos`.
fn servidor_solo_alias(pedidos: usize) -> u16 {
    use std::io::{Read, Write};
    let (oyente, puerto) = (8090..=8099)
        .find_map(|p| {
            std::net::TcpListener::bind(("127.0.0.1", p))
                .ok()
                .map(|o| (o, p))
        })
        .expect("no hay puerto libre de 8090 a 8099");
    std::thread::spawn(move || {
        for _ in 0..pedidos {
            let Ok((mut conexion, _)) = oyente.accept() else {
                return;
            };
            let mut pedido = [0u8; 2048];
            let leido = conexion.read(&mut pedido).unwrap_or(0);
            let linea = String::from_utf8_lossy(&pedido[..leido])
                .lines()
                .next()
                .unwrap_or("")
                .to_string();
            let (estado, cuerpo) = match linea.split_once("?model=") {
                Some((_, resto)) if resto.split(' ').next() == Some("daimon-charla") => {
                    ("200 OK", "[{\"is_processing\": false}]".to_string())
                }
                _ => (
                    "400 Bad Request",
                    "{\"error\": \"model name is missing\"}".to_string(),
                ),
            };
            let respuesta = format!(
                "HTTP/1.1 {estado}\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{cuerpo}",
                cuerpo.len()
            );
            let _ = conexion.write_all(respuesta.as_bytes());
        }
    });
    puerto
}

#[test]
fn charla_con_model_id_del_catalogo_usa_el_alias_fijo_del_nucleo() {
    // El perfil real trae el id del catálogo («gemma-4-e4b»), pero el router sólo conoce el alias
    // `daimon-charla`: la charla tiene que preguntar por ese alias y quedar libre.
    let dir = tempfile::tempdir().unwrap();
    let nucleo = servidor_solo_alias(3);
    let mut p = perfil(40.0);
    p.papeles.get_mut(&Papel::Charla).unwrap().model_id = "gemma-4-e4b".into();
    let pid = std::process::id();
    let pids = format!("  llama-server  {pid}\n  núcleo local (charla y visión)  {pid}\n");
    let s = leer_con(
        &pids,
        &Puertos {
            llm: puerto_cerrado(),
            nucleo,
        },
        dir.path(),
        &p,
        &Memoria::default(),
        1_000_000_000,
    );
    assert_eq!(
        s.slots_ocupados.get("charla"),
        Some(&false),
        "{:?}",
        s.slots_ocupados
    );
}

#[test]
fn pids_de_proc_reconoce_los_motores_por_su_puerto() {
    // `scripts/daimon pids` tarda 17 s en la máquina del autor y el vigía le daba 5: nunca leía los
    // motores y no actuaba (15/12). Se leen de /proc con la misma regla del lanzador: llama-server
    // con `--port N` exacto.
    let proc_dir = tempfile::tempdir().unwrap();
    let proceso = |pid: u32, args: &[&str]| {
        let dir = proc_dir.path().join(pid.to_string());
        fs::create_dir_all(&dir).unwrap();
        fs::write(dir.join("cmdline"), args.join("\0") + "\0").unwrap();
    };
    proceso(
        100,
        &["/x/bin/llama-server", "--model", "m.gguf", "--port", "8000"],
    );
    proceso(
        101,
        &[
            "/x/bin/llama-server",
            "--host",
            "127.0.0.1",
            "--port",
            "8005",
        ],
    );
    // Un hijo del enrutador del núcleo, otro puerto parecido y algo que no es llama-server.
    proceso(102, &["/x/bin/llama-server", "--port", "44247"]);
    proceso(103, &["/x/bin/llama-server", "--port", "80001"]);
    proceso(104, &["python", "-m", "algo", "--port", "8000"]);
    fs::create_dir_all(proc_dir.path().join("self")).unwrap();

    let pids = pids_de_proc(
        proc_dir.path(),
        &Puertos {
            llm: 8000,
            nucleo: 8005,
        },
    );

    assert_eq!(pids.get("llm"), Some(&vec![100]));
    assert_eq!(pids.get("nucleo"), Some(&vec![101]));
}

#[test]
#[ignore = "lee el /proc de la máquina: se corre a mano con los motores andando"]
fn pids_de_proc_real_es_rapido() {
    let inicio = std::time::Instant::now();
    let pids = pids_de_proc(std::path::Path::new("/proc"), &Puertos::default());
    let tardo = inicio.elapsed();
    eprintln!("pids_de_proc: {pids:?} en {tardo:?}");
    assert!(tardo < std::time::Duration::from_millis(500), "{tardo:?}");
    assert!(
        pids.contains_key("llm") && pids.contains_key("nucleo"),
        "{pids:?}"
    );
}
