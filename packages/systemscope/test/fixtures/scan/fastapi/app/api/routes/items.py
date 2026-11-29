from fastapi import APIRouter

router = APIRouter()


@router.get("")
def list_items():
    return []


@router.delete(
    "/{item_id}",
    status_code=204,
)
def delete_item(item_id: int):
    return None


def export_items():
    return []


router.add_api_route("/export", export_items, methods=["GET"])
