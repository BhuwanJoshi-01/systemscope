use axum::{
    routing::{any, get},
    Router,
};

pub fn router() -> Router {
    let users = Router::new()
        .route("/users/:id", get(show).patch(update))
        .route("/webhook", any(webhook));
    users
}
