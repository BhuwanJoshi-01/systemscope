from django.urls import path

from . import views

app_name = "shop"
urlpatterns = [
    path("products/", views.ProductList.as_view(), name="products"),
    path("products/<int:pk>/", views.product_detail),
]
urlpatterns += [path("cart/", views.cart)]
