from django.contrib import admin
from django.urls import include, path, re_path

from shop import views
from shop.api import router as api_router

docs_patterns = [
    path("", views.docs_index),
    path("<slug:page>/", views.docs_page),
]

urlpatterns = [
    path("admin/", admin.site.urls),
    path("", views.home, name="home"),
    path("shop/", include("shop.urls")),
    path("api/", include(api_router.urls)),
    path("docs/", include(docs_patterns)),
    path(
        "help/",
        include([
            path("faq/", views.faq),
        ]),
    ),
    re_path(r"^archive/(?P<year>[0-9]{4})/$", views.archive),
    re_path(r"^legacy/(\d+)/(?:print/)?$", views.legacy),
    path("accounts/", include("django.contrib.auth.urls")),
]
