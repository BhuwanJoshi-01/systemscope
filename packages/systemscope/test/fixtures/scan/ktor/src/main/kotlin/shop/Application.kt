package shop

import io.ktor.server.application.*
import io.ktor.server.auth.*
import io.ktor.server.response.*
import io.ktor.server.routing.*

fun Application.module() {
    routing {
        get("/health") { call.respondText("ok") }
        route("/api") {
            productRoutes()
            authenticate("jwt") {
                route("/orders") {
                    get { call.respond(emptyList<String>()) }
                    post { call.respond("created") }
                    get("/{id}") {
                        // A brace in a comment: }
                        call.respondText("{\"id\": 1}")
                    }
                }
            }
        }
        // get("/commented") { }
        staticResources("/static", "static")
    }
}
