//! Ejecución de las acciones del vigía con un `Operaciones` falso que anota las llamadas, y un
//! calibrador inyectable. Nunca para ni reinicia un motor, ni corre `scripts/daimon`.

use std::collections::{BTreeMap, BTreeSet};
use std::fs;

use daimon_traje::busqueda::Escalon;
use daimon_traje::orquesta::{Escalera, Filtro, Opciones, filtrar_ranks};
use daimon_traje::perfil::{Medicion, Perillas};
use daimon_traje::senales::Puertos;
use daimon_traje::vigia::{Accion, Memoria, Senales, decidir};
use daimon_traje::vigia_ejecuta::{
    Operaciones, PLAZO_MOTOR, Plan, a_pedido, ejecutar_accion, nuevas_propuestas,
    opciones_de_calibrar, paso, sin_medir,
};
use daimon_traje::{Huella, Papel, PapelPerfil, Perfil};

const T: u64 = 100_000;

fn medicion(tps: f64) -> Medicion {
    Medicion {
        escribe_tps: tps,
        lee_tps: 100.0,
        vram_mb: 1000,
        ram_mb: 3000,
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
        placa: None,
        vram_mb: 4096,
        ram_mb: 16_000,
        nucleos: 8,
        motor: "b1".into(),
    };
    let mut p = Perfil::nuevo(huella);
    p.papeles.insert(
        Papel::Charla,
        papel("daimon-charla", 1, Some(medicion(30.0))),
    );
    p.papeles.insert(
        Papel::Codigo,
        papel("mellum2.1", 1, Some(medicion(tps_codigo))),
    );
    p.papeles.insert(
        Papel::Capturas,
        papel("daimon-ocr", 1, Some(medicion(20.0))),
    );
    p.papeles.insert(
        Papel::Imagenes,
        papel("daimon-vista", 1, Some(medicion(20.0))),
    );
    p
}

fn escalon(model: &str, rank: u32, instalado: bool) -> Escalon {
    Escalon {
        model_id: model.into(),
        rank,
        archivos: BTreeMap::new(),
        vram_mb: 0,
        ram_mb: 1024,
        moe: false,
        estimado: false,
        instalado,
    }
}

/// Operaciones falsas: anotan cada llamada. `calibrar` devuelve el perfil base con la medición
/// nueva del papel (o sin cambios si no hay).
struct Falso {
    base: Perfil,
    escalera: Escalera,
    medicion_nueva: Option<Medicion>,
    llamadas: Vec<String>,
    fallar_parar: bool,
    fallar_parar_en: Option<&'static str>,
    fallar_calibrar: bool,
    fallos_reinicio: usize,
    candado_tomado: bool,
}

impl Falso {
    fn nuevo(base: Perfil) -> Falso {
        Falso {
            base,
            escalera: Escalera::new(),
            medicion_nueva: None,
            llamadas: Vec::new(),
            fallar_parar: false,
            fallar_parar_en: None,
            fallar_calibrar: false,
            fallos_reinicio: 0,
            candado_tomado: false,
        }
    }
}

impl Operaciones for Falso {
    fn tomar_candado(&mut self) -> Result<(), String> {
        if self.candado_tomado {
            Err("otra calibración en curso".into())
        } else {
            Ok(())
        }
    }
    fn parar(&mut self, rol: &str) -> Result<(), String> {
        self.llamadas.push(format!("parar:{rol}"));
        if self.fallar_parar || self.fallar_parar_en == Some(rol) {
            return Err("parar falló (simulado)".into());
        }
        Ok(())
    }
    fn calibrar(&mut self, plan: &Plan) -> Result<Perfil, String> {
        self.llamadas.push(format!(
            "calibrar:{:?}:{:?}:{:?}:{}",
            plan.papel, plan.rank_minimo, plan.rank_maximo, plan.sin_vram
        ));
        if self.fallar_calibrar {
            return Err("calibrar falló (simulado)".into());
        }
        let mut p = self.base.clone();
        if let (Some(m), Some(pp)) = (self.medicion_nueva.clone(), p.papeles.get_mut(&plan.papel)) {
            pp.medicion = Some(m);
        }
        Ok(p)
    }
    fn escalera(&mut self) -> Result<Escalera, String> {
        self.llamadas.push("escalera".into());
        Ok(self.escalera.clone())
    }
    fn guardar_perfil(&mut self, perfil: &Perfil) -> Result<(), String> {
        let apagados: Vec<_> = perfil
            .papeles
            .iter()
            .filter(|(_, e)| e.apagado)
            .map(|(p, _)| *p)
            .collect();
        self.llamadas.push(format!("guardar:apagados={apagados:?}"));
        Ok(())
    }
    fn reiniciar(&mut self, rol: &str) -> Result<(), String> {
        self.llamadas.push(format!("reiniciar:{rol}"));
        if self.fallos_reinicio > 0 {
            self.fallos_reinicio -= 1;
            return Err("reiniciar falló (simulado)".into());
        }
        Ok(())
    }
}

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

#[test]
fn cada_escalon_de_recalibracion_llama_distinto() {
    let p = perfil(40.0);
    let mut f = Falso::nuevo(p.clone());
    ejecutar_accion(&mut f, &Accion::Recalibrar(Papel::Codigo), &p, false).unwrap();
    ejecutar_accion(&mut f, &Accion::BajarEscalon(Papel::Codigo), &p, false).unwrap();
    ejecutar_accion(&mut f, &Accion::AlProcesador(Papel::Codigo), &p, false).unwrap();
    let calibrados: Vec<&String> = f
        .llamadas
        .iter()
        .filter(|l| l.starts_with("calibrar"))
        .collect();
    assert_eq!(calibrados.len(), 3);
    assert_eq!(
        calibrados[0], "calibrar:Codigo:None:None:false",
        "recalibrar: sin filtro"
    );
    assert_eq!(
        calibrados[1], "calibrar:Codigo:Some(2):None:false",
        "bajar: sólo ranks mayores"
    );
    assert_eq!(
        calibrados[2], "calibrar:Codigo:Some(1):Some(1):true",
        "procesador: mismo rango, sin VRAM"
    );
    let unicos: BTreeSet<&&String> = calibrados.iter().collect();
    assert_eq!(unicos.len(), 3);
}

#[test]
fn recalibrar_para_guarda_mide_y_reinicia_en_orden() {
    let p = perfil(40.0);
    let mut f = Falso::nuevo(p.clone());
    f.medicion_nueva = Some(medicion(33.0));
    let ef = ejecutar_accion(&mut f, &Accion::Recalibrar(Papel::Codigo), &p, false).unwrap();
    assert_eq!(
        f.llamadas,
        [
            "parar:llm",
            "calibrar:Codigo:None:None:false",
            "reiniciar:llm"
        ]
    );
    assert_eq!(ef.despues.map(|m| m.escribe_tps), Some(33.0));
}

#[test]
fn presion_baja_sin_medir_y_usa_el_siguiente_instalado() {
    let p = perfil(40.0);
    let mut f = Falso::nuevo(p.clone());
    // Imágenes está en rango 1; el rango 2 está instalado.
    f.escalera.insert(
        Papel::Imagenes,
        vec![
            escalon("daimon-vista", 1, true),
            escalon("daimon-vista-chico", 2, true),
        ],
    );
    let ef = ejecutar_accion(&mut f, &Accion::BajarEscalon(Papel::Imagenes), &p, true).unwrap();
    assert_eq!(
        f.llamadas,
        [
            "parar:nucleo",
            "escalera",
            "guardar:apagados=[]",
            "reiniciar:nucleo"
        ]
    );
    assert!(ef.despues.is_none(), "sin medir: no hay medición nueva");
    let nuevo = ef.perfil.expect("el perfil nuevo");
    let imagenes = &nuevo.papeles[&Papel::Imagenes];
    assert_eq!(imagenes.model_id, "daimon-vista-chico");
    assert!(imagenes.medicion.is_none());
    assert_eq!(imagenes.perillas.capas_placa, 0);
}

#[test]
fn presion_sin_siguiente_instalado_queda_el_mismo_modelo() {
    let p = perfil(40.0);
    let actual = &p.papeles[&Papel::Imagenes];
    let escalones = vec![
        escalon("daimon-vista", 1, true),
        escalon("daimon-vista-grande", 2, false),
    ];
    let nuevo = sin_medir(actual, &escalones, true);
    assert_eq!(nuevo.model_id, "daimon-vista");
    assert!(nuevo.medicion.is_none());
    assert_eq!(nuevo.perillas.capas_placa, 0);
    assert!(!nuevo.apagado);
}

#[test]
fn apagar_marca_apagado_y_guarda_antes_de_reiniciar() {
    let p = perfil(40.0);
    let mut f = Falso::nuevo(p.clone());
    let ef = ejecutar_accion(&mut f, &Accion::Apagar(Papel::Codigo), &p, false).unwrap();
    assert_eq!(
        f.llamadas,
        ["parar:llm", "guardar:apagados=[Codigo]", "reiniciar:llm"]
    );
    assert!(ef.perfil.unwrap().papeles[&Papel::Codigo].apagado);
}

#[test]
fn volver_al_anterior_se_ejecuta_y_queda_anotado() {
    let mut p = perfil(40.0);
    p.anterior = Some(Box::new(perfil(50.0)));
    let mut f = Falso::nuevo(p.clone());
    let ef = ejecutar_accion(&mut f, &Accion::VolverAlAnterior, &p, false).unwrap();
    assert_eq!(
        f.llamadas,
        ["parar:llm", "guardar:apagados=[]", "reiniciar:llm"]
    );
    let nuevo = ef.perfil.unwrap();
    assert!(nuevo.anterior.is_none());
    assert_eq!(
        nuevo.papeles[&Papel::Codigo]
            .medicion
            .as_ref()
            .unwrap()
            .escribe_tps,
        50.0
    );
}

#[test]
fn volver_al_anterior_una_sola_vez_por_perfil() {
    let dir = tempfile::tempdir().unwrap();
    let mut p = perfil(40.0);
    p.anterior = Some(Box::new(perfil(50.0)));
    let mut mem = Memoria::default();
    mem.ultimo_intento.insert(Papel::Codigo, (T - 200, 1));
    let mut s = sanas(T);
    s.velocidad.insert(Papel::Codigo, vec![30.0; 10]);
    let mut f = Falso::nuevo(p.clone());
    let primera = paso(dir.path(), T, &s, &p, &mut mem, &mut f).unwrap();
    assert!(primera.is_some(), "la primera vuelta vuelve al anterior");
    let antes = f.llamadas.len();
    // La vuelta siguiente, con el mismo perfil (la copia anterior se conserva), no lo decide otra vez.
    let segunda = paso(dir.path(), T + 10, &s, &p, &mut mem, &mut f).unwrap();
    assert!(segunda.is_none());
    assert_eq!(f.llamadas.len(), antes);
}

#[test]
fn el_log_lleva_la_senal_vista_y_la_medicion_despues() {
    let dir = tempfile::tempdir().unwrap();
    let p = perfil(40.0);
    let mut mem = Memoria::default();
    let mut s = sanas(T);
    s.oom_en_log.insert(Papel::Codigo, true);
    let mut f = Falso::nuevo(p.clone());
    f.medicion_nueva = Some(medicion(33.0));
    paso(dir.path(), T, &s, &p, &mut mem, &mut f).unwrap(); // Reiniciar
    let mut s_despues = s.clone();
    s_despues.ahora = T + 130;
    paso(dir.path(), T + 130, &s_despues, &p, &mut mem, &mut f).unwrap(); // Recalibrar (mide)
    let lineas: Vec<serde_json::Value> = fs::read_to_string(dir.path().join("traje.log"))
        .unwrap()
        .lines()
        .map(|l| serde_json::from_str(l).unwrap())
        .collect();
    assert_eq!(lineas.len(), 2);
    assert_eq!(lineas[0]["accion"], "reiniciar");
    assert!(lineas[0]["despues"].is_null());
    assert_eq!(lineas[1]["accion"], "recalibrar");
    assert_eq!(lineas[1]["papel"], "codigo");
    assert!(lineas[1]["senal"].as_str().unwrap().contains("oom"));
    assert_eq!(lineas[1]["despues"]["escribe_tps"], 33.0);
}

#[test]
fn propuesta_bajar_se_anota_una_sola_vez_por_arranque() {
    let mut p = perfil(40.0);
    // RAM de sobra: lo que se prueba acá es la repetición, no si entra.
    p.huella.ram_mb = 32_000;
    p.papeles.get_mut(&Papel::Codigo).unwrap().rank = 2;
    let mut escalera = Escalera::new();
    escalera.insert(
        Papel::Codigo,
        vec![
            escalon("mellum-mejor", 1, false),
            escalon("mellum2.1", 2, true),
        ],
    );
    let mut ya = BTreeSet::new();
    let primera = nuevas_propuestas(&escalera, &p, &mut ya);
    assert_eq!(primera.len(), 1);
    assert_eq!(primera[0].model_id, "mellum-mejor");
    assert_eq!(primera[0].papel, Papel::Codigo);
    assert!(nuevas_propuestas(&escalera, &p, &mut ya).is_empty());
}

#[test]
fn el_vigia_nunca_baja_modelos_al_calibrar() {
    let base = Opciones::desde_entorno("/tmp/no-existe-cfg".into(), "/tmp/no-existe-repo".into());
    let mut base = base;
    base.puede_bajar = true;
    let plan = Plan {
        papel: Papel::Codigo,
        rank_minimo: Some(2),
        rank_maximo: None,
        sin_vram: false,
    };
    let o = opciones_de_calibrar(&base, &plan);
    assert!(!o.puede_bajar, "el vigía no baja modelos");
    assert_eq!(o.papeles, vec![Papel::Codigo]);
}

#[test]
fn filtrar_ranks_deja_los_rangos_pedidos() {
    let mut e = Escalera::new();
    e.insert(
        Papel::Codigo,
        vec![
            escalon("a", 1, true),
            escalon("b", 2, true),
            escalon("c", 3, true),
        ],
    );
    filtrar_ranks(
        &mut e,
        &Filtro {
            minimo: Some(2),
            maximo: None,
        },
    );
    let ranks: Vec<u32> = e[&Papel::Codigo].iter().map(|x| x.rank).collect();
    assert_eq!(ranks, vec![2, 3]);
}

#[test]
fn puertos_por_defecto() {
    let p = Puertos::default();
    assert_eq!((p.llm, p.nucleo), (8000, 8005));
}

fn con_presion(ahora: u64) -> Senales {
    let mut s = sanas(ahora);
    s.mem_disponible_mb = 5000;
    s
}

fn leer_log(dir: &std::path::Path) -> Vec<serde_json::Value> {
    fs::read_to_string(dir.join("traje.log"))
        .unwrap_or_default()
        .lines()
        .map(|l| serde_json::from_str(l).unwrap())
        .collect()
}

#[test]
fn presion_no_elige_un_papel_fijo() {
    // Imágenes es el de menor prioridad, pero está fijado a mano: baja el siguiente no fijo.
    let mut p = perfil(40.0);
    p.papeles.get_mut(&Papel::Imagenes).unwrap().fijo = true;
    let mut mem = Memoria::default();
    decidir(&con_presion(T), &p, &mut mem);
    let accion = decidir(&con_presion(T + 300), &p, &mut mem);
    assert_eq!(accion, Accion::BajarEscalon(Papel::Capturas));
}

#[test]
fn presion_con_todo_fijo_no_cambia_nada_y_lo_anota() {
    let dir = tempfile::tempdir().unwrap();
    let mut p = perfil(40.0);
    for pp in p.papeles.values_mut() {
        pp.fijo = true;
    }
    let mut mem = Memoria::default();
    let mut f = Falso::nuevo(p.clone());
    paso(dir.path(), T, &con_presion(T), &p, &mut mem, &mut f).unwrap();
    let r = paso(
        dir.path(),
        T + 300,
        &con_presion(T + 300),
        &p,
        &mut mem,
        &mut f,
    )
    .unwrap();
    assert!(r.is_none());
    assert!(f.llamadas.is_empty(), "{:?}", f.llamadas);
    let lineas = leer_log(dir.path());
    assert!(
        lineas
            .iter()
            .any(|l| l["senal"].as_str().unwrap_or("").contains("fijado a mano")),
        "{lineas:?}"
    );
}

#[test]
fn sin_medir_no_cambia_el_modelo_de_un_fijo_ni_le_quita_el_fijo() {
    let mut p = perfil(40.0);
    p.papeles.get_mut(&Papel::Imagenes).unwrap().fijo = true;
    let mut f = Falso::nuevo(p.clone());
    f.escalera.insert(
        Papel::Imagenes,
        vec![
            escalon("daimon-vista", 1, true),
            escalon("daimon-vista-chico", 2, true),
        ],
    );
    let ef = ejecutar_accion(&mut f, &Accion::BajarEscalon(Papel::Imagenes), &p, true).unwrap();
    let imagenes = &ef.perfil.unwrap().papeles[&Papel::Imagenes];
    assert_eq!(imagenes.model_id, "daimon-vista");
    assert!(imagenes.fijo);
}

#[test]
fn calibrar_que_falla_igual_reinicia_y_restaura_el_perfil() {
    let p = perfil(40.0);
    let mut f = Falso::nuevo(p.clone());
    f.fallar_calibrar = true;
    let r = ejecutar_accion(&mut f, &Accion::Recalibrar(Papel::Codigo), &p, false);
    assert!(r.is_err());
    assert_eq!(
        f.llamadas,
        [
            "parar:llm",
            "calibrar:Codigo:None:None:false",
            "guardar:apagados=[]",
            "reiniciar:llm"
        ]
    );
}

#[test]
fn parar_que_falla_igual_intenta_levantar_el_motor() {
    let p = perfil(40.0);
    let mut f = Falso::nuevo(p.clone());
    f.fallar_parar = true;
    let r = ejecutar_accion(&mut f, &Accion::Recalibrar(Papel::Codigo), &p, false);
    assert!(r.is_err());
    assert_eq!(f.llamadas.last().map(String::as_str), Some("reiniciar:llm"));
}

#[test]
fn reinicio_que_falla_una_vez_se_reintenta_y_se_anota() {
    let p = perfil(40.0);
    let mut f = Falso::nuevo(p.clone());
    f.fallos_reinicio = 1;
    let ef = ejecutar_accion(&mut f, &Accion::Reiniciar(Papel::Codigo), &p, false).unwrap();
    assert_eq!(f.llamadas, ["reiniciar:llm", "reiniciar:llm"]);
    assert!(
        ef.avisos.iter().any(|a| a.contains("reintenta")),
        "{:?}",
        ef.avisos
    );
}

#[test]
fn reinicio_que_falla_dos_veces_es_error() {
    let p = perfil(40.0);
    let mut f = Falso::nuevo(p.clone());
    f.fallos_reinicio = 2;
    assert!(ejecutar_accion(&mut f, &Accion::Reiniciar(Papel::Codigo), &p, false).is_err());
}

#[test]
fn el_error_de_la_accion_queda_en_el_log() {
    let dir = tempfile::tempdir().unwrap();
    let p = perfil(40.0);
    let mut mem = Memoria::default();
    let mut s = sanas(T);
    s.oom_en_log.insert(Papel::Codigo, true);
    let mut f = Falso::nuevo(p.clone());
    f.fallar_calibrar = true;
    paso(dir.path(), T, &s, &p, &mut mem, &mut f).unwrap(); // reiniciar, bien
    let mut s2 = s.clone();
    s2.ahora = T + 130;
    assert!(paso(dir.path(), T + 130, &s2, &p, &mut mem, &mut f).is_err());
    let lineas = leer_log(dir.path());
    assert!(
        lineas[1]["error"]
            .as_str()
            .unwrap_or("")
            .contains("calibrar falló"),
        "{lineas:?}"
    );
}

#[test]
fn reinicio_falla_dos_veces_restaura_el_previo_y_reintenta() {
    let p = perfil(40.0);
    let mut f = Falso::nuevo(p.clone());
    f.fallos_reinicio = 2;
    let r = ejecutar_accion(&mut f, &Accion::Recalibrar(Papel::Codigo), &p, false);
    let err = r.expect_err("el reinicio falló dos veces");
    assert!(err.contains("perfil anterior restaurado"), "{err}");
    assert_eq!(
        f.llamadas,
        [
            "parar:llm",
            "calibrar:Codigo:None:None:false",
            "reiniciar:llm",
            "reiniciar:llm",
            "guardar:apagados=[]",
            "reiniciar:llm",
        ]
    );
}

#[test]
fn error_al_parar_a_mitad_reinicia_solo_los_motores_parados() {
    // Volver cambia codigo (llm) y charla (nucleo). Parar llm falla: nucleo nunca se toca.
    let mut p = perfil(40.0);
    let mut anterior = perfil(50.0);
    anterior.papeles.get_mut(&Papel::Charla).unwrap().medicion = Some(medicion(99.0));
    p.anterior = Some(Box::new(anterior));
    let mut f = Falso::nuevo(p.clone());
    f.fallar_parar_en = Some("llm");
    assert!(ejecutar_accion(&mut f, &Accion::VolverAlAnterior, &p, false).is_err());
    let reinicios: Vec<&String> = f
        .llamadas
        .iter()
        .filter(|l| l.starts_with("reiniciar"))
        .collect();
    assert_eq!(reinicios, vec!["reiniciar:llm"], "{:?}", f.llamadas);
}

#[test]
fn reintento_que_sale_bien_va_a_avisos_y_no_a_error() {
    let dir = tempfile::tempdir().unwrap();
    let p = perfil(40.0);
    let mut mem = Memoria::default();
    let mut s = sanas(T);
    s.oom_en_log.insert(Papel::Codigo, true);
    let mut f = Falso::nuevo(p.clone());
    f.fallos_reinicio = 1;
    paso(dir.path(), T, &s, &p, &mut mem, &mut f).unwrap();
    let lineas = leer_log(dir.path());
    assert!(lineas[0]["error"].is_null(), "{lineas:?}");
    assert!(
        lineas[0]["avisos"]
            .as_str()
            .unwrap_or("")
            .contains("reintenta"),
        "{lineas:?}"
    );
}

#[test]
fn plazo_del_motor_cubre_el_peor_arranque_y_la_parada() {
    // `wait_secs` del lanzador da 300 s al código y `stop-one` da 30 s a la parada. El vigía no puede
    // darse por vencido antes: si lo hace, mata una orden que todavía anda y deja el motor a medias.
    assert!(
        PLAZO_MOTOR.as_secs() >= 300 + 30,
        "PLAZO_MOTOR = {} s, tiene que cubrir 330 s",
        PLAZO_MOTOR.as_secs()
    );
}

#[test]
fn error_al_parar_el_segundo_reinicia_el_primero_y_el_que_fallo() {
    // Volver cambia codigo (llm) y charla (nucleo). Parar llm sale bien; parar nucleo falla. Se
    // reinicia llm (que se paró) y nucleo (que quedó a medias), y el perfil previo se guarda antes.
    let mut p = perfil(40.0);
    let mut anterior = perfil(50.0);
    anterior.papeles.get_mut(&Papel::Charla).unwrap().medicion = Some(medicion(99.0));
    p.anterior = Some(Box::new(anterior));
    let mut f = Falso::nuevo(p.clone());
    f.fallar_parar_en = Some("nucleo");
    let r = ejecutar_accion(&mut f, &Accion::VolverAlAnterior, &p, false);
    assert!(r.is_err());
    assert_eq!(
        f.llamadas,
        [
            "parar:llm",
            "parar:nucleo",
            "guardar:apagados=[]",
            "reiniciar:llm",
            "reiniciar:nucleo",
        ],
        "{:?}",
        f.llamadas
    );
}

#[test]
fn candado_tomado_no_para_ni_guarda_ni_reinicia_nada() {
    // Otra calibración tiene el candado: el vigía no puede parar el motor ni pisar el perfil que esa
    // calibración está escribiendo. El error sale antes de tocar nada.
    let p = perfil(40.0);
    let mut f = Falso::nuevo(p.clone());
    f.candado_tomado = true;
    let err = ejecutar_accion(&mut f, &Accion::Recalibrar(Papel::Codigo), &p, false)
        .expect_err("con el candado tomado no se recalibra");
    assert!(err.contains("otra calibración en curso"), "{err}");
    assert!(f.llamadas.is_empty(), "{:?}", f.llamadas);
}

#[test]
fn candado_tomado_queda_anotado_en_el_log() {
    let dir = tempfile::tempdir().unwrap();
    let p = perfil(40.0);
    let mut mem = Memoria::default();
    // Un reinicio de hace 200 s: lo que sigue por OOM es recalibrar.
    mem.ultimo_intento.insert(Papel::Codigo, (T - 200, 0));
    let mut s = sanas(T);
    s.oom_en_log.insert(Papel::Codigo, true);
    let mut f = Falso::nuevo(p.clone());
    f.candado_tomado = true;
    assert!(paso(dir.path(), T, &s, &p, &mut mem, &mut f).is_err());
    let lineas = leer_log(dir.path());
    assert!(
        lineas[0]["error"]
            .as_str()
            .unwrap_or("")
            .contains("otra calibración en curso"),
        "{lineas:?}"
    );
    assert!(f.llamadas.is_empty(), "{:?}", f.llamadas);
}

#[test]
fn no_propone_lo_que_no_entra_en_la_maquina() {
    // En la 1650 se proponía bajar Gemma E4B (4 GB de placa, 10 GB de RAM) en cada arranque: no
    // entra al lado del código (15/12). Sólo se propone lo que cabe en lo que deja el resto.
    let mut p = perfil(40.0);
    p.huella.vram_mb = 4096;
    p.huella.ram_mb = 31_445;
    p.papeles.get_mut(&Papel::Charla).unwrap().rank = 2;
    let e4b = Escalon {
        vram_mb: 4096,
        ram_mb: 10_240,
        ..escalon("gemma-4-e4b", 1, false)
    };
    let mut escalera = Escalera::new();
    escalera.insert(
        Papel::Charla,
        vec![e4b.clone(), escalon("daimon-o", 2, true)],
    );
    let mut ya = BTreeSet::new();
    assert!(
        nuevas_propuestas(&escalera, &p, &mut ya).is_empty(),
        "E4B no entra en una placa de 4 GB con el código al lado"
    );

    // Con 12 GB de placa sí entra: se propone.
    p.huella.vram_mb = 12_288;
    let mut ya = BTreeSet::new();
    assert_eq!(nuevas_propuestas(&escalera, &p, &mut ya).len(), 1);

    // Sin RAM para cargarlo dejando 6 GB a la persona, tampoco.
    p.huella.ram_mb = 14_000;
    let mut ya = BTreeSet::new();
    assert!(nuevas_propuestas(&escalera, &p, &mut ya).is_empty());
}

#[test]
fn si_conviene_la_nube_no_propone_modelos_locales() {
    // «Si alguien no puede usar modelos locales, que no se recomienden y punto».
    let mut p = perfil(40.0);
    p.huella.ram_mb = 32_000;
    p.papeles.get_mut(&Papel::Codigo).unwrap().rank = 2;
    p.papeles.get_mut(&Papel::Charla).unwrap().apagado = true;
    let mut escalera = Escalera::new();
    escalera.insert(
        Papel::Codigo,
        vec![
            escalon("mellum-mejor", 1, false),
            escalon("mellum2.1", 2, true),
        ],
    );
    let mut ya = BTreeSet::new();
    assert!(nuevas_propuestas(&escalera, &p, &mut ya).is_empty());
}

#[test]
fn a_pedido_reinicia_y_lo_anota_como_pedido() {
    // El agente pide reiniciar el código: mismo camino que el vigía, anotado como pedido.
    let dir = tempfile::tempdir().unwrap();
    let p = perfil(40.0);
    let mut f = Falso::nuevo(p.clone());
    a_pedido(dir.path(), T, &Accion::Reiniciar(Papel::Codigo), &p, &mut f).unwrap();
    assert_eq!(f.llamadas, vec!["reiniciar:llm".to_string()]);
    let linea: serde_json::Value = serde_json::from_str(
        fs::read_to_string(dir.path().join("traje.log"))
            .unwrap()
            .trim(),
    )
    .unwrap();
    assert_eq!(linea["accion"], "reiniciar");
    assert_eq!(linea["papel"], "codigo");
    assert_eq!(linea["senal"], "a pedido");
}

#[test]
fn a_pedido_no_acepta_acciones_del_vigia_solo() {
    // Bajar de escalón, apagar o volver atrás los decide el vigía, no se piden de afuera.
    let dir = tempfile::tempdir().unwrap();
    let p = perfil(40.0);
    let mut f = Falso::nuevo(p.clone());
    assert!(a_pedido(dir.path(), T, &Accion::Apagar(Papel::Codigo), &p, &mut f).is_err());
    assert!(f.llamadas.is_empty());
    assert!(!dir.path().join("traje.log").exists());
}
