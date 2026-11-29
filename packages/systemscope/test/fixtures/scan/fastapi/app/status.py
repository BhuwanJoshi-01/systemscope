from fastapi import APIRouter

VERSION = "v2"
router = APIRouter(prefix=f"/{VERSION}/status")


@router.get("/live")
async def live():
    return {"live": True}
