use actix_web::{get, web, HttpResponse, Responder};

pub fn config(cfg: &mut web::ServiceConfig) {
    cfg.service(web::scope("/admin").route("/stats", web::get().to(stats)))
        .route("/ping", web::to(ping));
}

#[get("/unused")]
async fn unused() -> impl Responder {
    HttpResponse::Ok().finish()
}
