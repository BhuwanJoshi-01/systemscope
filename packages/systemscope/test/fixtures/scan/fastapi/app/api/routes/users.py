from fastapi import APIRouter

router = APIRouter(prefix="/users", tags=["users"])


@router.get("/")
def list_users():
    return []


@router.post("/", status_code=201)
def create_user():
    return {}


@router.get("/{user_id}")
def get_user(user_id: int):
    return {}


@router.api_route("/{user_id}", methods=["PUT", "PATCH"])
def update_user(user_id: int):
    return {}
