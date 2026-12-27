//! Registry, trie, córtex bayesiano y cre-allucination — todo lo que decide
//! QUÉ spore atiende un pedido, sin un modelo vivo detrás.

use axum::http::StatusCode;
use serde_json::{Value, json};

use super::{send, test_state};

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn registry_lists_the_bundled_spores() {
    let (status, body) = send(test_state(), "GET", "/v1/spores/registry", None).await;
    assert_eq!(status, StatusCode::OK);
    let names: Vec<&str> = body
        .as_array()
        .unwrap()
        .iter()
        .map(|s| s["name"].as_str().unwrap())
        .collect();
    // The bank grows over time (knowledge spores were added later), so assert the
    // original procedural spores are present rather than pinning an exact count.
    assert!(
        names.len() >= 3,
        "expected the bundled spores, got {names:?}"
    );
    assert!(names.contains(&"git"));
    assert!(names.contains(&"react-component"));
    assert!(names.contains(&"rust-tooling"));
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn reload_reports_the_valid_spore_count() {
    let (status, body) = send(test_state(), "POST", "/v1/spores/reload", None).await;
    assert_eq!(status, StatusCode::OK);
    // Every bundled spore.toml must parse: the count matches the registry and no
    // spore errors out. Pinning the exact number would rot as the bank grows.
    assert!(body["spores"].as_u64().unwrap() >= 3);
    assert_eq!(body["errors"], 0);
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn route_resolves_a_keyword_hit_without_the_model() {
    // "clippy"/"rust" are rust-tooling keywords -> resolves by keyword, the
    // unreachable model is never called.
    let body = json!({ "input": "corré clippy y los tests de rust" });
    let (status, resp) = send(test_state(), "POST", "/v1/route", Some(body)).await;
    assert_eq!(status, StatusCode::OK);
    assert!(
        resp.to_string().contains("rust-tooling"),
        "expected rust-tooling, got {resp}"
    );
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn bayes_route_keyword_win_is_confident_and_does_not_escalate() {
    let body = json!({ "input": "corré clippy y los tests de rust" });
    let (status, resp) = send(test_state(), "POST", "/v1/route/bayes", Some(body)).await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(resp["outcome"], "resolved");
    assert_eq!(resp["spore"], "rust-tooling");
    assert_eq!(resp["escalation"]["recommended"], false);
    assert_eq!(resp["escalation"]["reason"], "confident");
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn confirm_observes_and_reports_the_count() {
    let body = json!({
        "confirmations": [
            { "node_path": "code", "correct_index": 0, "model_pred": 0 }
        ]
    });
    let (status, resp) = send(test_state(), "POST", "/v1/route/confirm", Some(body)).await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(resp["observed"], 1);
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn confirm_teaches_the_cortex_the_models_accuracy() {
    // El lado virtuoso del lazo: un pick errado del modelo tiene que BAJAR la
    // accuracy medida. Si el confirm no propagara `model_pred`, la matriz de
    // confusión quedaría congelada y el córtex nunca aprendería.
    let state = test_state();
    let good = json!({
        "confirmations": [{ "node_path": "code", "correct_index": 0, "model_pred": 0 }]
    });
    let (_, resp) = send(state.clone(), "POST", "/v1/route/confirm", Some(good)).await;
    let after_hit = resp["model_accuracy"].as_f64().unwrap();

    let bad = json!({
        "confirmations": [
            { "node_path": "code", "correct_index": 1, "model_pred": 0 },
            { "node_path": "code", "correct_index": 1, "model_pred": 0 }
        ]
    });
    let (status, resp) = send(state, "POST", "/v1/route/confirm", Some(bad)).await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(resp["observed"], 2);
    let after_misses = resp["model_accuracy"].as_f64().unwrap();
    assert!(
        after_misses < after_hit,
        "dos picks errados tienen que bajar la accuracy: {after_hit} -> {after_misses}"
    );
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn confirm_rechaza_indices_fuera_de_la_rama_binaria() {
    let body = json!({"confirmations": [
        {"node_path": "code", "correct_index": 7},
        {"node_path": "code", "correct_index": 0, "model_pred": 7}
    ]});
    let (status, resp) = send(test_state(), "POST", "/v1/route/confirm", Some(body)).await;
    assert_eq!(
        status,
        StatusCode::UNPROCESSABLE_ENTITY,
        "índices fuera de 0/1 aceptados: {resp}"
    );
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn confirm_no_muta_el_lote_cuando_un_indice_es_invalido() {
    // El lote se valida entero ANTES de tocar el córtex: una confirmación
    // válida seguida de una inválida no debe dejar rastro en el prior.
    let state = test_state();
    let before = state.cortex.read().unwrap().snapshot().prior("code").p_a();
    let body = json!({"confirmations": [
        {"node_path": "code", "correct_index": 0},
        {"node_path": "code", "correct_index": 7}
    ]});
    let (status, resp) = send(state.clone(), "POST", "/v1/route/confirm", Some(body)).await;
    assert_eq!(
        status,
        StatusCode::UNPROCESSABLE_ENTITY,
        "índice inválido aceptado: {resp}"
    );
    let after = state.cortex.read().unwrap().snapshot().prior("code").p_a();
    assert_eq!(
        before, after,
        "el córtex mutó con un lote que debía rechazarse entero"
    );
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn confirm_rechaza_un_model_pred_fuera_de_la_rama_binaria() {
    // `correct_index` es válido, pero un `model_pred` fuera de 0/1 se descarta
    // en silencio y aun así se cuenta como observado. Debe ser 422.
    let body = json!({"confirmations": [
        {"node_path": "code", "correct_index": 0, "model_pred": 7}
    ]});
    let (status, resp) = send(test_state(), "POST", "/v1/route/confirm", Some(body)).await;
    assert_eq!(
        status,
        StatusCode::UNPROCESSABLE_ENTITY,
        "model_pred fuera de 0/1 aceptado: {resp}"
    );
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn spore_select_injects_the_matching_domain() {
    let body = json!({ "input": "create a venv and pip install a package with uv pyproject" });
    let (status, resp) = send(test_state(), "POST", "/v1/spore/select", Some(body)).await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(resp["action"], "inject");
    assert_eq!(resp["domain"], "uv");
    assert_eq!(resp["candidates"], 19);
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn spore_select_abstains_off_domain() {
    // Nothing in the roster matches -> the honest "I don't know".
    let body = json!({ "input": "what time is it in Tokyo right now" });
    let (status, resp) = send(test_state(), "POST", "/v1/spore/select", Some(body)).await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(resp["action"], "abstain");
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn spore_select_reports_the_roster_index_for_confirm() {
    // The index is the handle `/v1/spore/confirm` takes; "uv" is roster slot 0.
    let body = json!({ "input": "create a venv and pip install a package with uv pyproject" });
    let (status, resp) = send(test_state(), "POST", "/v1/spore/select", Some(body)).await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(resp["spore_index"], 0);

    // An abstain has no spore to confirm, so the index must be absent.
    let body = json!({ "input": "what time is it in Tokyo right now" });
    let (_, resp) = send(test_state(), "POST", "/v1/spore/select", Some(body)).await;
    assert_eq!(resp["spore_index"], Value::Null);
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn spore_roster_lists_the_full_knowledge_bank_in_index_order() {
    let (status, body) = send(test_state(), "GET", "/v1/spore/roster", None).await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(body["candidates"], 19);
    let spores = body["spores"].as_array().unwrap();
    assert_eq!(spores.len(), 19);
    // Index order must match what `/v1/spore/select` reports as `spore_index`.
    assert_eq!(spores[0]["domain"], "uv");
    assert!(spores[0]["keywords"].as_array().unwrap().len() > 1);
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn spore_confirm_records_the_observation() {
    let body = json!({ "spore_index": 0, "was_correct": true });
    let (status, resp) = send(test_state(), "POST", "/v1/spore/confirm", Some(body)).await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(resp["observed"], true);
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn spore_confirm_persists_priors_that_survive_a_restart() {
    let state = test_state();
    let priors_file = state.creallucination_priors.clone();
    let manifest = state.daimon_root.join("spores_manifest.json");

    let body = json!({ "spore_index": 0, "was_correct": true });
    let (status, _) = send(state, "POST", "/v1/spore/confirm", Some(body)).await;
    assert_eq!(status, StatusCode::OK);
    assert!(priors_file.exists(), "confirm must write the priors file");

    // A fresh orchestrator (a restart) restores the learned count for spore 0.
    let reloaded = crate::creallucination::load_orchestrator(&manifest, &priors_file);
    let counts = reloaded.counts_by_name();
    let uv = counts.get("uv_qwen15b").copied().unwrap_or(0.0);
    assert!(
        uv > 1.0,
        "restored uv count should exceed uniform, got {uv}"
    );
    let _ = std::fs::remove_file(&priors_file);
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn spore_confirm_rechaza_un_indice_fuera_del_roster() {
    let (status, resp) = send(
        test_state(),
        "POST",
        "/v1/spore/confirm",
        Some(json!({"spore_index": 999, "was_correct": true})),
    )
    .await;
    assert_eq!(
        status,
        StatusCode::UNPROCESSABLE_ENTITY,
        "índice 999 aceptado como observado: {resp}"
    );
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn spore_confirm_no_reescribe_priors_con_un_indice_invalido() {
    // Un índice fuera del roster no aprende nada; persistir el fichero haría
    // creer que sí, y además ensuciaría el estado en disco.
    let state = test_state();
    let priors_file = state.creallucination_priors.clone();
    let _ = std::fs::remove_file(&priors_file);
    let (status, resp) = send(
        state,
        "POST",
        "/v1/spore/confirm",
        Some(json!({"spore_index": 999, "was_correct": true})),
    )
    .await;
    assert_eq!(
        status,
        StatusCode::UNPROCESSABLE_ENTITY,
        "índice 999 aceptado como observado: {resp}"
    );
    assert!(
        !priors_file.exists(),
        "un confirm inválido no debe escribir los priors"
    );
}

// ─── knowledge: el texto que se inyecta en el prompt del chat ────────────────
//
// host-python llama a este endpoint en cada turno de chat
// (`services/host/daimon_host/chat_support.py`), así que es superficie viva.

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn knowledge_returns_the_text_of_the_best_keyword_match() {
    let body = json!({ "input": "cómo uso polars con un lazyframe y scan_csv" });
    let (status, resp) = send(test_state(), "POST", "/v1/spore/knowledge", Some(body)).await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(resp["spore"], "polars");
    let content = resp["content"].as_str().expect("knowledge content");
    assert!(!content.is_empty());
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn knowledge_skips_the_modules_the_caller_excludes() {
    // El chat manda los que la persona apagó o borró: no pueden salir elegidos.
    let body =
        json!({ "input": "cómo uso polars con un lazyframe y scan_csv", "exclude": ["polars"] });
    let (status, resp) = send(test_state(), "POST", "/v1/spore/knowledge", Some(body)).await;
    assert_eq!(status, StatusCode::OK);
    assert_ne!(resp["spore"], "polars");
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn knowledge_never_returns_a_deterministic_spore() {
    // `git` matchea por keyword pero es determinístico: no tiene texto que
    // inyectar. Devolverlo metería un `content: null` en el prompt del chat.
    let body = json!({ "input": "hacé un commit y después un rebase" });
    let (status, resp) = send(test_state(), "POST", "/v1/spore/knowledge", Some(body)).await;
    assert_eq!(status, StatusCode::OK);
    assert_ne!(resp["spore"], "git");
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn knowledge_degrades_to_nulls_when_nothing_matches() {
    // Sin match no hay inyección — nunca un error: el chat tiene que seguir
    // andando con el modelo general pelado.
    let body = json!({ "input": "contame un chiste sobre pingüinos" });
    let (status, resp) = send(test_state(), "POST", "/v1/spore/knowledge", Some(body)).await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(resp["spore"], Value::Null);
    assert_eq!(resp["content"], Value::Null);
}

// ─── el lazo "modelo como físico" ────────────────────────────────────────────

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn generate_defers_when_the_model_is_unreachable() {
    // Routing reaches react-component by keyword; extraction then needs the
    // model, which is down -> no variables -> the readiness gate defers instead
    // of generating from nothing.
    let body = json!({ "input": "creá un componente react con un button" });
    let (status, resp) = send(test_state(), "POST", "/v1/generate", Some(body)).await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(resp["status"], "deferred");
    assert_eq!(resp["code"], Value::Null);
    assert!(!resp["missing"].as_array().unwrap().is_empty());
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn extract_reports_the_spore_and_mode_with_the_model_down() {
    // Con el modelo caído la extracción devuelve `{}`, pero el ruteo por keyword
    // sigue vivo: el endpoint tiene que decir a qué spore llegó y en qué modo.
    let body = json!({ "input": "creá un componente react con un button" });
    let (status, resp) = send(test_state(), "POST", "/v1/extract", Some(body)).await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(resp["spore"], "react-component");
    assert_eq!(resp["mode"], "creative");
    assert_eq!(resp["variables"], json!({}));
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn extract_500s_when_no_spore_matches() {
    let body = json!({ "input": "zzzz qqqq xxxx" });
    let (status, _) = send(test_state(), "POST", "/v1/extract", Some(body)).await;
    assert_eq!(status, StatusCode::INTERNAL_SERVER_ERROR);
}

// ─── rust-tooling SOP ────────────────────────────────────────────────────────

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn recommend_reports_a_tier_and_a_rationale() {
    let (status, body) = send(test_state(), "GET", "/v1/recommend", None).await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(body["model_id"], "daimon-x");
    assert!(["A", "C"].contains(&body["spore_tier"].as_str().unwrap()));
    assert!(!body["rationale"].as_str().unwrap().is_empty());
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn health_reports_hardware_and_the_local_backend() {
    let (status, body) = send(test_state(), "GET", "/health", None).await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(body["status"], "ok");
    assert_eq!(body["product_profile"], "workbench");
    assert_eq!(body["local_backend"], "spore");
    assert!(body["hardware"]["cpu_cores"].as_u64().unwrap() >= 1);
}

#[tokio::test]
async fn health_preserves_local_team_readiness_from_python() {
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let address = listener.local_addr().unwrap();
    let router = axum::Router::new().route(
        "/health",
        axum::routing::get(|| async {
            axum::Json(json!({"status": "ok", "local_backend": "llama-server",
                         "local_team": {"ready": true, "primary": "qwen3-vl-30b"}}))
        }),
    );
    let task = tokio::spawn(async move { axum::serve(listener, router).await.unwrap() });
    let mut state = test_state();
    state.python_url = format!("http://{address}");
    let (status, body) = send(state, "GET", "/health", None).await;
    task.abort();
    assert_eq!(status, StatusCode::OK);
    assert_eq!(body["local_backend"], "llama-server");
    assert_eq!(body["local_team"]["ready"], true);
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn policy_get_returns_the_full_escalation_knobs() {
    // El shell lee esto en el arranque (`useHost.ts`); si se cae un campo, el
    // panel de política queda mudo.
    let (status, body) = send(test_state(), "GET", "/v1/policy", None).await;
    assert_eq!(status, StatusCode::OK);
    for field in [
        "mode",
        "error_threshold",
        "confidence_threshold",
        "escalate_on_low_confidence",
        "entropy_threshold",
    ] {
        assert!(
            !body[field].is_null(),
            "falta el campo `{field}` en /v1/policy"
        );
    }
}

/// Restaura `APPDATA` al salir del test y borra el directorio temporal:
/// `get_config_path` es global al proceso y los tests corren en paralelo.
struct AppDataGuard {
    original: Option<std::ffi::OsString>,
    dir: std::path::PathBuf,
}

impl Drop for AppDataGuard {
    fn drop(&mut self) {
        match self.original.take() {
            // SAFETY: el guard restaura el valor original antes de liberar el
            // directorio temporal; nadie más escribe `APPDATA`.
            Some(value) => unsafe { std::env::set_var("APPDATA", value) },
            // SAFETY: ídem: solo deshace el `set_var` de este test.
            None => unsafe { std::env::remove_var("APPDATA") },
        }
        let _ = std::fs::remove_dir_all(&self.dir);
    }
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn policy_put_returns_500_when_it_cannot_persist() {
    // `host.json` es un DIRECTORIO: el PUT no puede escribirlo. Antes el error
    // se descartaba y se respondía 200 con el valor nuevo, que se perdía en el
    // siguiente GET o al reiniciar.
    let unique = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .unwrap()
        .as_nanos();
    let dir =
        std::env::temp_dir().join(format!("daimon-policy-put-{}-{unique}", std::process::id()));
    std::fs::create_dir_all(dir.join("daimon").join("host.json")).unwrap();

    let _guard = AppDataGuard {
        original: std::env::var_os("APPDATA"),
        dir: dir.clone(),
    };
    // SAFETY: el guard restaura el valor al salir; ningún otro test escribe
    // `APPDATA`, y si alguno lo lee verá la política por defecto.
    unsafe { std::env::set_var("APPDATA", &dir) };

    let (status, _) = send(
        test_state(),
        "PUT",
        "/v1/policy",
        Some(json!({ "confidence_threshold": 0.99 })),
    )
    .await;
    assert_eq!(status, StatusCode::INTERNAL_SERVER_ERROR);

    // No se guardó: el siguiente GET sigue viendo la política por defecto.
    let (status, body) = send(test_state(), "GET", "/v1/policy", None).await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(body["confidence_threshold"], 0.3);
}
