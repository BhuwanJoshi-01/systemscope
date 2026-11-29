from rest_framework import routers

from .viewsets import CustomerViewSet, OrderViewSet

router = routers.DefaultRouter()
router.register(r"orders", OrderViewSet)
router.register("customers", CustomerViewSet, basename="customer")
