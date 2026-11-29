use actix_web::{get, post, web, App, HttpResponse, HttpServer, Responder};

mod admin;

#[get("/")]
async fn hello() -> impl Responder {
    HttpResponse::Ok().body("Hello")
}

#[post("/echo")]
async fn echo(body: String) -> impl Responder {
    HttpResponse::Ok().body(body)
}

#[get("/users/{user_id}")]
async fn user(path: web::Path<u32>) -> impl Responder {
    HttpResponse::Ok().finish()
}

#[actix_web::main]
async fn main() -> std::io::Result<()> {
    HttpServer::new(|| {
        App::new()
            .service(hello)
            .service(echo)
            .service(web::scope("/api").service(user).configure(admin::config))
            .route("/hey", web::get().to(manual_hello))
            .service(
                web::resource("/items/{id}")
                    .route(web::get().to(get_item))
                    .route(web::delete().to(delete_item)),
            )
    })
    .bind(("127.0.0.1", 8080))?
    .run()
    .await
}
