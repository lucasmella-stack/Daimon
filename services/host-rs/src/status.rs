use axum::{Json, extract::State, response::IntoResponse};
use serde::{Deserialize, Serialize};
use sysinfo::System;

use crate::state::{AppState, get_config_path};

#[derive(Serialize)]
struct HardwareInfo {
    gpu_name: String,
    vram_gb: f32,
    ram_gb: f32,
    cpu_cores: usize,
    free_disk_gb: f32,
    has_cuda: bool,
}

#[derive(Serialize)]
struct HealthResponse {
    status: String,
    product_profile: String,
    hardware: HardwareInfo,
    local_backend: String,
    local_backend_status: String,
    cloud_backend: Option<String>,
    cloud_model: Option<String>,
    cloud_configured: bool,
}

#[derive(Serialize)]
struct RecommendationResponse {
    model_id: String,
    quant: String,
    runtime: String,
    context_tokens: usize,
    spore_model: String,
    spore_tier: String,
    can_run_locally: bool,
    rationale: String,
}

#[derive(Deserialize)]
struct HostConfig {
    cloud: Option<CloudConfig>,
}

#[derive(Deserialize)]
struct CloudConfig {
    model: String,
}

fn configured_cloud_model() -> Option<String> {
    let path = get_config_path();
    std::fs::read_to_string(path)
        .ok()
        .and_then(|data| serde_json::from_str::<HostConfig>(&data).ok())
        .and_then(|config| config.cloud)
        .map(|cloud| cloud.model)
}

/// Query the GPU via `nvidia-smi`. Returns (name, vram_gb, has_cuda).
fn get_gpu_info() -> (String, f32, bool) {
    let output = std::process::Command::new("nvidia-smi")
        .args([
            "--query-gpu=name,memory.total",
            "--format=csv,noheader,nounits",
        ])
        .output();

    if let Ok(out) = output
        && out.status.success()
    {
        let stdout = String::from_utf8_lossy(&out.stdout);
        let parts: Vec<&str> = stdout.split(',').collect();
        if parts.len() >= 2 {
            let name = parts[0].trim().to_string();
            let vram_mb = parts[1].trim().parse::<f32>().unwrap_or(0.0);
            return (name, vram_mb / 1024.0, true);
        }
    }
    ("None".to_string(), 0.0, false)
}

// GET /health
pub(crate) async fn health_handler(State(state): State<AppState>) -> impl IntoResponse {
    // The Python host owns model dispatch; forward its actual readiness.
    if let Ok(response) = state
        .proxy_client
        .get(format!("{}/health", state.python_url.trim_end_matches('/')))
        .timeout(std::time::Duration::from_secs(4))
        .send()
        .await
        && response.status().is_success()
        && let Ok(body) = response.json::<serde_json::Value>().await
        && body.get("local_backend").and_then(|v| v.as_str()).is_some()
    {
        return Json(body).into_response();
    }
    let mut sys = System::new_all();
    sys.refresh_all();

    let (gpu_name, vram_gb, has_cuda) = get_gpu_info();
    let ram_gb = sys.total_memory() as f32 / 1024.0 / 1024.0 / 1024.0;
    let cpu_cores = sys.cpus().len();

    // Estimate disk space using df on Linux.
    let mut free_disk_gb = 50.0; // Fallback
    let df_out = std::process::Command::new("df")
        .arg("-BG")
        .arg("/")
        .output();
    if let Ok(out) = df_out {
        let stdout = String::from_utf8_lossy(&out.stdout);
        let lines: Vec<&str> = stdout.lines().collect();
        if lines.len() >= 2 {
            let parts: Vec<&str> = lines[1].split_whitespace().collect();
            if parts.len() >= 4
                && let Some(val) = parts[3].strip_suffix('G')
            {
                free_disk_gb = val.parse::<f32>().unwrap_or(50.0);
            }
        }
    }

    let cloud_model = std::env::var("DAIMON_CLOUD_MODEL")
        .ok()
        .or_else(configured_cloud_model);
    let cloud_configured = cloud_model.is_some();
    let llm_model =
        std::env::var("DAIMON_LLM_MODEL").unwrap_or_else(|_| crate::DEFAULT_LLM_MODEL.to_string());
    let product_profile =
        std::env::var("DAIMON_PROFILE").unwrap_or_else(|_| "workbench".to_string());

    Json(HealthResponse {
        status: "ok".to_string(),
        product_profile,
        hardware: HardwareInfo {
            gpu_name,
            vram_gb,
            ram_gb,
            cpu_cores,
            free_disk_gb,
            has_cuda,
        },
        local_backend: "spore".to_string(),
        local_backend_status: format!("spore/router + local model ({llm_model})"),
        cloud_backend: cloud_configured.then(|| "cloud".to_string()),
        cloud_model,
        cloud_configured,
    })
    .into_response()
}

// GET /v1/recommend
pub(crate) async fn recommend_handler() -> impl IntoResponse {
    let (_gpu_name, vram_gb, has_cuda) = get_gpu_info();

    let (spore_tier, can_run, rationale) = if has_cuda && vram_gb >= 4.0 {
        (
            "A".to_string(),
            true,
            "Aceleración GPU local con VRAM suficiente detectada.".to_string(),
        )
    } else {
        (
            "C".to_string(),
            false,
            "No se detectó GPU CUDA compatible con VRAM suficiente para carga local óptima."
                .to_string(),
        )
    };

    Json(RecommendationResponse {
        model_id: "daimon-x".to_string(),
        quant: "int4".to_string(),
        runtime: "llama.cpp + spore-router".to_string(),
        context_tokens: 4096,
        spore_model: "Qwen2.5-Coder-1.5B".to_string(),
        spore_tier,
        can_run_locally: can_run,
        rationale,
    })
}
