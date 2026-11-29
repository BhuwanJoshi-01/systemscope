package main

import (
	"testing"

	"github.com/gin-gonic/gin"
)

func TestRoutes(t *testing.T) {
	r := gin.New()
	r.GET("/only-in-tests", nil)
}
