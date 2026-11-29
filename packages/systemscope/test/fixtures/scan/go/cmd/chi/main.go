package main

import (
	"net/http"

	"github.com/go-chi/chi/v5"
	"github.com/go-chi/chi/v5/middleware"
)

type ordersResource struct{}

func (rs ordersResource) Routes() chi.Router {
	r := chi.NewRouter()
	r.Get("/", rs.List)
	r.Post("/", rs.Create)
	r.Route("/{orderID}", func(r chi.Router) {
		r.Get("/", rs.Get)
		r.Delete("/", rs.Delete)
	})
	return r
}

func main() {
	r := chi.NewRouter()
	r.Use(middleware.Logger)
	r.Get("/ping", ping)
	r.With(middleware.NoCache).Get("/version", version)
	r.Mount("/orders", ordersResource{}.Routes())
	r.Route("/api", func(r chi.Router) {
		r.Group(func(r chi.Router) {
			r.Post("/login", login)
		})
		r.Get("/files/*", files)
		r.Get("/items/{id:[0-9]+}", item)
	})
	http.ListenAndServe(":3000", r)
}
