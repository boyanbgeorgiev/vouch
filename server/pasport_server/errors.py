# SPDX-License-Identifier: AGPL-3.0-or-later
"""{"error": {"code", "message"}} for every error (SPEC §8.3)."""
from fastapi.responses import JSONResponse

STATUS_CODES = {400: "BAD_REQUEST", 401: "UNAUTHORIZED", 403: "FORBIDDEN", 404: "NOT_FOUND",
                405: "METHOD_NOT_ALLOWED", 409: "CONFLICT", 410: "GONE", 413: "TOO_LARGE",
                429: "RATE_LIMITED", 502: "UPSTREAM", 503: "UNAVAILABLE"}


class ApiError(Exception):
    """Raise from a route to answer {"error": {"code", "message"}} with this status."""

    def __init__(self, status: int, code: str = "", message: str = ""):
        super().__init__(code)
        self.status = status
        self.code = code or STATUS_CODES.get(status, f"HTTP_{status}")
        self.message = message


def error_response(status: int, code: str, message: str = "") -> JSONResponse:
    return JSONResponse({"error": {"code": code, "message": message}}, status_code=status)
