use super::*;

fn becomes(text: &str) -> (String, Vec<String>) {
    let normalized = normalize(text);
    assert_eq!(normalized.result, None, "{text}");
    assert_eq!(normalized.direct, None, "{text}");
    (normalized.text, normalized.notes)
}

fn untouched(text: &str) {
    assert_eq!(
        normalize(text),
        Normalized {
            text: text.to_string(),
            notes: Vec::new(),
            result: None,
            direct: None,
        },
        "{text}"
    );
}

#[test]
fn con_una_tasa_la_duracion_pasa_a_la_unidad_de_la_tasa() {
    for (text, out, note) in [
        (
            "Duermo 7 horas por día. ¿Cuántas horas duermo en 3 semanas?",
            "Duermo 7 horas por día. ¿Cuántas horas duermo en 21 días?",
            "3 semanas = 21 días",
        ),
        (
            "Pago 18000 de internet por mes. ¿Cuánto pago en 2 años?",
            "Pago 18000 de internet por mes. ¿Cuánto pago en 24 meses?",
            "2 años = 24 meses",
        ),
        (
            "Un grifo pierde 3 litros por hora. ¿Cuántos litros pierde en 2 días?",
            "Un grifo pierde 3 litros por hora. ¿Cuántos litros pierde en 48 horas?",
            "2 días = 48 horas",
        ),
        // La tasa dicha con un adjetivo.
        (
            "El gimnasio me sale 12000 mensuales. ¿Cuánto gasto en 2 años?",
            "El gimnasio me sale 12000 mensuales. ¿Cuánto gasto en 24 meses?",
            "2 años = 24 meses",
        ),
        // «Cada 8 horas» hace de tasa.
        (
            "Tomo 1 pastilla cada 8 horas durante 5 días. ¿Cuántas pastillas tomo?",
            "Tomo 1 pastilla cada 8 horas durante 120 horas. ¿Cuántas pastillas tomo?",
            "5 días = 120 horas",
        ),
        // El precio «el kilo» también: en peso, volumen y largo va en los dos sentidos.
        (
            "Un paquete de 500 g cuesta 2400. ¿Cuánto cuesta el kilo?",
            "Un paquete de 0.5 kilos cuesta 2400. ¿Cuánto cuesta el kilo?",
            "500 g = 0,5 kilos",
        ),
        (
            "Compré 250 g de queso a 16000 el kilo. ¿Cuánto pagué?",
            "Compré 0.25 kilos de queso a 16000 el kilo. ¿Cuánto pagué?",
            "250 g = 0,25 kilos",
        ),
    ] {
        assert_eq!(
            becomes(text),
            (out.to_string(), vec![note.to_string()]),
            "{text}"
        );
    }
}

#[test]
fn lo_dicho_en_palabras_pasa_a_cifras() {
    assert_eq!(
        becomes("Cobro 5500 la hora y trabajé 3 horas y media. ¿Cuánto cobro?").0,
        "Cobro 5500 la hora y trabajé 3.5 horas. ¿Cuánto cobro?"
    );
    assert_eq!(
        becomes("Si ahorro 45000 por mes, ¿cuánto junto en un año y medio?"),
        (
            "Si ahorro 45000 por mes, ¿cuánto junto en 18 meses?".to_string(),
            vec!["1,5 años = 18 meses".to_string()]
        )
    );
    assert_eq!(
        becomes("Medio kilo de helado sale 7000. ¿Cuánto sale el kilo?").0,
        "0.5 kilos de helado sale 7000. ¿Cuánto sale el kilo?"
    );
    assert_eq!(
        becomes("Una canilla gotea 2 litros por hora. ¿Cuántos litros pierde en una semana?").0,
        "Una canilla gotea 2 litros por hora. ¿Cuántos litros pierde en 168 horas?"
    );
    // «Un día» suelto no es una cantidad.
    untouched("Un día fui al cine y gasté 5000 en 2 entradas. ¿Cuánto salió cada una?");
}

#[test]
fn lo_mas_fino_pasa_a_la_unidad_que_pide_la_pregunta() {
    assert_eq!(
        becomes("Un curso dura 12 semanas con 2 clases por semana de 90 minutos. ¿Cuántas horas son en total?"),
        (
            "Un curso dura 12 semanas con 2 clases por semana de 1.5 horas. ¿Cuántas horas son en total?".to_string(),
            vec!["90 minutos = 1,5 horas".to_string()]
        )
    );
    assert_eq!(
        becomes("Una serie tiene 8 capítulos de 45 minutos. ¿Cuántas horas dura en total?").0,
        "Una serie tiene 8 capítulos de 0.75 horas. ¿Cuántas horas dura en total?"
    );
}

#[test]
fn sin_tasa_ni_unidad_pedida_todo_va_a_la_unidad_mas_chica() {
    assert_eq!(
        becomes("Tengo una soga de 3 metros y corto pedazos de 25 cm. ¿Cuántos pedazos saco?"),
        (
            "Tengo una soga de 300 cm y corto pedazos de 25 cm. ¿Cuántos pedazos saco?".to_string(),
            vec!["3 metros = 300 cm".to_string()]
        )
    );
    assert_eq!(
        becomes("Tengo 2 horas y cada ejercicio me lleva 15 minutos. ¿Cuántos ejercicios hago?").0,
        "Tengo 120 minutos y cada ejercicio me lleva 15 minutos. ¿Cuántos ejercicios hago?"
    );
}

#[test]
fn si_lo_pedido_esta_en_otra_unidad_que_la_tasa_se_convierte_el_resultado() {
    let conversion = |op, by: &str, from: &str, to: &str| {
        Some(ResultConversion {
            op,
            by: by.to_string(),
            from: from.to_string(),
            to: to.to_string(),
        })
    };
    // El período de la tasa, cuando no hay ninguna cantidad suelta de tiempo.
    let pool = normalize(
        "Una pileta de 40000 litros se llena a 500 litros por hora. ¿Cuántos días tarda?",
    );
    assert_eq!(
        pool.text,
        "Una pileta de 40000 litros se llena a 500 litros por hora. ¿Cuántas horas tarda?"
    );
    assert_eq!(pool.result, conversion("/", "24", "horas", "días"));
    assert_eq!(pool.notes, ["la cuenta sale en horas y se pasa a días"]);
    // Lo que la tasa mide: se pregunta en esa unidad, así no hay decimales que no terminan.
    let walk = normalize("Camino 40 minutos por día. ¿Cuántas horas camino en 3 semanas?");
    assert_eq!(
        walk.text,
        "Camino 40 minutos por día. ¿Cuántos minutos camino en 21 días?"
    );
    assert_eq!(walk.result, conversion("/", "60", "minutos", "horas"));
    let dog = normalize("Mi perro come 300 g por día. ¿Cuántos kilos come en 30 días?");
    assert_eq!(
        dog.text,
        "Mi perro come 300 g por día. ¿Cuántos g come en 30 días?"
    );
    assert_eq!(dog.result, conversion("/", "1000", "g", "kilos"));
    // Con algo en el medio («300 g de alimento por día») la cantidad se lee suelta y pasa ella a
    // lo pedido: da lo mismo y también es exacto.
    assert_eq!(
        becomes("Mi perro come 300 g de alimento por día. ¿Cuántos kilos come en 30 días?").0,
        "Mi perro come 0.3 kilos de alimento por día. ¿Cuántos kilos come en 30 días?"
    );
    // Hacia una unidad más chica se multiplica.
    let swim = normalize("Camino 5 km por día. ¿Cuántos metros camino en 7 días?");
    assert_eq!(swim.result, conversion("*", "1000", "km", "metros"));
    assert_eq!(swim.result.unwrap().factor(), Some(1000.0));
}

#[test]
fn una_pregunta_que_solo_pide_pasar_de_unidad_la_arma_el_host() {
    for (text, direct) in [
        (
            "Una película dura 135 minutos. ¿Cuántas horas dura?",
            "135/60",
        ),
        ("¿Cuántos minutos son 3 horas y media?", "3.5*60"),
        ("¿Cuántos gramos son 2.5 kilos?", "2.5*1000"),
        ("¿Cuántos días son 3 semanas?", "3*7"),
    ] {
        let normalized = normalize(text);
        assert_eq!(normalized.direct.as_deref(), Some(direct), "{text}");
        assert!(normalized.notes.is_empty() && normalized.result.is_none());
    }
    // Con otro número en juego ya no es sólo pasar de unidad.
    assert_eq!(
        normalize("Una serie tiene 8 capítulos de 45 minutos. ¿Cuántas horas dura en total?")
            .direct,
        None
    );
    // De meses a días no hay equivalencia exacta: no se arma nada.
    untouched("¿Cuántos días son 2 meses?");
}

#[test]
fn lo_que_no_hay_que_tocar_queda_igual() {
    for text in [
        "Compré 37 cajas a 1849 pesos cada una. ¿Cuánto gasté?",
        // La misma unidad en todos lados.
        "Manejé 3 horas a 90 km por hora. ¿Cuántos km hice?",
        "Alquilo a 300000 por mes. ¿Cuánto pago en 18 meses?",
        "Un auto gasta 8 litros cada 100 km. ¿Cuántos litros gasta en 450 km?",
        // Dos tasas: cada cantidad ya va con la suya.
        "Trabajo 8 horas por día, 5 días por semana. ¿Cuántas horas trabajo en 4 semanas?",
        // Lo más grueso que lo pedido es una duración que multiplica otra cosa.
        "Trabajo de lunes a viernes 8 horas. ¿Cuántas horas trabajo en 4 semanas?",
        // Semanas de trabajo: no son de 7 días.
        "Trabajo 9 horas por día de lunes a sábado. ¿Cuánto trabajo en 2 semanas?",
        // Otra cantidad suelta de tiempo: esas semanas no multiplican a «la hora».
        "Trabajo 8 horas y me pagan 5000 la hora. ¿Cuánto cobro en 4 semanas?",
        // Con una tasa de tiempo, lo más fino que ella mide otra cosa (acá, cuánto dura cada clase).
        "Doy 2 clases por día de 6 horas. ¿Cuánto trabajo?",
        // Un mes no tiene una cantidad fija de días.
        "Junto 1500 por día. ¿Cuánto tengo en 6 meses?",
        "Tengo 90 minutos y cada ejercicio me lleva 12. ¿Cuántos ejercicios enteros hago?",
        "abrí el puerto 8080",
        "",
    ] {
        untouched(text);
    }
}

#[test]
fn una_conversion_que_no_se_escribe_exacta_no_se_hace() {
    // 40 minutos son 0,666… horas: se deja como está.
    untouched("Una clase dura 40 minutos y otra 50 minutos. ¿Cuántas horas duran?");
    // 45 sí se escribe exacta.
    assert_eq!(
        becomes("Una clase dura 45 minutos y otra 90 minutos. ¿Cuántas horas duran?").0,
        "Una clase dura 0.75 horas y otra 1.5 horas. ¿Cuántas horas duran?"
    );
}

#[test]
fn la_pregunta_concuerda_despues_de_cambiarle_la_unidad() {
    assert!(
        normalize("Lleno 2 baldes por hora. ¿Cuántos días tardo?")
            .text
            .ends_with("¿Cuántas horas tardo?")
    );
    assert!(
        normalize("Pago 100 por semana. ¿Cuántas quincenas son?")
            .text
            .ends_with("¿Cuántas semanas son?")
    );
    assert!(
        normalize("Hago 3 km por hora. ¿Cuántos minutos tardo?")
            .text
            .ends_with("¿Cuántas horas tardo?")
    );
}

#[test]
fn dos_pagos_con_periodos_distintos_pasan_al_que_pide_la_pregunta() {
    for (text, out, notes) in [
        (
            "Pago 40000 de expensas por mes y 25000 de luz por bimestre. ¿Cuánto pago por año entre las dos?",
            "Pago 480000 de expensas por año y 150000 de luz por año. ¿Cuánto pago por año en total?",
            vec![
                "40.000 por mes = 480.000 por año",
                "25.000 por bimestre = 150.000 por año",
            ],
        ),
        (
            "Pago 12000 mensuales de internet y 90000 anuales de seguro. ¿Cuánto es por año?",
            "Pago 144000 por año de internet y 90000 anuales de seguro. ¿Cuánto es por año?",
            vec!["12.000 por mes = 144.000 por año"],
        ),
        // Lo que pide es una duración: las tasas van a esa unidad.
        (
            "Gasto 5000 por mes en el gimnasio y 18000 por trimestre en el club. ¿Cuánto gasto en 2 años?",
            "Gasto 60000 por año en el gimnasio y 72000 por año en el club. ¿Cuánto gasto en 2 años?",
            vec![
                "5.000 por mes = 60.000 por año",
                "18.000 por trimestre = 72.000 por año",
            ],
        ),
        // Sin período pedido: al más chico.
        (
            "El plan A cuesta 9000 por mes y el plan B 24000 por trimestre. ¿Cuál es más barato?",
            "El plan A cuesta 9000 por mes y el plan B 8000 por mes. ¿Cuál es más barato?",
            vec!["24.000 por trimestre = 8.000 por mes"],
        ),
        // … y si con el más chico no da exacto, al más grande.
        (
            "El plan A cuesta 9000 por mes y el plan B 25000 por trimestre. ¿Cuál es más barato?",
            "El plan A cuesta 27000 por trimestre y el plan B 25000 por trimestre. ¿Cuál es más barato?",
            vec!["9.000 por mes = 27.000 por trimestre"],
        ),
        (
            "Gano 3000 por día y gasto 14000 por semana. ¿Cuánto me queda por semana?",
            "Gano 21000 por semana y gasto 14000 por semana. ¿Cuánto me queda por semana?",
            vec!["3.000 por día = 21.000 por semana"],
        ),
    ] {
        let (got, got_notes) = becomes(text);
        assert_eq!(got, out, "{text}");
        assert_eq!(got_notes, notes, "{text}");
    }
}

#[test]
fn dos_tasas_que_no_son_dos_pagos_quedan_igual() {
    for text in [
        // Se multiplican entre sí: no son la misma cosa medida en dos períodos.
        "Trabajo 8 horas por día, 5 días por semana. ¿Cuántas horas trabajo por semana?",
        // Semanas y meses no tienen una equivalencia exacta.
        "Pago 8000 por semana de transporte y 30000 por mes de internet. ¿Cuánto pago en total?",
        // No da exacto en lo que pide la pregunta.
        "Pago 10000 por trimestre y 500 por año. ¿Cuánto pago por mes?",
        // El número no es de la tasa.
        "Tengo 3 hijos y pago por mes 20000 de colegio y por año 50000 de matrícula. ¿Cuánto pago por año?",
        // Una sola tasa con número.
        "Pago 250000 por mes de alquiler. ¿Cuánto pago por año?",
        "Un remedio de 900 se toma cada 8 horas y otro de 500 por día. ¿Cuánto gasto por semana?",
    ] {
        untouched(text);
    }
}

#[test]
fn entre_las_dos_en_la_pregunta_es_el_total_salvo_que_se_reparta() {
    for (text, out) in [
        (
            "Juan puso 3000 y Ana 5000. ¿Cuánto juntaron entre los dos?",
            "Juan puso 3000 y Ana 5000. ¿Cuánto juntaron en total?",
        ),
        (
            "Tres amigos gastaron 100, 200 y 300. ¿Cuánto gastaron entre todos?",
            "Tres amigos gastaron 100, 200 y 300. ¿Cuánto gastaron en total?",
        ),
    ] {
        assert_eq!(becomes(text).0, out, "{text}");
    }
    for text in [
        // Acá sí es un reparto.
        "La cena salió 9000 y la pagamos entre los tres. ¿Cuánto puso cada uno entre los tres?",
        "Hay 12 caramelos. ¿Cuántos le tocan a cada uno si se reparten entre los 4?",
        "¿Cuánto es 9000 dividido entre los tres?",
        // Fuera de la pregunta no se toca: ese «tres» puede hacer falta.
        "Gastamos 9000 entre los tres. ¿Cuánto es el 10 %?",
    ] {
        untouched(text);
    }
}
