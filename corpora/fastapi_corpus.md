# fastapi — Reference manual you have studied and remember

> FastAPI reference (checked against 0.141, 2026-11-28).
> Examples are exact.

## Canonical facts (key = value)

- fastapi.app = app = FastAPI()
- fastapi.run = uvicorn main:app --reload
- fastapi.dev = fastapi dev main.py (needs "fastapi[standard]")
- fastapi.annotated = q: Annotated[str, Query(min_length=3)] (preferred style)
- fastapi.lifespan = FastAPI(lifespan=...); @app.on_event is deprecated
- fastapi.get = @app.get("/path")
- fastapi.body = a Pydantic BaseModel parameter
- fastapi.path_param = @app.get("/items/{id}") def f(id: int)
- fastapi.query_param = a function arg with a default, e.g. q: str = ""
- fastapi.background = tasks.add_task(fn, arg) on a BackgroundTasks param
- fastapi.upload = file: UploadFile = File(...); await file.read()
- fastapi.docs = interactive docs served at /docs (Swagger) and /redoc

## App and routes

```python
from fastapi import FastAPI

app = FastAPI()

@app.get("/")
def root():
    return {"status": "ok"}

@app.get("/items/{item_id}")
def read_item(item_id: int, q: str | None = None):
    return {"item_id": item_id, "q": q}
```

`item_id: int` validates and converts the path parameter; an argument with a default is a query parameter.

## Request bodies (Pydantic models)

```python
from pydantic import BaseModel

class Item(BaseModel):
    name: str
    price: float
    in_stock: bool = True

@app.post("/items")
def create_item(item: Item):
    return {"created": item.name, "price": item.price}
```

A `BaseModel` parameter is read from the JSON body and validated; invalid bodies get an automatic `422`.

## Response models and status codes

```python
from fastapi import status

class ItemOut(BaseModel):
    id: int
    name: str

@app.post("/items", response_model=ItemOut, status_code=status.HTTP_201_CREATED)
def create_item(item: Item) -> ItemOut:
    return ItemOut(id=1, name=item.name)
```

`response_model` filters and validates the output (hides fields not in the model).

## Errors

```python
from fastapi import HTTPException

@app.get("/items/{item_id}")
def read_item(item_id: int):
    if item_id not in db:
        raise HTTPException(status_code=404, detail="Item not found")
    return db[item_id]
```

## Dependencies (shared logic, injection)

```python
from fastapi import Depends

def get_db():
    db = Session()
    try:
        yield db
    finally:
        db.close()

@app.get("/users")
def list_users(db = Depends(get_db)):
    return db.query(User).all()
```

Use `Depends` for DB sessions, auth and shared params. A `yield` dependency runs teardown after the response.

```python
from fastapi import Header

def verify_token(x_token: str = Header()):
    if x_token != "secret":
        raise HTTPException(status_code=401, detail="Bad token")

@app.get("/secure", dependencies=[Depends(verify_token)])
def secure():
    return {"ok": True}
```

## Async, query and path validation

```python
from fastapi import Query, Path

@app.get("/search")
async def search(q: str = Query(min_length=3, max_length=50), limit: int = Query(10, le=100)):
    return await do_search(q, limit)

@app.get("/items/{item_id}")
def get_item(item_id: int = Path(ge=1)):
    return {"item_id": item_id}
```

`async def` routes run on the event loop — use them when you `await` I/O.
`Query`/`Path` add validation (`min_length`, `ge`, `le`). Both styles work; new code
uses `Annotated`: `q: Annotated[str, Query(min_length=3)]`, `db: Annotated[Session, Depends(get_db)]`.

## Startup and shutdown (lifespan)

```python
from contextlib import asynccontextmanager

@asynccontextmanager
async def lifespan(app: FastAPI):
    app.state.pool = await open_pool()   # before the first request
    yield
    await app.state.pool.close()         # after the last one

app = FastAPI(lifespan=lifespan)
```

## Middleware and CORS

```python
from fastapi.middleware.cors import CORSMiddleware

app.add_middleware(
    CORSMiddleware,
    allow_origins=["http://localhost:5173"],
    allow_methods=["*"],
    allow_headers=["*"],
)
```

No wildcard origin in production: list the exact origins.

## Modular routes with APIRouter

```python
# routers/users.py
from fastapi import APIRouter

router = APIRouter(prefix="/users", tags=["users"])

@router.get("/")
def list_users():
    return []

# main.py
from routers import users
app.include_router(users.router)
```

`prefix` is prepended to every route; `tags` group them in `/docs`.

`tasks.add_task` runs after the response is sent. Uploads are multipart: other fields come as `title: str = Form(...)`, not JSON.

## Headers, cookies and the Response parameter

```python
from fastapi import Header, Query, Response

@app.get("/items")
def list_items(response: Response, page: int = Query(1, ge=1), per_page: int = Query(50, ge=1, le=200)):
    response.headers["X-Total-Count"] = str(len(db))
    return db[(page - 1) * per_page : page * per_page]  # still a list: FastAPI serializes it

@app.get("/items/{item_id}")
def read_item(item_id: int, if_none_match: str | None = Header(None)):  # reads If-None-Match
    if if_none_match == etag_of(item_id):
        return Response(status_code=304)   # a Response skips serialization
    return db[item_id]
```

To add a header, declare `response: Response` as a parameter and write
`response.headers[...]`; do not build `Response(content=rows)` (content must be bytes/str).
`Query(..., ge=1, le=200)` answers 422 by itself when out of range. `Header()` turns
`if_none_match` into `If-None-Match`. Header values are strings.

## Testing with TestClient

```python
from fastapi.testclient import TestClient

client = TestClient(app)   # `with TestClient(app) as client:` also runs the lifespan

def test_list():
    r = client.get("/items", params={"page": 2}, headers={"Authorization": "Bearer t"})
    assert r.status_code == 200
    assert r.headers["x-total-count"] == "120"   # header lookup is case-insensitive
```
