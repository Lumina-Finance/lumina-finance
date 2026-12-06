from app.config.runtime import ALLOWED_ORIGINS


async def test_cross_origin_response_exposes_the_headers_the_client_reads(client):
    """A browser on another origin can read every response header the client depends on

    The bearer challenge tells an expired token from a wrong credential, the attempts count
    drives the lockout warning, and the refused fields mark which connect form fields a bank
    connection refusal is about. A header left out of the list is hidden from a cross-origin
    page without any error, so the warning or the marks silently never show
    """
    # The test environment sets APP_URL, so the CORS layer is installed with it as an origin
    origin = ALLOWED_ORIGINS[0]

    response = await client.get("/health", headers={"Origin": origin})

    exposed = {name.strip().lower() for name in response.headers["access-control-expose-headers"].split(",")}
    assert exposed == {
        "www-authenticate",
        "x-auth-attempts-remaining",
        "x-refused-fields",
        "export-next-part",
        "export-part-index",
        "export-last-part",
        "export-rows-done",
        "export-rows-total",
    }


async def test_cross_origin_preflight_allows_the_header_that_carries_an_export_part(client):
    """A browser on another origin may send the token of the part it asks for, or the export stops after its first part"""
    origin = ALLOWED_ORIGINS[0]

    response = await client.options(
        "/transactions/export",
        headers={"Origin": origin, "Access-Control-Request-Method": "GET", "Access-Control-Request-Headers": "export-part"},
    )

    assert response.status_code == 200
    allowed = {name.strip().lower() for name in response.headers["access-control-allow-headers"].split(",")}
    assert "export-part" in allowed
