package main

import "github.com/gofiber/fiber/v2"

func main() {
	app := fiber.New()
	api := app.Group("/api")
	api.Get("/books", listBooks)
	api.Put("/books/:id?", updateBook)
	app.Route("/v2", func(router fiber.Router) {
		router.All("/proxy/*", proxy)
	})
	app.Listen(":3000")
}
