"""OpenAPI document that matches the errors the API really sends."""

from typing import Any

from fastapi import FastAPI

from app.core.errors import PROBLEM_MEDIA_TYPE

_PROBLEM_REF = "#/components/schemas/Problem"
_FASTAPI_ERROR_SCHEMAS = ("HTTPValidationError", "ValidationError")
_ERROR_REFS = (_PROBLEM_REF, "#/components/schemas/HTTPValidationError")


def install_openapi(app: FastAPI) -> None:
    """Publish every error as `Problem` under `application/problem+json`.

    FastAPI documents its own 422 body and has no per-response media type for models.
    """
    generate = app.openapi

    def openapi() -> dict[str, Any]:
        schema = generate()
        for path in schema["paths"].values():
            for operation in path.values():
                for response in operation["responses"].values():
                    content = response.get("content", {})
                    if content.get("application/json", {}).get("schema", {}).get("$ref") in (
                        _ERROR_REFS
                    ):
                        response["content"] = {
                            PROBLEM_MEDIA_TYPE: {"schema": {"$ref": _PROBLEM_REF}}
                        }
        for name in _FASTAPI_ERROR_SCHEMAS:
            schema.get("components", {}).get("schemas", {}).pop(name, None)
        return schema

    app.openapi = openapi  # type: ignore[method-assign]  # FastAPI's documented hook (CS-002)
