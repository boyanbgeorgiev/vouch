# SPDX-License-Identifier: AGPL-3.0-or-later
"""pasport_server.main:app — one process for /v1/registry, /v1/site, /v1/relay and the web build (SPEC §8)."""
import asyncio
import contextlib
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

from . import clock, config, db, mqtt
from .errors import STATUS_CODES, ApiError, error_response
from .registry import router as registry_router
from .demo import Demo
from .demo import router as demo_router
from .links import router as links_router
from .relay import router as relay_router
from .site import router as site_router

VERSION = "0.1.0"
SPA_ROUTES = {"", "wallet", "board", "v", "site", "stage", "pitch"}

SECURITY_HEADERS = [
    (b"content-security-policy",
     b"default-src 'self'; img-src 'self' data: blob:; connect-src 'self'; script-src 'self'; "
     b"style-src 'self' 'unsafe-inline'; object-src 'none'; base-uri 'none'; frame-ancestors 'self'; frame-src 'self'; "
     # D-07 (accepted): not in §8.5. qr-scanner (§10.2) starts its decoder as a blob: worker where the browser has
     # no BarcodeDetector (iOS Safari); without this the wallet's scanner is blocked there.
     b"worker-src 'self' blob:"),
    (b"referrer-policy", b"no-referrer"),
    (b"x-content-type-options", b"nosniff"),
    (b"permissions-policy", b"camera=(self)"),
]

access_log = logging.getLogger("pasport.access")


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


MAX_JSON = 64 * 1024
MAX_SHARE = 2 * 1024 * 1024


class BodyLimit:
    """413 for bodies over SPEC §8.5: a share up to 2 MiB, everything else up to 64 KiB (batches are far smaller)."""

    def __init__(self, app):
        self.app = app

    async def __call__(self, scope, receive, send):
        if scope["type"] != "http":
            return await self.app(scope, receive, send)
        limit = MAX_SHARE if scope["path"] == "/v1/relay/shares" else MAX_JSON
        declared = dict(scope.get("headers") or []).get(b"content-length")
        if declared is not None and declared.isdigit() and int(declared) > limit:
            return await error_response(413, "TOO_LARGE", "request body too large")(scope, receive, send)
        seen = 0

        async def counted():
            nonlocal seen
            message = await receive()
            if message["type"] == "http.request":
                seen += len(message.get("body", b""))
                if seen > limit:
                    raise _TooLarge()
            return message

        try:
            await self.app(scope, counted, send)
        except _TooLarge:
            await error_response(413, "TOO_LARGE", "request body too large")(scope, receive, send)


class _TooLarge(Exception):
    pass


async def housekeeping(settings) -> None:
    """Every 60 s (§8.2): old inbox items, expired shares, tsa_log over 30 days."""
    while True:
        try:
            await asyncio.to_thread(db.cleanup, settings.data_dir, clock.now(), settings.inbox_ttl_h)
        except Exception as e:  # keep the loop alive; the next run tries again
            access_log.warning("cleanup failed (%s)", type(e).__name__)
        await asyncio.sleep(60)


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

    @contextlib.asynccontextmanager
    async def lifespan(_app: FastAPI):
        tasks = [asyncio.create_task(housekeeping(settings))]
        if settings.mqtt_password:
            tasks.append(asyncio.create_task(mqtt.run(settings)))
        _app.state.demo.resume()
        try:
            yield
        finally:
            await _app.state.demo.stop_task()
            for task in tasks:
                task.cancel()
                with contextlib.suppress(asyncio.CancelledError):
                    await task

    app = FastAPI(title="Pasport", version=VERSION, docs_url=None, redoc_url=None, openapi_url=None,
                  lifespan=lifespan)
    app.state.settings = settings
    app.state.demo = Demo(settings)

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
    app.include_router(demo_router)
    app.include_router(links_router)

    if settings.web_dist.is_dir():
        app.mount("/", WebApp(directory=settings.web_dist, html=True), name="web")

    if settings.public_origin:
        app.add_middleware(
            CORSMiddleware, allow_origins=[settings.public_origin], allow_methods=["GET", "POST", "PUT", "DELETE"],
            allow_headers=["Authorization", "Content-Type", "X-Share-TTL-Days", "X-Share-Max-Views", "X-Delete-Token"])
    app.add_middleware(BodyLimit)
    app.add_middleware(SecurityHeaders)
    app.add_middleware(AccessLog, routes=app.router.routes)
    return app


app = create_app()
