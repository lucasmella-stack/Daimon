use super::*;

fn solved(text: &str) -> (String, String, bool) {
    match find_calculation(text) {
        Some(Found::Solved {
            expresion,
            described,
            parcial,
        }) => (expresion, described.resultado, parcial),
        other => panic!("{text}: {other:?}"),
    }
}

fn answer(text: &str) -> String {
    answer_text(&find_calculation(text).expect(text)).expect(text)
}

#[test]
fn encuentra_la_cuenta_en_una_frase_y_la_resuelve() {
    for (text, expression, result) in [
        ("¿Cuánto es 23 por 7650?", "23*7650", "175.950"),
        ("¿Cuánto es 1.500,25 más 3,5?", "1500.25+3.5", "1.503,75"),
        ("calculá el 21 % de 84.000", "(21/100*84000)", "17.640"),
        (
            "¿Cuánto es 23 por 7650 menos el 9 %?",
            "(23*7650)*(1-9/100)",
            "160.114,5",
        ),
        ("cuánto da la raíz cuadrada de 144", "√(144)", "12"),
        ("¿Cuánto es 12 al cuadrado?", "12**2", "144"),
        ("cuanto es 100 dividido por 8", "100/8", "12,5"),
        // El punto con grupos de tres es de miles; si no, es decimal.
        ("¿Cuánto es 3.14159 * 2?", "3.14159 * 2", "6,28318"),
        // Con su signo adelante.
        ("¿Cuánto es -5 + 3?", "-5 + 3", "-2"),
    ] {
        assert_eq!(
            solved(text),
            (expression.to_string(), result.to_string(), false),
            "{text}"
        );
    }
}

#[test]
fn sin_pista_de_cuenta_o_sin_operacion_no_dispara() {
    for text in [
        "Tengo 3 gatos y 2 perros",
        "nos vemos a las 10 - 12 en la puerta",
        "¿Cuánto es 5?",
        "¿Cuánto es -5?",
        "el resultado del partido",
        "",
    ] {
        assert_eq!(find_calculation(text), None, "{text}");
    }
}

#[test]
fn una_fecha_o_un_telefono_no_son_cuentas() {
    for text in [
        "el resultado del 12/11",
        "¿cuánto es 12/11/2026?",
        "el resultado es 11-2345-6789",
    ] {
        assert_eq!(find_calculation(text), None, "{text}");
    }
    // Sin año y justo después de «cuánto es», sí es una cuenta.
    assert_eq!(solved("¿cuánto es 10/3?").0, "10/3");
    // Un día o un mes que no existen no hacen una fecha.
    assert_eq!(solved("el resultado de 40/2").1, "20");
}

#[test]
fn lo_que_queda_afuera_de_lo_resuelto_lo_marca_parcial() {
    assert!(solved("¿Cuánto es 100 más 50 menos el 10 %?").2);
    assert!(solved("¿cuánto es 10 + 5 y el doble de 3?").2);
    assert!(!solved("¿Cuánto es 100 más 50?").2);
    // El porcentaje de otra cosa no se aplica sobre lo anterior: se resuelve ese pedazo y el 100
    // queda afuera, así que es un dato y no la respuesta.
    assert_eq!(
        solved("¿Cuánto es 100 menos el 10 % de 50?"),
        ("(10/100*50)".to_string(), "5".to_string(), true)
    );
    // «15 % de 200 más 10 %»: el 200 ya es de otro porcentaje, así que no se toma de base del
    // segundo (antes el 15 % desaparecía). El «%» suelto queda afuera: es un dato.
    assert_eq!(
        solved("¿Cuánto es el 15 % de 200 más 10 %?"),
        ("(15/100*200)+10".to_string(), "40".to_string(), true)
    );
}

#[test]
fn una_cuenta_bien_escrita_que_no_se_puede_hacer_vuelve_con_su_error() {
    assert_eq!(
        find_calculation("¿Cuánto es 5 dividido 0?"),
        Some(Found::Failed {
            expresion: "5/0".to_string(),
            error: "no se puede dividir por cero".to_string(),
        })
    );
    assert_eq!(
        answer_text(&find_calculation("¿Cuánto es 5 dividido 0?").unwrap()),
        None
    );
}

#[test]
fn entre_varias_elige_la_mas_larga_y_a_igual_largo_la_primera() {
    assert_eq!(solved("calculá 1+1 y también 10*10*10").0, "10*10*10");
    assert_eq!(solved("calculá 2+3 y también 4*5").0, "2+3");
}

#[test]
fn la_respuesta_escrita_dice_el_numero_y_muestra_la_cuenta() {
    assert_eq!(
        answer("¿Cuánto es 23 por 7650?"),
        "Da 175.950.\n\n`23*7650 = 175.950`"
    );
    // Decimales que no terminan: primero a dos decimales, después el largo y la fracción.
    assert_eq!(
        answer("¿Cuánto es 10/3?"),
        "Da 3,33 (con más decimales, 3,3333333333). Como fracción, 10/3.\n\n`10/3 = 3,3333333333`"
    );
    // Chico: a dos decimales daría 0,00.
    assert_eq!(
        answer("¿Cuánto es 1/3000?"),
        "Da 0,0003333333. Está redondeado: los decimales siguen.\n\n`1/3000 = 0,0003333333`"
    );
    // Con funciones no es exacto.
    assert!(
        answer("cuánto da la raíz cuadrada de 2").starts_with("Da aproximadamente 1,4142135624.")
    );
    // Un número de veinte cifras se redondea exacto, sin pasar por un decimal de máquina.
    assert!(answer("dividí 250000.9472 al cubo").starts_with(
        "Da 15.625.177.600.672.891,73 (con más decimales, 15.625.177.600.672.891,729816322)."
    ));
}

#[test]
fn calcular_acepta_una_expresion_o_una_frase() {
    let direct = calculate("1.500,25 + 3,5").unwrap();
    assert_eq!(
        direct,
        Found::Solved {
            expresion: "1.500,25 + 3,5".to_string(),
            described: describe(&evaluate("1503.75").unwrap()),
            parcial: false,
        }
    );
    assert_eq!(
        serde_json::to_value(&direct).unwrap(),
        serde_json::json!({"expresion": "1.500,25 + 3,5", "resultado": "1.503,75", "exacto": true, "fraccion": "6015/4"})
    );
    assert!(matches!(
        calculate("¿Cuánto es 23 por 7650?"),
        Ok(Found::Solved { .. })
    ));
    assert!(calculate("hola, ¿cómo va?").unwrap_err().malformed);
    let partial =
        serde_json::to_value(calculate("¿Cuánto es 100 más 50 menos el 10 %?").unwrap()).unwrap();
    assert_eq!(partial["parcial"], true);
}

/// Los mismos mensajes, con lo que tiene que dar, que comprueba la calculadora de Python
/// (`services/host/tests/test_calculator.py`). Mientras vivan las dos, este archivo es el acuerdo.
/// Se armó comparando las dos sobre 118.102 mensajes (29/11/2026), sin ninguna diferencia.
#[test]
fn encuentra_y_contesta_lo_mismo_que_la_calculadora_de_python() {
    let mut checked = 0;
    for line in include_str!("paridad_frases.jsonl").lines() {
        let case: serde_json::Value = serde_json::from_str(line).expect(line);
        let message = case["mensaje"].as_str().expect(line);
        let found = find_calculation(message);
        let gives = serde_json::json!({
            "expresion_del_mensaje": to_expression(message),
            "cuenta": found,
            "respuesta": found.as_ref().and_then(answer_text),
        });
        assert_eq!(gives, case["da"], "{message}");
        checked += 1;
    }
    assert!(checked >= 900, "se leyeron {checked} mensajes");
}
