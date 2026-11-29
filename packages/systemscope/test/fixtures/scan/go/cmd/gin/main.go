package main

import (
	"github.com/gin-gonic/gin"

	"example.com/shop/internal/ginroutes"
)

const apiVersion = "/v1"

func main() {
	r := gin.Default()
	r.GET("/health", health)

	v1 := r.Group(apiVersion)
	{
		v1.GET("/products", listProducts)
		v1.POST("/products", createProduct)
		users := v1.Group("/users")
		users.GET("/:id", getUser)
		users.Any("/:id/files/*path", files)
	}
	ginroutes.Register(r.Group("/admin"))
	r.Run(":8080")
}
