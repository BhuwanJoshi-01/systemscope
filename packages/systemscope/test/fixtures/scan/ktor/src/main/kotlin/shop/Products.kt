package shop

import io.ktor.server.response.*
import io.ktor.server.routing.*

fun Route.productRoutes() {
    route("/products") {
        get { call.respond(listOf<String>()) }
        get("/{id}") { call.respond("one") }
        get("/files/{path...}") { call.respond("file") }
        put("/{id?}") { call.respond("saved") }
    }
}

fun Route.legacyRoutes() {
    get("/legacy") { call.respondText("old") }
}
