from flask import Blueprint

bp = Blueprint("v2", __name__)


@bp.get("/ping")
def ping():
    return "pong"
