use super::*;

fn exact(num: i64, den: i64) -> Number {
    Number::Exact(BigRational::new(BigInt::from(num), BigInt::from(den)))
}

fn text(expression: &str) -> String {
    format_number(&evaluate(expression).expect(expression), 10)
}

fn error(expression: &str) -> String {
    evaluate(expression).expect_err(expression).message
}

#[test]
fn las_cuentas_son_exactas() {
    for (expression, expected) in [
        ("0.1 + 0.2", exact(3, 10)),
        ("2 ^ 10", exact(1024, 1)),
        ("(17 - 9) - 3", exact(5, 1)),
        ("7 // 2", exact(3, 1)),
        ("-7 // 2", exact(-4, 1)),
        ("7 % 3", exact(1, 1)),
        ("-7 % 3", exact(2, 1)),
        ("7 % -3", exact(-2, 1)),
        ("-3 * -3", exact(9, 1)),
        ("1 / 3 * 3", exact(1, 1)),
        ("sqrt(9/4)", exact(3, 2)),
        ("√(144)", exact(12, 1)),
        ("round(2.675, 2)", exact(268, 100)),
        ("round(-2.5)", exact(-3, 1)),
        ("max(3, 8, 5) - min(4, 2)", exact(6, 1)),
        ("abs(-12.5)", exact(25, 2)),
        ("-2 ** 2", exact(-4, 1)),
        ("2 ** 3 ** 2", exact(512, 1)),
        ("2 ** -2", exact(1, 4)),
        ("1_000 + 0x10", exact(1016, 1)),
        ("1. + .5", exact(3, 2)),
        ("1e3", exact(1000, 1)),
    ] {
        assert_eq!(evaluate(expression), Ok(expected), "{expression}");
    }
    assert_eq!(text("2 ** 64"), "18.446.744.073.709.551.616");
}

#[test]
fn las_funciones_que_no_pueden_ser_exactas_vuelven_en_decimales() {
    assert_eq!(text("sqrt(2)"), "1,4142135624");
    assert_eq!(text("log(8, 2)"), "3");
    assert_eq!(text("sin(pi / 2)"), "1");
    assert_eq!(text("ln(e)"), "1");
    assert_eq!(text("log10(1000)"), "3");
    assert!(matches!(evaluate("sqrt(2)"), Ok(Number::Float(_))));
    // Un decimal contagia la cuenta que sigue.
    assert!(matches!(evaluate("sqrt(2) * 2"), Ok(Number::Float(_))));
    assert_eq!(text("7.5 // sqrt(4.0001)"), "3");
}

#[test]
fn lo_que_no_es_una_cuenta_se_rechaza() {
    for expression in [
        "__import__('os').system('ls')",
        "().__class__",
        "open('/etc/passwd')",
        "x + 1",
        "[1, 2]",
        "lambda: 1",
        "'texto' * 3",
        "sqrt(x=4)",
        "2 if 1 else 3",
        "1, 2",
        "(1, 2)",
        "()",
        "2j",
        "(2)(3)",
        "sqrt9",
    ] {
        assert!(evaluate(expression).is_err(), "{expression}");
    }
}

#[test]
fn bien_escrito_pero_no_es_cuenta_no_es_lo_mismo_que_mal_escrito() {
    // En una frase, lo mal escrito se descarta en silencio y lo otro se le dice al modelo.
    for expression in ["1, 2", "(1, 2)", "()", "x + 1", "sqrt9", "(2)(3)", "2j"] {
        let err = evaluate(expression).expect_err(expression);
        assert!(!err.malformed, "{expression}");
        assert_eq!(err.message, "la expresión tiene algo que no es una cuenta");
    }
    for expression in [
        "2 +", "012", "1.5.2", "1..2", "2x", "1 2", "(1", "1)", "1 +\n2", "1__0", "1_", "2 $ 3",
        "f(,)",
    ] {
        let err = evaluate(expression).expect_err(expression);
        assert!(err.malformed, "{expression}");
        assert_eq!(err.message, "la cuenta no está bien escrita");
    }
    // Adentro de un paréntesis el salto de línea vale; y «00» es cero.
    assert_eq!(text("(1 +\n2)"), "3");
    assert_eq!(text("00 + 010.5"), "10,5");
}

#[test]
fn las_cuentas_imposibles_o_enormes_fallan_diciendo_por_que() {
    let muchos_unos = vec!["1"; 200].join("+");
    let larga = "1".repeat(401);
    for (expression, reason) in [
        ("1 / 0", "dividir por cero"),
        ("5 % 0", "dividir por cero"),
        ("5 // 0", "dividir por cero"),
        ("1 / (sin(0))", "dividir por cero"),
        ("9 ** 9 ** 9", "exponente"),
        ("10 ** 999 * 10 ** 999", "dígitos"),
        ("(-8) ** 0.5", "real"),
        ("sqrt(-1)", "negativo"),
        ("log(0)", "logaritmo"),
        ("log(8, 1)", "logaritmo"),
        ("0 ** -1", "cero"),
        ("1e999", "demasiado grande"),
        ("round(1, 10**9)", "redondear acepta"),
        ("round(1, 0.5)", "cantidad entera"),
        ("sqrt(1, 2)", "sqrt: pide 1 número, no 2"),
        ("min(1)", "min: pide al menos 2 números, no 1"),
        ("sqrt(101) ** 400", "demasiado grande"),
        (
            "sqrt(2) * 10 ** 400",
            "demasiado grande para seguir con decimales",
        ),
        (muchos_unos.as_str(), "larga"),
        (larga.as_str(), "caracteres"),
        ("", "ninguna"),
        ("   ", "ninguna"),
    ] {
        let message = error(expression);
        assert!(message.contains(reason), "{expression}: {message}");
    }
    // El error propio de una función no lleva su nombre adelante: ya dice qué pasó.
    assert_eq!(
        error("sqrt(-1)"),
        "no hay raíz cuadrada real de un número negativo"
    );
}

#[test]
fn el_tope_de_nodos_es_el_mismo_que_contaba_python() {
    // 1 de la raíz + 2 por operación + 1 por número: con 40 sumandos son 119 y con 41, 122.
    assert!(evaluate(&vec!["1"; 40].join("+")).is_ok());
    assert_eq!(
        error(&vec!["1"; 41].join("+")),
        "la cuenta es demasiado larga"
    );
}

#[test]
fn los_numeros_se_escriben_como_en_argentina() {
    for (value, written) in [
        (exact(1_234_567, 1), "1.234.567"),
        (exact(123_456_789, 100), "1.234.567,89"),
        (exact(-5, 2), "-2,5"),
        (exact(1, 3), "0,3333333333"),
        (exact(2, 3), "0,6666666667"),
        (exact(0, 1), "0"),
        (exact(-1, 100_000_000_000_000), "0"),
        (exact(999, 1), "999"),
        (exact(1000, 1), "1.000"),
        (Number::Float(2.0), "2"),
        (Number::Float(1.5e-11), "0"),
        (Number::Float(0.1 + 0.2), "0,3"),
        (Number::Float(-0.0), "0"),
    ] {
        assert_eq!(format_number(&value, 10), written);
    }
    assert_eq!(format_number(&exact(2345, 1000), 2), "2,35");
}

#[test]
fn el_resultado_dice_si_es_exacto_la_fraccion_y_si_quedo_redondeado() {
    let described =
        |expression: &str| serde_json::to_value(describe(&evaluate(expression).unwrap())).unwrap();
    assert_eq!(
        described("37 * 48"),
        serde_json::json!({"resultado": "1.776", "exacto": true})
    );
    assert_eq!(
        described("1 / 3"),
        serde_json::json!({"resultado": "0,3333333333", "exacto": true, "fraccion": "1/3", "redondeado": true})
    );
    // Un decimal que termina tiene fracción pero no está redondeado.
    assert_eq!(
        described("5 / 2"),
        serde_json::json!({"resultado": "2,5", "exacto": true, "fraccion": "5/2"})
    );
    // Con denominador grande no se muestra la fracción.
    assert_eq!(described("1 / 1001")["fraccion"], serde_json::Value::Null);
    assert_eq!(
        described("sqrt(2)"),
        serde_json::json!({"resultado": "1,4142135624", "exacto": false})
    );
    // La división entera es exacta (en Python salía «no exacta» por un entero suelto).
    assert_eq!(
        described("7 // 2"),
        serde_json::json!({"resultado": "3", "exacto": true})
    );
}

#[test]
fn un_decimal_en_el_medio_justo_se_redondea_al_par_como_hace_la_maquina() {
    // `sin(0)` pasa la cuenta a decimales; ahí el empate va al par (0,5 → 0; 1,5 → 2; 2,5 → 2).
    assert_eq!(evaluate("round(sin(0) + 0.5)"), Ok(Number::Float(0.0)));
    assert_eq!(evaluate("round(sin(0) + 1.5)"), Ok(Number::Float(2.0)));
    assert_eq!(evaluate("round(sin(0) + 2.5)"), Ok(Number::Float(2.0)));
    assert_eq!(evaluate("round(sin(0) - 2.5)"), Ok(Number::Float(-2.0)));
    assert_eq!(
        evaluate("round(sin(0) + 0.125, 2)"),
        Ok(Number::Float(0.12))
    );
    // Una fracción exacta, en cambio, va hacia afuera, como en la escuela.
    assert_eq!(evaluate("round(2.5)"), Ok(exact(3, 1)));
}

#[test]
fn la_fraccion_mas_cercana_es_la_que_da_python() {
    let pi = BigRational::new(
        BigInt::from(3_141_592_653_589_793u64),
        BigInt::from(10u64.pow(15)),
    );
    let closest = |max: u64| number::limit_denominator(&pi, &BigInt::from(max)).to_string();
    assert_eq!(closest(10), "22/7");
    assert_eq!(closest(100), "311/99");
    assert_eq!(closest(1000), "355/113");
    assert_eq!(closest(1_000_000), "3126535/995207");
}

#[test]
fn un_decimal_grande_se_escribe_entero_y_sin_ruido() {
    assert_eq!(
        format_number(&Number::Float(1e15), 10),
        "1.000.000.000.000.000"
    );
    assert_eq!(
        format_number(&Number::Float(1e20), 10),
        "100.000.000.000.000.000.000"
    );
    assert_eq!(
        format_number(&Number::Float(123_456_789_012_345_680_000.0), 10),
        "123.456.789.012.345.683.968"
    );
    assert_eq!(
        format_number(&Number::Float(2.5e15 + 0.5), 10),
        "2.500.000.000.000.000,5"
    );
}

#[test]
fn el_resto_y_la_division_entera_con_decimales_llevan_el_signo_del_divisor() {
    // `sin(0)` pasa la cuenta a decimales.
    assert_eq!(text("(sin(0) - 7.5) % 2"), "0,5");
    assert_eq!(text("(sin(0) - 7.5) // 2"), "-4");
    assert_eq!(text("(sin(0) + 7.5) % -2"), "-0,5");
    assert_eq!(text("(sin(0) + 7.5) // -2"), "-4");
    assert_eq!(text("(sin(0) + 8) % 2"), "0");
}

#[test]
fn redondear_a_decenas_y_escribir_negativos() {
    assert_eq!(evaluate("round(1234, -2)"), Ok(exact(1200, 1)));
    assert_eq!(evaluate("round(1250, -2)"), Ok(exact(1300, 1)));
    assert_eq!(
        format_number(&Number::Float(-0.300_000_000_000_000_04), 10),
        "-0,3"
    );
    let described = serde_json::to_value(describe(&evaluate("-1 / 3").unwrap())).unwrap();
    assert_eq!(
        described,
        serde_json::json!({"resultado": "-0,3333333333", "exacto": true, "fraccion": "-1/3", "redondeado": true})
    );
}

#[test]
fn una_tupla_larga_tambien_cuenta_sus_nodos() {
    // Python cuenta la raíz, la tupla, su contexto y cada elemento: con 117 números son 120
    // nodos (entra, y dice que no es una cuenta) y con 118 son 121 (demasiado larga).
    let not_a_calculation = "la expresión tiene algo que no es una cuenta";
    assert_eq!(error(&vec!["1"; 117].join(", ")), not_a_calculation);
    assert_eq!(
        error(&vec!["1"; 118].join(", ")),
        "la cuenta es demasiado larga"
    );
    assert_eq!(error("1, 2"), not_a_calculation);
    assert_eq!(error("()"), not_a_calculation);
}

#[test]
fn los_parentesis_y_los_signos_muy_anidados_no_tiran_el_proceso() {
    // 400 caracteres es el tope: 199 pares de paréntesis o 399 signos entran en la pila.
    let nested = format!("{}1{}", "(".repeat(199), ")".repeat(199));
    assert_eq!(text(&nested), "1");
    let signs = format!("{}1", "-".repeat(399));
    assert_eq!(error(&signs), "la cuenta es demasiado larga");
    let calls = format!("{}2{}", "abs(".repeat(79), ")".repeat(79));
    assert!(evaluate(&calls).is_err());
}

/// Las mismas cuentas, con lo que tiene que dar, que comprueba la calculadora de Python
/// (`services/host/tests/test_calculator.py`). Mientras vivan las dos, este archivo es el acuerdo:
/// si una cambia de respuesta, falla acá o allá.
#[test]
fn da_lo_mismo_que_la_calculadora_de_python() {
    let cases = include_str!("paridad.jsonl");
    let mut checked = 0;
    for line in cases.lines() {
        let case: serde_json::Value = serde_json::from_str(line).expect(line);
        let expression = case["cuenta"].as_str().expect(line);
        let answer = match evaluate(expression) {
            Ok(value) => serde_json::to_value(describe(&value)).unwrap(),
            Err(err) => serde_json::json!({ "error": err.message, "mal": err.malformed }),
        };
        assert_eq!(answer, case["da"], "{expression}");
        checked += 1;
    }
    assert!(checked >= 500, "se leyeron {checked} cuentas");
}
