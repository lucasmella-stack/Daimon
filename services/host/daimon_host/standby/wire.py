"""Lo que viaja entre la PC y su servidor. Los dos lados revisan lo que les llega antes de guardarlo."""

from __future__ import annotations

from typing import Annotated, Literal

from pydantic import BaseModel, Field

Id = Annotated[str, Field(min_length=1, max_length=80, pattern=r"^[A-Za-z0-9_.:-]+$")]


class MirrorMessage(BaseModel):
    id: Id
    role: Literal["user", "assistant"]
    content: str
    status: Literal["ok", "failed"]
    error: str = Field(max_length=2000)
    created_at: str = Field(max_length=40)


class MirrorChat(BaseModel):
    id: Id
    title: str = Field(max_length=200)
    created_at: str = Field(max_length=40)
    updated_at: str = Field(max_length=40)
    messages: list[MirrorMessage]


class MirrorChanges(BaseModel):
    """Lo que devuelve `ChatStore.changes`."""

    origin: str = Field(default="", max_length=80)
    rev: int = Field(default=0, ge=0)
    more: bool = False
    chats: list[MirrorChat] = Field(max_length=100)
    gone: list[Id]


class MirrorSync(MirrorChanges):
    """Lo que cambió acá, y desde qué número se quiere lo de allá."""

    since: int = Field(ge=0)
    #: Los teléfonos que siguen emparejados con la PC; sin esto, no se quita ninguno.
    phones: list[Id] | None = None


class PhoneCode(BaseModel):
    """Para qué teléfono de la PC es el código."""

    phone: Id
