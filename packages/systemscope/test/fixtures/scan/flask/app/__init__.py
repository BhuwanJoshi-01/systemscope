from flask import Flask

from app.extensions import register_blueprints


def create_app(config=None):
    app = Flask(__name__)
    register_blueprints(app)

    @app.route("/health")
    def health():
        return {"ok": True}

    return app
