//! Las herramientas deterministas por HTTP: lo que el host de Python le pregunta a host-rs.

use axum::http::StatusCode;
use serde_json::{Value, json};

use super::{send, test_state};

const MIDNIGHT_UTC: &str = "2026-11-28T00:30:00Z";

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn una_pregunta_por_la_hora_vuelve_con_el_reloj_de_la_casa() {
    let body = json!({ "text": "¿Qué día es hoy?", "tz": "Europe/Madrid", "now": MIDNIGHT_UTC });
    let (status, resp) = send(test_state(), "POST", "/v1/tools/detect", Some(body)).await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(resp["tool"], "reloj");
    assert_eq!(resp["result"]["hoy"], "sábado 28 de noviembre de 2026");
    assert_eq!(resp["result"]["hora"], "01:30");
    assert_eq!(resp["result"]["zona"], "Europe/Madrid");
    let said = resp["say"].as_str().unwrap();
    assert!(said.contains("hoy es sábado 28 de noviembre de 2026 y son las 01:30"));
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn lo_que_no_pregunta_por_el_ahora_vuelve_sin_herramienta() {
    let body = json!({ "text": "¿Qué hora es la reunión?", "tz": "Europe/Madrid" });
    let (status, resp) = send(test_state(), "POST", "/v1/tools/detect", Some(body)).await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(
        resp,
        json!({ "tool": null, "tools": ["calcular", "reloj"] })
    );
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn una_cuenta_vuelve_resuelta_con_su_respuesta_escrita() {
    let body = json!({"text": "¿Cuánto es 23 por 7.650?", "tz": "America/Argentina/Buenos_Aires"});
    let (status, resp) = send(test_state(), "POST", "/v1/tools/detect", Some(body)).await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(
        resp,
        json!({
            "tool": "calcular",
            "result": {"expresion": "23*7650", "resultado": "175.950", "exacto": true},
            "say": "",
            "answer": "Da 175.950.\n\n`23*7650 = 175.950`",
            "tools": ["calcular", "reloj"],
        })
    );
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn una_cuenta_leida_a_medias_o_que_no_se_puede_hacer_vuelve_sin_respuesta_escrita() {
    // Queda cuenta afuera de lo resuelto: es un dato para el modelo, no la respuesta.
    let body = json!({"text": "¿Cuánto es 100 más 50 menos el 10 %?"});
    let (_, resp) = send(test_state(), "POST", "/v1/tools/detect", Some(body)).await;
    assert_eq!(resp["tool"], "calcular");
    assert_eq!(resp["result"]["parcial"], true);
    assert!(resp.get("answer").is_none(), "{resp}");

    let body = json!({"text": "¿Cuánto es 5 dividido 0?"});
    let (_, resp) = send(test_state(), "POST", "/v1/tools/detect", Some(body)).await;
    assert_eq!(
        resp,
        json!({
            "tool": "calcular",
            "result": {"expresion": "5/0", "error": "no se puede dividir por cero"},
            "say": "",
            "tools": ["calcular", "reloj"],
        })
    );
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn la_calculadora_va_antes_que_el_reloj_y_el_reloj_sigue_respondiendo_lo_suyo() {
    // Pide una cuenta y nombra el ahora: es una cuenta.
    let body = json!({"text": "¿Qué hora es? Y además, ¿cuánto es 3 por 8?"});
    let (_, resp) = send(test_state(), "POST", "/v1/tools/detect", Some(body)).await;
    assert_eq!(resp["tool"], "calcular");
    assert_eq!(resp["result"]["resultado"], "24");
    // Una fecha con barra no es una cuenta: contesta el reloj, sin respuesta escrita de cuenta.
    let body = json!({"text": "¿Qué día es hoy? ¿Es 12/11/2026?"});
    let (_, resp) = send(test_state(), "POST", "/v1/tools/detect", Some(body)).await;
    assert_eq!(resp["tool"], "reloj");
    assert!(resp.get("answer").is_none(), "{resp}");
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn sin_zona_ni_instante_usa_utc_y_el_reloj_del_sistema() {
    let antes = daimon_tools::Timestamp::now();
    let body = json!({ "text": "que hora es" });
    let (status, resp) = send(test_state(), "POST", "/v1/tools/detect", Some(body)).await;
    let despues = daimon_tools::Timestamp::now();
    assert_eq!(status, StatusCode::OK);
    assert_eq!(resp["result"]["zona"], "UTC");
    // La fecha es la de ahora en UTC (la de antes o la de después del pedido, si justo cambió el día).
    let dia = |instante: daimon_tools::Timestamp| instante.to_string()[..10].to_string();
    let fecha = resp["result"]["fecha_iso"].as_str().unwrap().to_string();
    assert!(
        fecha == dia(antes) || fecha == dia(despues),
        "fecha {fecha}"
    );
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn una_zona_que_no_existe_queda_en_utc_y_lo_dice() {
    let body =
        json!({ "text": "que hora es", "tz": "Marte/Olympus", "now": "2026-11-28T12:00:00Z" });
    let (status, resp) = send(test_state(), "POST", "/v1/tools/detect", Some(body)).await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(resp["result"]["zona"], "UTC");
    assert_eq!(resp["result"]["hora"], "12:00");
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn un_pedido_sin_mensaje_se_rechaza() {
    let (status, _) = send(
        test_state(),
        "POST",
        "/v1/tools/detect",
        Some(json!({ "tz": "UTC" })),
    )
    .await;
    assert_eq!(status, StatusCode::UNPROCESSABLE_ENTITY);
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn un_instante_mal_escrito_se_rechaza_en_vez_de_usar_otra_hora() {
    let body = json!({ "text": "que hora es", "now": "ayer a la tarde" });
    let (status, _) = send(test_state(), "POST", "/v1/tools/detect", Some(body)).await;
    assert_eq!(status, StatusCode::BAD_REQUEST);
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn el_reloj_se_puede_correr_por_nombre_y_una_que_no_existe_da_404() {
    let body = json!({ "tz": "Europe/Madrid", "now": MIDNIGHT_UTC });
    let (status, resp) = send(test_state(), "POST", "/v1/tools/native/reloj", Some(body)).await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(resp["result"]["fecha_iso"], "2026-11-28");

    let (status, resp) = send(
        test_state(),
        "POST",
        "/v1/tools/native/calcular",
        Some(json!({})),
    )
    .await;
    assert_eq!(status, StatusCode::NOT_FOUND);
    assert_eq!(resp, Value::Null);
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn con_clave_configurada_las_herramientas_piden_la_clave() {
    let mut state = test_state();
    state.api_key = Some("secreta".to_string());
    let body = json!({ "text": "que hora es" });
    let (status, _) = send(state.clone(), "POST", "/v1/tools/detect", Some(body)).await;
    assert_eq!(status, StatusCode::UNAUTHORIZED);
    let (status, _) = send(state, "POST", "/v1/tools/native/reloj", Some(json!({}))).await;
    assert_eq!(status, StatusCode::UNAUTHORIZED);
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn un_enunciado_vuelve_con_una_sola_unidad_y_los_numeros_en_punto_decimal() {
    let body = json!({"text": "Pago 18.000 de internet por mes. ¿Cuánto pago en 2 años?"});
    let (status, resp) = send(test_state(), "POST", "/v1/tools/statement", Some(body)).await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(
        resp,
        json!({
            "text": "Pago 18000 de internet por mes. ¿Cuánto pago en 24 meses?",
            "notes": ["2 años = 24 meses"],
        })
    );
    // Sin nada que convertir vuelve el mismo enunciado, sólo con los números limpios.
    let body = json!({"text": "Compré 37 cajas a 1.849,50 pesos cada una. ¿Cuánto gasté?"});
    let (_, resp) = send(test_state(), "POST", "/v1/tools/statement", Some(body)).await;
    assert_eq!(
        resp,
        json!({"text": "Compré 37 cajas a 1849.50 pesos cada una. ¿Cuánto gasté?"})
    );
    // Lo que hay que convertir después y lo que arma el host solo.
    let body = json!({"text": "Una pileta de 40.000 litros se llena a 500 litros por hora. ¿Cuántos días tarda?"});
    let (_, resp) = send(test_state(), "POST", "/v1/tools/statement", Some(body)).await;
    assert_eq!(
        resp["result"],
        json!({"op": "/", "by": "24", "from": "horas", "to": "días"})
    );
    let body = json!({"text": "Una película dura 135 minutos. ¿Cuántas horas dura?"});
    let (_, resp) = send(test_state(), "POST", "/v1/tools/statement", Some(body)).await;
    assert_eq!(resp["direct"], "135/60");
}
