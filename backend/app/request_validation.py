"""Keeps the answer to a refused request small, and free of the values the request sent

FastAPI answers a refused request with each error's input, the value that failed. That value can be a
password, a bank account number or the whole body, and it comes back once for every error. So an error
here says only what kind it is, where it sits and why. The place and the reason can quote the request
too, such as a key no schema knows, so both are cut short, and one answer holds a limited number of errors
"""

from fastapi import Request
from fastapi.exceptions import RequestValidationError
from fastapi.responses import JSONResponse

# Room for the fullest import rule with everything in it wrong: three errors for each of its 100
# conditions, and one for its merchant, its category and each of its 32 tags
MAX_ERRORS = 350

# Longer than any field name, and deeper than any field sits
MAX_LOCATION_PART_LENGTH = 64
MAX_LOCATION_PARTS = 20

# Longer than any message the app writes itself
MAX_MESSAGE_LENGTH = 500


async def handle_request_validation_error(request: Request, exc: RequestValidationError) -> JSONResponse:
    """Answer 422 with the kind, place and reason of each error, and never its input

    Args:
        request: The refused request
        exc: The validation failure

    Returns:
        The 422 response
    """
    errors = [
        {
            "type": error["type"],
            "loc": [_shorten(part, MAX_LOCATION_PART_LENGTH) if isinstance(part, str) else part for part in error["loc"][:MAX_LOCATION_PARTS]],
            "msg": _shorten(error["msg"], MAX_MESSAGE_LENGTH),
        }
        for error in exc.errors()[:MAX_ERRORS]
    ]
    return JSONResponse(status_code=422, content={"detail": errors})


def _shorten(text: str, max_length: int) -> str:
    """Return a text cut to a length, with a question mark for each character no answer can carry

    JSON can spell half of a character pair on its own, which the parser accepts and UTF-8 has no bytes for

    Args:
        text: The text to cut
        max_length: The most characters to keep

    Returns:
        The text as an answer can carry it
    """
    return text[:max_length].encode(errors="replace").decode()
