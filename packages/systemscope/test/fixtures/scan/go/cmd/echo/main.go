package main

import "github.com/labstack/echo/v4"

func main() {
	e := echo.New()
	e.GET("/", home)
	admin := e.Group("/admin")
	admin.POST("/users", createUser)
	e.Match([]string{"GET", "HEAD"}, "/status", status)
	e.Logger.Fatal(e.Start(":1323"))
}
