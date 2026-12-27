//! El equipo con las fuentes inyectadas: nvidia-smi que no responde no es lo mismo que una máquina
//! sin placa, y el vigía no recalibra una máquina que tenía placa cuando nvidia-smi falla.

use daimon_traje::equipo::{exigir_placa, vram_libre_con};

#[test]
fn nvidia_smi_que_no_responde_no_es_cero_mb_libres() {
    let caido = |_: &str, _: &[&str]| None;
    assert_eq!(
        vram_libre_con(caido),
        None,
        "nvidia-smi no respondió: no se puede decir que hay 0 MB libres"
    );
    let responde = |_: &str, _: &[&str]| Some("4096, 1024\n".to_string());
    assert_eq!(vram_libre_con(responde), Some(3072));
}

#[test]
fn vram_libre_es_total_menos_usada_no_memory_free() {
    // En la 1650, `memory.free` ya descuenta la reserva del driver (~380 MB): restarle además
    // el margen de 600 MB lo contaba dos veces y el código no entraba al lado de la charla
    // (Tarea 10, 15/12). El margen del diseño es sobre lo que se ve libre: total menos usada.
    let consultas = std::cell::RefCell::new(Vec::new());
    let correr = |_: &str, args: &[&str]| {
        consultas.borrow_mut().push(args.join(" "));
        Some("4096, 166\n".to_string())
    };
    assert_eq!(vram_libre_con(correr), Some(3930));
    assert!(
        consultas
            .borrow()
            .iter()
            .all(|c| !c.contains("memory.free")),
        "no tiene que usar memory.free: {:?}",
        consultas.borrow()
    );
}

#[test]
fn con_placa_guardada_y_nvidia_smi_caido_no_recalibra() {
    let error = exigir_placa(Some("RTX de prueba"), false)
        .expect_err("con placa guardada y nvidia-smi caído no se recalibra");
    assert_eq!(error, "nvidia-smi no responde, no recalibro");
    assert!(exigir_placa(Some("RTX de prueba"), true).is_ok());
    assert!(
        exigir_placa(None, false).is_ok(),
        "una máquina sin placa guardada no depende de nvidia-smi"
    );
}
