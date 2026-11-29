from app.api import bp


@bp.post("/tokens")
def create_token():
    return {}


@bp.delete("/tokens")
def revoke_token():
    return {}
