import json
import logging
import re
from pathlib import Path

import httpx
from fastapi import APIRouter, HTTPException
from fastapi.responses import Response

from app.config import config_manager

logger = logging.getLogger(__name__)
router = APIRouter(prefix="/api/hacs")


async def _get_ha_base_url() -> str:
    from app.settings import settings
    if settings.is_addon:
        return settings.hass_url.rstrip("/")
    config = config_manager.load_app_config()
    return config.connection.hass_url.rstrip("/")


async def _get_ha_token() -> str:
    from app.settings import settings
    if settings.is_addon:
        return settings.supervisor_token
    return settings.hass_token


@router.get("/scan")
async def scan_hacs_cards():
    """Scan HA for installed HACS frontend resources."""
    base_url = await _get_ha_base_url()
    token = await _get_ha_token()

    if not token:
        raise HTTPException(status_code=400, detail="No HA token configured")

    # Query HA for lovelace resources (which includes HACS cards)
    async with httpx.AsyncClient() as client:
        try:
            resp = await client.get(
                f"{base_url}/api/lovelace/resources",
                headers={"Authorization": f"Bearer {token}"},
                timeout=10.0,
            )
            if resp.status_code == 200:
                resources = resp.json()
                cards = []
                for res in resources:
                    if res.get("type") == "module":
                        url = res.get("url", "")
                        cards.append({
                            "id": res.get("id"),
                            "url": url,
                            "type": "module",
                            "name": _extract_card_name(url),
                        })
                return {"cards": cards, "count": len(cards)}
            else:
                return {"cards": [], "count": 0, "error": f"HA returned {resp.status_code}"}
        except Exception as e:
            logger.error(f"HACS scan error: {e}")
            raise HTTPException(status_code=502, detail=str(e))


def _extract_card_name(url: str) -> str:
    """Extract a human-readable name from a HACS card URL."""
    # /hacsfiles/mushroom-cards/mushroom.js -> mushroom-cards
    parts = url.split("/")
    for i, part in enumerate(parts):
        if part in ("hacsfiles", "community", "www"):
            if i + 1 < len(parts):
                return parts[i + 1]
    return url.split("/")[-1].replace(".js", "")


# --- HACS resource proxy -------------------------------------------------
#
# The only frontend caller is HacsCardBridge.tsx, which loads the `js_url` of
# a HACS card (as returned by /api/hacs/scan, i.e. a Lovelace "module"
# resource) through `/api/hacs/proxy/<js_url without leading slash>`.
# Relative imports inside such a module resolve against the proxy URL and
# therefore arrive here as well (e.g. `hacsfiles/<card>/chunk-123.js`).
#
# HA serves these static frontend files under two roots only:
#   - `hacsfiles/` : HACS-managed frontend plugins
#   - `local/`     : the HA `www/` folder (older HACS installs use
#                    `local/community/...`, manual installs `local/...`)
# Everything else in HA (`api/...`, `auth/...`, ...) is an authenticated API
# and must never be reachable through this route, because the request is
# sent with the stored HA token or the Supervisor token.
#
# Only frontend asset file types are allowed: the module itself, source maps,
# and the JSON/CSS files some cards import.
_ALLOWED_ROOTS = ("hacsfiles", "local")
_ALLOWED_EXTENSIONS = (".js", ".mjs", ".map", ".json", ".css")
# Plain path segment: no "%", ":", "\\", "?", "#", whitespace or control chars.
_SEGMENT_RE = re.compile(r"^[A-Za-z0-9._~@+-]+$")
_MAX_PATH_LENGTH = 512


def _validate_proxy_path(path: str) -> str | None:
    """Return the normalised path if it may be proxied, else None.

    `path` is already percent-decoded once by Starlette. Any remaining "%"
    (double encoding), backslash, scheme, empty / "." / ".." segment or
    unknown root is rejected, so the upstream URL can only ever point to a
    file below one of the allowed static roots of the configured HA host.
    """
    if not path or len(path) > _MAX_PATH_LENGTH:
        return None
    segments = path.split("/")
    if len(segments) < 2 or segments[0] not in _ALLOWED_ROOTS:
        return None
    for seg in segments:
        if seg in ("", ".", "..") or not _SEGMENT_RE.match(seg):
            return None
    if not segments[-1].lower().endswith(_ALLOWED_EXTENSIONS):
        return None
    return "/".join(segments)


@router.get("/proxy/{path:path}")
async def proxy_hacs_resource(path: str):
    """Proxy a HACS frontend resource (allowlisted static files only) from HA."""
    safe_path = _validate_proxy_path(path)
    if safe_path is None:
        logger.warning("HACS proxy: rejected path %r", path[:200])
        raise HTTPException(status_code=403, detail="Path not allowed")

    base_url = await _get_ha_base_url()
    token = await _get_ha_token()

    if not token:
        raise HTTPException(status_code=400, detail="No HA token configured")

    async with httpx.AsyncClient(follow_redirects=False) as client:
        try:
            resp = await client.get(
                f"{base_url}/{safe_path}",
                headers={"Authorization": f"Bearer {token}"},
                timeout=30.0,
            )
            content_type = resp.headers.get("content-type", "application/javascript")
            return Response(
                content=resp.content,
                status_code=resp.status_code,
                media_type=content_type,
            )
        except Exception as e:
            raise HTTPException(status_code=502, detail=str(e))
