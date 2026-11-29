"""The logo a sign-in provider added by code may bring, read and checked once at startup"""

import hashlib
from dataclasses import dataclass
from pathlib import Path

# A logo is drawn at the size of an icon, so a file past this size is not one
MAX_PROVIDER_LOGO_BYTES = 64 * 1024

_PNG_SIGNATURE = b"\x89PNG\r\n\x1a\n"

# How much of the logo's digest the address carries, enough to change whenever the image does
_VERSION_LENGTH = 16


@dataclass(frozen=True)
class ProviderLogo:
    """A checked logo image, held in memory so serving it never reopens the file"""

    content: bytes
    media_type: str
    version: str


def read_provider_logo(slug: str, path: Path) -> ProviderLogo:
    """Read a provider's logo file and check it is a small PNG or WebP image

    The type comes from the file's first bytes, never its name. An SVG is refused whatever its name,
    since it can carry script and the app serves the logo from its own origin

    Args:
        slug: Provider the logo belongs to, named in the failure message
        path: The logo file

    Returns:
        The logo's bytes, media type and a version that changes with them

    Raises:
        RuntimeError: The file cannot be read, is larger than 64 KB, or is not a PNG or WebP image
    """
    try:
        with path.open("rb") as logo_file:
            # One byte past the limit is enough to tell the file is too large
            content = logo_file.read(MAX_PROVIDER_LOGO_BYTES + 1)
    except OSError as error:
        raise RuntimeError(f"Sign-in provider {slug!r} logo cannot be read: {path}") from error
    if len(content) > MAX_PROVIDER_LOGO_BYTES:
        raise RuntimeError(f"Sign-in provider {slug!r} logo must be at most {MAX_PROVIDER_LOGO_BYTES // 1024} KB: {path}")

    if content.startswith(_PNG_SIGNATURE):
        media_type = "image/png"
    elif content[:4] == b"RIFF" and content[8:12] == b"WEBP":
        media_type = "image/webp"
    else:
        raise RuntimeError(f"Sign-in provider {slug!r} logo must be a PNG or WebP image, and an SVG is not accepted: {path}")
    return ProviderLogo(content=content, media_type=media_type, version=hashlib.sha256(content).hexdigest()[:_VERSION_LENGTH])
