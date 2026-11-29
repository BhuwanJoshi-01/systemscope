# Discovery: Python

The scanner finds Python **tech and versions** (`requirements*.txt`, `pyproject.toml`, `Pipfile`) but not yet its routes. Read them yourself and mark them `confirmed` with their `file:line`.

## Routes

| framework | where routes are | full path |
|---|---|---|
| FastAPI | `@app.get("/x")`, `@router.post("/x")` on functions; `router = APIRouter(prefix="/users")`; `app.include_router(router, prefix="/v1")` | every `include_router` prefix + the router's own `prefix` + the path |
| Flask | `@app.route("/x", methods=["GET", "POST"])`, `@bp.get("/x")`; `Blueprint("users", __name__, url_prefix="/users")`; `app.register_blueprint(bp, url_prefix="/v1")` | `register_blueprint` prefix (it overrides the blueprint's own) + path |
| Django | `urls.py`: `path("users/<int:pk>/", view)`, `include("app.urls")` nested under a prefix; Django REST Framework `router.register("users", UserViewSet)` makes `users/` and `users/{pk}/` for the actions the view set defines | the chain of `path(...)` prefixes from the root `urls.py` |

Flask and Django write parameters as `<id>` or `<int:id>`; write them as `{id}` in the manifest.

## Arrows

| look for | arrow |
|---|---|
| `requests`, `httpx`, `aiohttp` calls, and where the base URL comes from (`settings.PAYMENTS_URL`, `os.environ[...]`) | `protocol: http` |
| SQLAlchemy `create_engine(url)`, Django `DATABASES`, `psycopg`, `asyncpg` | `protocol: sql` to the database |
| `redis.Redis(...)`, Django cache settings | `protocol: redis` |
| Celery `@app.task` (consumer, a worker node) and `.delay()` / `.apply_async()` (producer); the broker URL decides the queue node | `protocol: redis` or `amqp`, `mode: publish` or `subscribe` |
| `boto3.client("s3")`, `smtplib`, `stripe`, `openai` | `s3`, `smtp`, `http` |

## Workers

A Celery worker, an RQ worker or a long-running consumer script is its own node (`kind: worker`), with `code:` pointing at its folder, even when it shares the code base with the web app.
