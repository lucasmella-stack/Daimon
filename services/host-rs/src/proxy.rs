use axum::{
    body::Body,
    extract::{RawQuery, State},
    http::{HeaderMap, Method, StatusCode},
    response::Response,
};

use crate::state::AppState;

/// Catch-all reverse proxy forwarding unmatched routes to the Python backend.
///
/// The response body is relayed as a stream (not buffered) so Server-Sent Events
/// — e.g. `stream:true` chat completions — reach the browser token by token.
/// Hop-by-hop framing headers are dropped so hyper re-frames the streamed body
/// itself; copying the upstream `Transfer-Encoding` onto a re-framed body yields
/// an invalid response and the connection closes without a reply.
pub(crate) async fn proxy_handler(
    State(state): State<AppState>,
    method: Method,
    headers: HeaderMap,
    axum::extract::Path(path): axum::extract::Path<String>,
    RawQuery(query): RawQuery,
    // Stream request bodies too: attachments and recordings can exceed Axum's
    // buffered extractor limit and must reach Python without a second full copy.
    body: Body,
) -> Result<Response, StatusCode> {
    // Preserve the query string — Path drops it, so proxied endpoints that filter
    // by query params (e.g. /v1/algo?kind=email) would see none.
    let base = &state.python_url;
    let url = match query {
        Some(q) if !q.is_empty() => format!("{base}/{path}?{q}"),
        _ => format!("{base}/{path}"),
    };
    let mut req = state.proxy_client.request(method, &url);

    for (k, v) in headers.iter() {
        if k != "host" {
            req = req.header(k.clone(), v.clone());
        }
    }

    let res = req
        .body(reqwest::Body::wrap_stream(body.into_data_stream()))
        .send()
        .await
        .map_err(|_| StatusCode::BAD_GATEWAY)?;

    let mut builder = Response::builder().status(res.status());
    for (k, v) in res.headers().iter() {
        if is_hop_by_hop(k.as_str()) {
            continue;
        }
        builder = builder.header(k.clone(), v.clone());
    }

    builder
        .body(Body::from_stream(res.bytes_stream()))
        .map_err(|_| StatusCode::INTERNAL_SERVER_ERROR)
}

/// Headers whose framing is connection-specific; hyper sets them for the relayed body.
fn is_hop_by_hop(name: &str) -> bool {
    matches!(
        name.to_ascii_lowercase().as_str(),
        "transfer-encoding" | "content-length" | "connection",
    )
}
