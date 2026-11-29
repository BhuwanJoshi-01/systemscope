from flask.views import MethodView

from app.api import bp


@bp.get("/users/<int:id>")
def get_user(id):
    return {}


@bp.route("/users", methods=["GET", "POST"])
def users():
    return []


class FollowersAPI(MethodView):
    def get(self, id):
        return []


bp.add_url_rule("/users/<int:id>/followers", view_func=FollowersAPI.as_view("followers"))
