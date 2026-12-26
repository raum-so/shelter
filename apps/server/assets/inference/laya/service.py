"""Single-process CPU inference for short text. Never log request bodies."""
import asyncio
import os
import secrets

from fastapi import FastAPI, HTTPException, Request
from pydantic import BaseModel, ConfigDict, Field, ValidationError
from starlette.concurrency import run_in_threadpool


class Classification(BaseModel):
    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True, strict=True)
    text: str = Field(min_length=1, max_length=1500)
    labels: list[str] = Field(min_length=2, max_length=8)


def create_app(model, token):
    if not token.isascii() or not token.isalnum() or len(token) < 32:
        raise ValueError("Set LAYA_TOKEN to a random alphanumeric value of at least 32 characters")
    app = FastAPI(docs_url=None, redoc_url=None, openapi_url=None)
    lock = asyncio.Lock()

    @app.get("/")
    @app.get("/health")
    async def health():
        return {"ready": True}

    @app.post("/classify")
    async def classify(request: Request):
        auth = request.headers.getlist("authorization")
        if len(auth) != 1 or not secrets.compare_digest(auth[0].encode(), f"Bearer {token}".encode()):
            raise HTTPException(401, "Authentication required")
        if request.headers.get("content-type", "").split(";")[0].strip() != "application/json":
            raise HTTPException(415, "Expected JSON")
        body = bytearray()
        async for part in request.stream():
            if len(body) + len(part) > 8192:
                raise HTTPException(413, "Request too large")
            body.extend(part)
        try:
            data = Classification.model_validate_json(body)
        except ValidationError:
            raise HTTPException(422, "Check text and labels") from None
        if any(not label or len(label) > 32 for label in data.labels) or len(set(data.labels)) != len(data.labels):
            raise HTTPException(422, "Use distinct short labels")
        if lock.locked():
            raise HTTPException(429, "Busy", headers={"Retry-After": "1"})
        async with lock:
            question = {"topic": {"type": "choice", "instructions": "Choose the best category for the text.",
                                  "criteria": data.labels}}
            try:
                result = await run_in_threadpool(model.predict, data.text, question)
                answer = result["answers"]["topic"]
                return {"label": answer["choice"], "probabilities": answer["probabilities"]}
            except Exception:
                raise HTTPException(503, "Prediction unavailable") from None

    return app


if __name__ == "__main__":
    import laya
    import uvicorn

    key = os.environ.pop("LAYA_TOKEN", "")
    if not key:
        raise SystemExit("Set LAYA_TOKEN before starting the service")
    agent = laya.load("./model", device="cpu")
    uvicorn.run(create_app(agent, key), host="0.0.0.0", port=int(os.getenv("PORT", "8000")),
                access_log=False, limit_concurrency=16, timeout_keep_alive=5)
