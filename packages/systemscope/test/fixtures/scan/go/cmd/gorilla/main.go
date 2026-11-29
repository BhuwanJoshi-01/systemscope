package main

import (
	"net/http"

	"github.com/gorilla/mux"
)

type server struct {
	router *mux.Router
}

func newServer() *server {
	s := &server{}
	s.router = mux.NewRouter()
	s.routes()
	return s
}

func (s *server) routes() {
	s.router.HandleFunc("/articles", s.listArticles).Methods("GET")
	s.router.HandleFunc("/articles/{id:[0-9]+}", s.updateArticle).Methods("PUT", "PATCH")
	api := s.router.PathPrefix("/api").Subrouter()
	api.HandleFunc("/health", s.health)
}
