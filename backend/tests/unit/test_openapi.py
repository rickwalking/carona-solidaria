from app.main import create_app


def test_errors_are_documented_as_problem_json() -> None:
    schema = create_app().openapi()
    problem = {"application/problem+json": {"schema": {"$ref": "#/components/schemas/Problem"}}}
    assert schema["paths"]["/ready"]["get"]["responses"]["503"]["content"] == problem
    assert schema["paths"]["/api/v1/config"]["get"]["responses"]["422"]["content"] == problem
    assert not {"HTTPValidationError", "ValidationError"} & set(schema["components"]["schemas"])


def test_schema_and_docs_are_not_served() -> None:
    app = create_app()
    assert (app.openapi_url, app.docs_url and app.openapi_url) == (None, None)
