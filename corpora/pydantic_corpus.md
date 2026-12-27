# pydantic — Reference manual you have studied and remember

> Daily-workflow reference for Pydantic v2: models, fields, validators, types,
> settings. Knowledge Injection corpus for ParasitCortex against
> Qwen2.5-Coder-1.5B. Examples are exact; use them verbatim.

## Canonical facts (key = value)

- pydantic.model = class X(BaseModel)
- pydantic.parse = X.model_validate(data)
- pydantic.parse_json = X.model_validate_json(text)
- pydantic.to_dict = instance.model_dump()
- pydantic.to_json = instance.model_dump_json()
- pydantic.field = Field(default, description=...)
- pydantic.validator = @field_validator("name")
- pydantic.settings = BaseSettings (from pydantic_settings)

## Models

```python
from pydantic import BaseModel

class User(BaseModel):
    id: int
    name: str
    email: str
    age: int = 0          # default value
    tags: list[str] = []

u = User(id=1, name="Ada", email="a@b.com")
u = User.model_validate({"id": 1, "name": "Ada", "email": "a@b.com"})
u = User.model_validate_json('{"id": 1, "name": "Ada", "email": "a@b.com"}')
```

Pydantic coerces and validates: `User(id="1", ...)` parses the string to `int`.
Invalid data raises `ValidationError` with a list of every problem.

## Serializing

```python
u.model_dump()                 # -> dict
u.model_dump(exclude={"email"})
u.model_dump(exclude_none=True)
u.model_dump_json()            # -> JSON string
u.model_dump(mode="json")      # dict with JSON-safe values
```

(In Pydantic v2 these replace v1's `.dict()` and `.json()`.)

## Field — defaults, constraints, metadata

```python
from pydantic import BaseModel, Field

class Product(BaseModel):
    name: str = Field(min_length=1, max_length=100)
    price: float = Field(gt=0, description="Price in USD")
    quantity: int = Field(default=0, ge=0)
    sku: str = Field(alias="SKU")
    tags: list[str] = Field(default_factory=list)
```

`Field` adds constraints (`gt`, `ge`, `lt`, `le`, `min_length`, `max_length`),
metadata (`description`), an `alias` for the input key, and `default_factory` for
mutable defaults.

## Validators

```python
from pydantic import BaseModel, field_validator, model_validator

class Signup(BaseModel):
    email: str
    password: str
    confirm: str

    @field_validator("email")
    @classmethod
    def email_has_at(cls, v: str) -> str:
        if "@" not in v:
            raise ValueError("invalid email")
        return v

    @model_validator(mode="after")
    def passwords_match(self):
        if self.password != self.confirm:
            raise ValueError("passwords do not match")
        return self
```

`@field_validator` validates one field; `@model_validator(mode="after")`
validates the whole model once fields are set.

## Common types

```python
from pydantic import BaseModel, EmailStr, HttpUrl, field_validator
from datetime import datetime
from uuid import UUID
from enum import Enum

class Role(str, Enum):
    admin = "admin"
    user = "user"

class Account(BaseModel):
    id: UUID
    email: EmailStr
    website: HttpUrl | None = None
    role: Role = Role.user
    created_at: datetime
```

Pydantic parses ISO strings into `datetime`, validates `UUID`, `EmailStr`,
`HttpUrl`, and accepts `Enum` members by value.

## Nested models and config

```python
class Address(BaseModel):
    city: str
    country: str

class Company(BaseModel):
    name: str
    address: Address          # nested model, validated recursively
    employees: list[User]

class StrictModel(BaseModel):
    model_config = {"extra": "forbid", "frozen": True}
```

`extra: "forbid"` rejects unknown keys; `frozen: True` makes instances immutable.

## Settings (env config)

```python
from pydantic_settings import BaseSettings

class Settings(BaseSettings):
    database_url: str
    api_key: str
    debug: bool = False

    model_config = {"env_file": ".env"}

settings = Settings()   # reads from environment / .env
```

`BaseSettings` (from `pydantic_settings`) loads typed config from environment
variables and `.env`, with validation.

## Computed fields and custom serialization

```python
from pydantic import BaseModel, computed_field, field_serializer
from datetime import datetime

class Order(BaseModel):
    price: float
    quantity: int
    created_at: datetime

    @computed_field
    @property
    def total(self) -> float:
        return self.price * self.quantity

    @field_serializer("created_at")
    def serialize_dt(self, dt: datetime) -> str:
        return dt.strftime("%Y-%m-%d")
```

`@computed_field` adds a derived value to the output; `@field_serializer`
customizes how one field is rendered in `model_dump()`.

## Validating arbitrary data without a model

```python
from pydantic import TypeAdapter

adapter = TypeAdapter(list[int])
adapter.validate_python(["1", "2", "3"])   # -> [1, 2, 3]
adapter.validate_json("[1, 2, 3]")
```

`TypeAdapter` validates/parses any type (lists, dicts, unions) without defining a
`BaseModel`.

## RootModel (a model that *is* a list or dict)

```python
from pydantic import RootModel

class Tags(RootModel[list[str]]):
    pass

t = Tags.model_validate(["a", "b"])
t.root            # -> ["a", "b"]
```

Use `RootModel` when the whole payload is a bare list or dict rather than an
object with named fields.
