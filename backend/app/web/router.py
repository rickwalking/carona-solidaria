"""Public pages, readable without an account. The texts are in `pages/*.pt-BR.html`.

They are drafts until a lawyer signs them off (ADR 0009), and say so at the top.
"""

import html
from functools import cache
from pathlib import Path
from string import Template

from fastapi import APIRouter, Request
from fastapi.responses import HTMLResponse

from app.core.settings import ContactUrl, Settings

PAGES = Path(__file__).parent / "pages"
HEADERS = {
    "Cache-Control": "public, max-age=300",
    "Content-Language": "pt-BR",
    # The pages have no scripts, forms or images; the stylesheet is inline.
    "Content-Security-Policy": "default-src 'none'; style-src 'unsafe-inline';"
    " base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
    "Referrer-Policy": "no-referrer",
    "X-Content-Type-Options": "nosniff",
}

# Not part of the API contract: the mobile app opens them in a browser.
pages = APIRouter(include_in_schema=False)


@cache
def _load(name: str) -> Template:
    return Template((PAGES / f"{name}.pt-BR.html").read_text(encoding="utf-8"))


def _contact_text(contact: ContactUrl) -> str:
    """What to show for the link: the address or number itself, or the page's URL."""
    if contact.scheme in ("mailto", "tel"):
        return (contact.path or "").lstrip("/")
    return str(contact)


def _render(name: str, request: Request) -> HTMLResponse:
    settings: Settings = request.app.state.settings
    contact = settings.church_support_contact
    values = {
        "church": settings.church_name,
        "contact_url": str(contact),
        "contact": _contact_text(contact),
        "terms_version": settings.consent_versions.terms,
        "privacy_version": settings.consent_versions.privacy,
    }
    escaped = {key: html.escape(value) for key, value in values.items()}
    body = _load(name).substitute(escaped)
    return HTMLResponse(_load("layout").substitute(escaped, body=body), headers=HEADERS)


@pages.get("/account-deletion")
async def account_deletion(request: Request) -> HTMLResponse:
    return _render("account-deletion", request)


@pages.get("/privacy")
async def privacy(request: Request) -> HTMLResponse:
    return _render("privacy", request)


@pages.get("/terms")
async def terms(request: Request) -> HTMLResponse:
    return _render("terms", request)
