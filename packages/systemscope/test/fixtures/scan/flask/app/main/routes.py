from app.main import bp


@bp.route("/")
@bp.route("/index")
def index():
    return "home"


@bp.route("/user/<username>")
def user(username):
    return username


@bp.route("/files/<path:name>")
def files(name):
    return name
