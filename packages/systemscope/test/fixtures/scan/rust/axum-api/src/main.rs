use axum::{
    routing::{get, post},
    Router,
};

mod users;

#[tokio::main]
async fn main() {
    // .route("/commented", get(nothing))
    let app = Router::new()
        .route("/", get(root))
        .route("/health", get(health).head(health))
        .nest("/api", api_router())
        .merge(users::router());

    let listener = tokio::net::TcpListener::bind("0.0.0.0:3000").await.unwrap();
    axum::serve(listener, app).await.unwrap();
}

fn api_router() -> Router {
    Router::new()
        .route("/items", get(list_items).post(create_item))
        .route("/items/{id}", get(get_item).delete(delete_item))
        .route("/files/{*path}", get(file))
}
