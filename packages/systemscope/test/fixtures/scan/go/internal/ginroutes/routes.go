package ginroutes

import "github.com/gin-gonic/gin"

// Register adds the admin routes: r.GET("/not-a-route") in a comment is not one.
func Register(rg *gin.RouterGroup) {
	rg.GET("/stats", stats)
	rg.Handle("DELETE", "/cache", purge)
}
