# SPDX-License-Identifier: AGPL-3.0-or-later
"""pasport_server.main:app — one process for /v1/registry, /v1/site, /v1/relay and the web build (SPEC §8)."""
import logging
import time
from typing import Optional

from fastapi import FastAPI, Request
from fastapi.exceptions import RequestValidationError
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import JSONResponse
from fastapi.staticfiles import StaticFiles
from starlette.exceptions import HTTPException as StarletteHTTPException
from starlette.routing import Match

from . import config, db
from .registry import router as registry_router
from .relay import router as relay_router
from .site import router as site_router

VERSION = "0.1.0"
SPA_ROUTES = {"", "wallet", "board", "v", "site"}

SECURITY_HEADERS = [
    (b"content-security-policy",
     b"default-src 'self'; img-src 'self' data: blob:; connect-src 'self'; script-src 'self'; "
     b"style-src 'self' 'unsafe-inline'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'"),
    (b"referrer-policy", b"no-referrer"),
    (b"x-content-type-options", b"nosniff"),
    (b"permissions-policy", b"camera=(self)"),
]

STATUS_CODES = {400: "BAD_REQUEST", 401: "UNAUTHORIZED", 403: "FORBIDDEN", 404: "NOT_FOUND",
                405: "METHOD_NOT_ALLOWED", 409: "CONFLICT", 410: "GONE", 413: "TOO_LARGE",
                429: "RATE_LIMITED", 502: "UPSTREAM", 503: "UNAVAILABLE"}

access_log = logging.getLogger("pasport.access")


class ApiError(Exception):
    """Raise from a route to answer {"error": {"code", "message"}} with this status."""

    def __init__(self, status: int, code: str, message: str = ""):
        self.status, self.code, self.message = status, code, message


def error_response(status: int, code: str, message: str = "") -> JSONResponse:
    return JSONResponse({"error": {"code": code, "message": message}}, status_code=status)


class AccessLog:
    """Logs method, route template, status and duration. Never the body, query, headers or IP (SPEC §8.5)."""

    def __init__(self, app, routes):
        self.app, self.routes = app, routes

    def template(self, scope) -> str:
        for route in self.routes:
            match, _ = route.matches(scope)
            if match == Match.FULL:
                return getattr(route, "path", "") or "/*"
        return "<unmatched>"

    async def __call__(self, scope, receive, send):
        if scope["type"] != "http":
            return await self.app(scope, receive, send)
        start, status = time.monotonic(), 500

        async def send_status(message):
            nonlocal status
            if message["type"] == "http.response.start":
                status = message["status"]
            await send(message)

        try:
            await self.app(scope, receive, send_status)
        finally:
            access_log.info("%s %s %d %.0fms", scope["method"], self.template(scope), status,
                            (time.monotonic() - start) * 1000)


class SecurityHeaders:
    def __init__(self, app):
        self.app = app

    async def __call__(self, scope, receive, send):
        if scope["type"] != "http":
            return await self.app(scope, receive, send)

        async def send_headers(message):
            if message["type"] == "http.response.start":
                message.setdefault("headers", [])
                message["headers"] = list(message["headers"]) + SECURITY_HEADERS
            await send(message)

        await self.app(scope, receive, send_headers)


class WebApp(StaticFiles):
    """The web build; client routes of the single-page app fall back to index.html."""

    async def get_response(self, path, scope):
        try:
            return await super().get_response(path, scope)
        except StarletteHTTPException as exc:
            if exc.status_code == 404 and path.split("/", 1)[0] in SPA_ROUTES:
                return await super().get_response("index.html", scope)
            raise


def create_app(settings: Optional[config.Settings] = None) -> FastAPI:
    settings = settings or config.load()
    db.init_all(settings.data_dir)
    if not access_log.handlers:
        handler = logging.StreamHandler()
        handler.setFormatter(logging.Formatter("%(asctime)s %(message)s"))
        access_log.addHandler(handler)
        access_log.setLevel(logging.INFO)
        access_log.propagate = False

    app = FastAPI(title="Pasport", version=VERSION, docs_url=None, redoc_url=None, openapi_url=None)
    app.state.settings = settings

    @app.exception_handler(ApiError)
    async def _api_error(_request: Request, exc: ApiError):
        return error_response(exc.status, exc.code, exc.message)

    @app.exception_handler(StarletteHTTPException)
    async def _http_error(_request: Request, exc: StarletteHTTPException):
        return error_response(exc.status_code, STATUS_CODES.get(exc.status_code, f"HTTP_{exc.status_code}"))

    @app.exception_handler(RequestValidationError)
    async def _validation_error(_request: Request, _exc: RequestValidationError):
        # never echo the input back: it may hold a claim code or a token
        return error_response(400, "BAD_REQUEST", "invalid request")

    @app.get("/v1/health")
    def health():
        dbs = db.health(settings.data_dir)
        return {"ok": all(dbs.values()), "version": VERSION, "dbs": dbs}

    @app.get("/v1/time")
    def unix_time():
        return {"unix": int(time.time())}

    app.include_router(registry_router)
    app.include_router(site_router)
    app.include_router(relay_router)

    if settings.web_dist.is_dir():
        app.mount("/", WebApp(directory=settings.web_dist, html=True), name="web")

    if settings.public_origin:
        app.add_middleware(
            CORSMiddleware, allow_origins=[settings.public_origin], allow_methods=["GET", "POST", "PUT", "DELETE"],
            allow_headers=["Authorization", "Content-Type", "X-Share-TTL-Days", "X-Share-Max-Views", "X-Delete-Token"])
    app.add_middleware(SecurityHeaders)
    app.add_middleware(AccessLog, routes=app.router.routes)
    return app


app = create_app()
