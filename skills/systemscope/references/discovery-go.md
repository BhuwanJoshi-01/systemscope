# Discovery: Go

The scanner reads `go.mod` for **tech and versions** (indirect requirements left out), and the routes of **net/http** (Go 1.22 patterns), **gin, echo, fiber, chi and gorilla/mux**. It follows groups, chi's `Route` and `Group` closures, `Mount`, gorilla's `PathPrefix().Subrouter()`, `http.StripPrefix`, routers kept in struct fields, functions and methods handed a router (`RegisterRoutes(r)`, `h.Routes(r)`) or returning one, across packages through `go.mod`, and constants used as prefixes. Routes under a prefix it cannot read (`os.Getenv`) or a router nothing uses are `inferred`, with the reason. The table below is for reading routes by hand.

## Routes

| framework | where routes are | full path |
|---|---|---|
| net/http (Go 1.22+) | `mux.HandleFunc("GET /users/{id}", h)`: the method is part of the pattern | as written |
| gin | `r.GET("/x", h)`; `g := r.Group("/v1")` then `g.POST(...)`; groups nest | every `Group` prefix + path |
| echo | `e.GET("/x", h)`; `g := e.Group("/v1")` | groups + path |
| chi | `r.Get("/x", h)`; `r.Route("/v1", func(r chi.Router) {...})`; `r.Mount("/admin", adminRouter())` | every `Route` and `Mount` prefix + path |
| fiber | `app.Get("/x", h)`; `api := app.Group("/api")` | groups + path |

gin, echo and fiber write parameters as `:id`, chi as `{id}`; write `{id}` in the manifest.

## Arrows

| look for | arrow |
|---|---|
| `http.NewRequest`, `http.Get`, generated clients, and the base URL's source (`os.Getenv("PAYMENTS_URL")`) | `protocol: http` |
| `sql.Open("postgres", ...)`, `pgx.Connect`, `gorm.Open` | `protocol: sql` |
| `redis.NewClient` | `protocol: redis` |
| `kafka.NewWriter` / `NewReader`, sarama producers and consumers | `protocol: kafka` with `topic` |
| `grpc.Dial` / `grpc.NewClient` | `protocol: grpc` |

## Services

A Go repository often holds several programs under `cmd/<name>/main.go`. Each one that serves or consumes is its own node; point `code:` at its `cmd/<name>` folder, or at the shared folder its handlers live in.
