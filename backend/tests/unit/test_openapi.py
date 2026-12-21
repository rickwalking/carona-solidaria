import pytest

from app.main import create_app
from tests.helpers.http import client_for
from tests.helpers.settings import make_settings


async def _with_parameter(offer_id: int) -> int:
    return offer_id


def test_errors_are_documented_as_problem_json() -> None:
    app = create_app()
    app.add_api_route("/offers/{offer_id}", _with_parameter)
    schema = app.openapi()
    problem = {"application/problem+json": {"schema": {"$ref": "#/components/schemas/Problem"}}}
    assert schema["paths"]["/ready"]["get"]["responses"]["503"]["content"] == problem
    assert schema["paths"]["/offers/{offer_id}"]["get"]["responses"]["422"]["content"] == problem
    assert not {"HTTPValidationError", "ValidationError"} & set(schema["components"]["schemas"])


@pytest.mark.parametrize("path", ["/openapi.json", "/docs", "/redoc"])
async def test_schema_and_docs_are_not_served(path: str) -> None:
    async with client_for(create_app(make_settings())) as client:
        assert (await client.get(path)).status_code == 404
