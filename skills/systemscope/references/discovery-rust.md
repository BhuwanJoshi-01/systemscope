# Discovery: Rust

The scanner reads `Cargo.toml` for **tech and versions**, and the routes of **axum** and **actix-web**:

- **axum:** `Router::new()` chains of `.route("/x", get(h).post(h2))` (also `any`, `on(MethodFilter::…)` and `*_service`), `.nest("/api", …)`, `.merge(…)`, `nest_service` and `route_service`. Routers bound with `let`, or returned by functions used in `.nest("/api", api::routes())`, are followed across modules by name. Both path syntaxes count: `{id}` and `{*rest}` (0.8), `:id` and `*rest` (0.7 and before).
- **actix-web:** handlers with `#[get("/x")]` or `#[route("/x", method = "GET", method = "HEAD")]`, registered with `.service(…)` on `App`, a `web::scope("/api")` or a `ServiceConfig`; `.configure(module::config)`; builder routes such as `.route("/x", web::get().to(h))` and `web::resource("/x").route(…)`.

A handler registered nowhere the scan could follow, or a router nothing nests, is `inferred`, with the reason.

## Read by hand

| framework | where routes are | full path |
|---|---|---|
| Rocket | `#[get("/<id>")]` on functions, mounted with `.mount("/api", routes![a, b])` | the `mount` prefix + the attribute's path |
| warp | filters: `warp::path!("users" / u32).and(warp::get())`, combined with `.or(…)` | the segments in `path!` |
| poem, salvo, tide | their own routers: look for `Route::new().at("/x", get(h))`, `Router::with_path("x").get(h)`, `app.at("/x").get(h)` | prefixes of nested routers + path |

## Arrows

| look for | arrow |
|---|---|
| `reqwest::Client`, `hyper` clients, generated clients, and where their base URL comes from | `protocol: http` |
| `sqlx::PgPool::connect`, `diesel`, `sea-orm` | `protocol: sql` to the database |
| `redis::Client::open`, `deadpool-redis` | `protocol: redis` |
| `rdkafka` producers and consumers, `lapin` (AMQP) | `kafka` or `amqp`, with `topic` |
| `tonic` clients | `protocol: grpc` |
