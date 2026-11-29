use axum::{routing::get, Router};

fn app() -> Router {
    Router::new().route("/only-in-tests", get(|| async {}))
}
