import os

from fastapi import FastAPI

from app import internal, status
from app.admin import router as admin_router
from app.api.main import api_router
from app.core.config import API_V1_STR, settings

app = FastAPI(title="Shop")


@app.get("/health")
def health():
    """A docstring with code in it is not a route:

    @app.get("/not-a-route")
    """
    return {"ok": True}


app.include_router(api_router, prefix=API_V1_STR)
app.include_router(status.router)
app.include_router(admin_router, prefix=settings.ADMIN_PREFIX)  # a setting: its default
app.include_router(internal.router, prefix=os.environ["INTERNAL_PREFIX"])
# app.include_router(old_router, prefix="/old")
