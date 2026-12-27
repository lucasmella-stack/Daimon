"""Private, bounded attachments for Agent Kernel runs."""

from __future__ import annotations

import hashlib
import json
import re
import uuid
from pathlib import Path
from typing import Annotated, Any

from fastapi import APIRouter, File, Form, HTTPException, UploadFile

from .paths import data_dir

_ID = re.compile(r"^ctx_[0-9a-f]{32}$")
_IMAGE_TYPES = {"image/png", "image/jpeg", "image/webp"}
_TEXT_TYPES = {
    "application/json",
    "application/x-yaml",
    "application/toml",
    "application/xml",
}
_TEXT_EXTENSIONS = {
    ".c",
    ".cc",
    ".cpp",
    ".css",
    ".csv",
    ".go",
    ".h",
    ".html",
    ".ini",
    ".java",
    ".js",
    ".json",
    ".jsx",
    ".md",
    ".py",
    ".rs",
    ".sh",
    ".sql",
    ".toml",
    ".ts",
    ".tsx",
    ".txt",
    ".xml",
    ".yaml",
    ".yml",
}


class AgentContextError(ValueError):
    pass


class AgentContextStore:
    def __init__(self, root: Path | None = None) -> None:
        self.root = (root or data_dir() / "context").resolve()
        self.root.mkdir(parents=True, exist_ok=True)

    @staticmethod
    def _kind(filename: str, content_type: str) -> str:
        suffix = Path(filename).suffix.lower()
        if content_type in _IMAGE_TYPES:
            return "image"
        if content_type.startswith("text/") or content_type in _TEXT_TYPES:
            if suffix == ".svg":
                raise AgentContextError("SVG attachments are not allowed")
            return "text"
        if suffix in _TEXT_EXTENSIONS and content_type in {
            "",
            "application/octet-stream",
        }:
            return "text"
        raise AgentContextError("only PNG, JPEG, WebP and UTF-8 text are supported")

    @staticmethod
    def _validate_image(content_type: str, data: bytes) -> None:
        valid = (content_type == "image/png" and data.startswith(b"\x89PNG\r\n\x1a\n")) or (
            content_type == "image/jpeg" and data.startswith(b"\xff\xd8\xff")
        )
        if content_type == "image/webp":
            valid = len(data) >= 12 and data[:4] == b"RIFF" and data[8:12] == b"WEBP"
        if not valid:
            raise AgentContextError("image signature does not match its content type")

    def put(self, *, filename: str, content_type: str, data: bytes, tenant_id: str) -> dict:
        name = Path(filename or "attachment").name[:180]
        kind = self._kind(name, content_type)
        limit = 8 * 1024 * 1024 if kind == "image" else 1024 * 1024
        if not data:
            raise AgentContextError("attachment is empty")
        if len(data) > limit:
            raise AgentContextError("image exceeds 8 MiB" if kind == "image" else "text exceeds 1 MiB")
        if kind == "image":
            self._validate_image(content_type, data)
        else:
            try:
                data.decode("utf-8")
            except UnicodeDecodeError as exc:
                raise AgentContextError("text attachment must be UTF-8") from exc
        attachment_id = f"ctx_{uuid.uuid4().hex}"
        checksum = hashlib.sha256(data).hexdigest()
        metadata = {
            "id": attachment_id,
            "name": name,
            "content_type": content_type or "text/plain",
            "kind": kind,
            "size": len(data),
            "checksum": checksum,
            "tenant_id": tenant_id,
        }
        (self.root / f"{attachment_id}.blob").write_bytes(data)
        (self.root / f"{attachment_id}.json").write_text(json.dumps(metadata, ensure_ascii=False), encoding="utf-8")
        return metadata

    def get(self, attachment_id: str, *, tenant_id: str = "personal") -> dict[str, Any]:
        if not _ID.fullmatch(attachment_id):
            raise AgentContextError("invalid attachment id")
        metadata_path = self.root / f"{attachment_id}.json"
        try:
            metadata = json.loads(metadata_path.read_text(encoding="utf-8"))
            data = (self.root / f"{attachment_id}.blob").read_bytes()
        except (FileNotFoundError, json.JSONDecodeError) as exc:
            raise AgentContextError("attachment not found") from exc
        if metadata.get("tenant_id") != tenant_id:
            raise AgentContextError("attachment not found")
        if hashlib.sha256(data).hexdigest() != metadata.get("checksum"):
            raise AgentContextError("attachment checksum mismatch")
        return {
            **metadata,
            "path": str(self.root / f"{attachment_id}.blob"),
            "data": data,
        }

    def resolve_many(self, ids: list[str], *, tenant_id: str = "personal") -> list[dict]:
        if len(ids) > 10 or len(set(ids)) != len(ids):
            raise AgentContextError("a run accepts at most 10 distinct attachments")
        attachments = [self.get(item, tenant_id=tenant_id) for item in ids]
        if sum(item["size"] for item in attachments) > 20 * 1024 * 1024:
            raise AgentContextError("attachments exceed the 20 MiB run limit")
        return attachments


def build_agent_context_router(store: AgentContextStore) -> APIRouter:
    router = APIRouter(prefix="/v1/agent-context", tags=["agent-kernel"])

    @router.post("/attachments", status_code=201)
    async def upload_attachment(
        file: Annotated[UploadFile, File()],
        tenant_id: Annotated[str, Form()] = "personal",
    ):
        content_type = (file.content_type or "").lower()
        # Read one byte past the global per-file ceiling to reject before storing.
        data = await file.read(8 * 1024 * 1024 + 1)
        try:
            metadata = store.put(
                filename=file.filename or "attachment",
                content_type=content_type,
                data=data,
                tenant_id=tenant_id,
            )
        except AgentContextError as exc:
            raise HTTPException(status_code=400, detail=str(exc)) from exc
        return {key: value for key, value in metadata.items() if key != "tenant_id"}

    return router
