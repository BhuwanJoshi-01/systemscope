package main

import "net/http"

func main() {
	mux := http.NewServeMux()
	mux.HandleFunc("GET /users/{id}", getUser)
	mux.HandleFunc("POST /users", createUser)
	mux.Handle("/static/", http.FileServer(http.Dir("public")))
	mux.HandleFunc("/files/{path...}", files)
	api := http.NewServeMux()
	api.HandleFunc("GET /time", now)
	mux.Handle("/api/", http.StripPrefix("/api", api))
	http.HandleFunc("/legacy", legacy)
	http.ListenAndServe(":8080", mux)
}
