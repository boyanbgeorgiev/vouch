# SPDX-License-Identifier: AGPL-3.0-or-later
"""/v1/registry (SPEC §8.3). Routes arrive in S1.2."""
from fastapi import APIRouter

router = APIRouter(prefix="/v1/registry")
