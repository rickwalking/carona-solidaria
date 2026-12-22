"""The public legal pages."""

import re

import pytest

from app.main import create_app
from tests.helpers.http import client_for
from tests.helpers.settings import make_settings

PATHS = ["/account-deletion", "/privacy", "/terms"]


@pytest.mark.parametrize("path", PATHS)
async def test_page_is_public_marked_as_a_draft_and_names_the_church(path: str) -> None:
    async with client_for(create_app(make_settings(church_name="Igreja <A> & B"))) as client:
        response = await client.get(path)
    assert response.status_code == 200
    assert response.headers["content-type"] == "text/html; charset=utf-8"
    assert "default-src 'none'" in response.headers["content-security-policy"]
    page = response.text
    assert '<html lang="pt-BR">' in page
    assert "RASCUNHO" in page
    assert "Igreja &lt;A&gt; &amp; B" in page
    assert "<A>" not in page
    assert '<a href="mailto:contato@church.test">contato@church.test</a>' in page
    assert not re.search(r"\$\w", page)
    assert set(re.findall(r'href="(/[^"]*)"', page)) <= set(PATHS)


@pytest.mark.parametrize(
    ("contact", "shown"),
    [("tel:+551133334444", "+551133334444"), ("https://wa.me/55", "https://wa.me/55")],
)
async def test_other_kinds_of_contact(contact: str, shown: str) -> None:
    settings = make_settings(church_support_contact=contact)
    async with client_for(create_app(settings)) as client:
        page = (await client.get("/terms")).text
    assert f'<a href="{contact}">{shown}</a>' in page


def test_pages_are_not_in_the_api_contract() -> None:
    assert not set(PATHS) & set(create_app().openapi()["paths"])
