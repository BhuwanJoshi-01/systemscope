# Discovery: Java and Kotlin

The scanner reads `pom.xml` and Gradle files for **tech and versions** (Spring Boot, drivers, Kafka, RabbitMQ…) and the Java release, and the routes of **Spring** (MVC and WebFlux annotations), **JAX-RS** (Jersey, RESTEasy, Quarkus) and **Micronaut**, in Java and Kotlin, and **Ktor**'s routing DSL in Kotlin. It joins the context path (`server.servlet.context-path`, `spring.webflux.base-path`, `quarkus.http.root-path`, `micronaut.server.context-path`), `@ApplicationPath`, the class path and the method path; reads paths from constants and from `${setting:default}` placeholders in `application.yml` or `.properties`; follows controllers that implement generated `*Api` interfaces; and leaves out Feign, MicroProfile and Micronaut clients, which describe calls out. Spring's functional `RouterFunctions` and JAX-RS sub-resource locators are not read yet: read those by hand.

## Routes

| framework | where routes are | full path |
|---|---|---|
| Spring MVC / WebFlux | `@RestController` classes; `@RequestMapping("/users")` on the class; `@GetMapping("/{id}")`, `@PostMapping`… on methods; `server.servlet.context-path` in `application.yml` | context path + class mapping + method mapping |
| Spring functional | `RouterFunctions.route().GET("/x", h)` and `nest(path("/v1"), …)` | nested paths + path |
| JAX-RS (Quarkus, Jakarta) | `@Path("/users")` on the class, `@GET` with `@Path("{id}")` on methods; `quarkus.http.root-path` | root path + class + method |
| Micronaut | `@Controller("/users")`, `@Get("/{id}")` | controller + method |
| Ktor | `routing { route("/users") { get("/{id}") { … } } }`, and `fun Route.users()` called from it, in any file | the `route` blocks around it; `{id?}` is `{id}`, `{path...}` the rest of the path. A route function nothing calls is only inferred |

## Arrows

| look for | arrow |
|---|---|
| `RestTemplate`, `WebClient`, Feign `@FeignClient(url = "${payments.url}")` | `protocol: http` |
| `spring.datasource.url`, JPA repositories, `JdbcTemplate` | `protocol: sql` |
| `spring.data.redis.*`, Jedis, Lettuce | `protocol: redis` |
| `@KafkaListener(topics = "x")` (consumer), `KafkaTemplate.send("x", …)` (producer) | `protocol: kafka`, `topic`, `mode: subscribe` or `publish` |
| `@RabbitListener`, `RabbitTemplate` | `protocol: amqp` |

Configuration often lives in `application.yml` or `application.properties`, and per profile in `application-<profile>.yml`. Use the property names in placeholders, never their values.
