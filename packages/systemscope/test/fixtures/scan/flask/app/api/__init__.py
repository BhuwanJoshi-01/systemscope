from flask import Blueprint

from app.api.v2 import bp as v2_bp

# The prefix given when the app registers this blueprint wins over this one.
bp = Blueprint("api", __name__, url_prefix="/ignored")
bp.register_blueprint(v2_bp, url_prefix="/v2")

from app.api import tokens, users  # noqa: E402,F401
