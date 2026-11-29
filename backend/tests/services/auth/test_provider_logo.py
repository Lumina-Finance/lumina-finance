"""The logo a provider added by code brings, checked when the provider is added"""

import hashlib

import pytest

from app.services.auth import sign_in_providers
from app.services.auth.provider_logo import MAX_PROVIDER_LOGO_BYTES, read_provider_logo
from app.services.auth.sign_in_providers import logo_for, logo_url_for
from tests.routes.support.oidc_helpers import (  # noqa: F401  (a fixture every test here runs under)
    empty_sign_in_registry,
    register_example_provider,
)

PNG = b"\x89PNG\r\n\x1a\n" + b"png-body"
WEBP = b"RIFF\x08\x00\x00\x00WEBPbody"
SVG = b'<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>'


def _write(tmp_path, content: bytes, name: str = "logo.png"):
    """Write a logo file and return its path"""
    path = tmp_path / name
    path.write_bytes(content)
    return path


def test_a_png_is_read_with_its_type_and_a_version_of_its_bytes(tmp_path):
    """The version is the start of the bytes' digest, so it changes whenever the image does"""
    logo = read_provider_logo("example", _write(tmp_path, PNG))

    assert (logo.content, logo.media_type) == (PNG, "image/png")
    assert logo.version == hashlib.sha256(PNG).hexdigest()[:16]


def test_a_webp_is_read_with_its_type(tmp_path):
    """A WebP image is one of the two types taken"""
    assert read_provider_logo("example", _write(tmp_path, WEBP, "logo.webp")).media_type == "image/webp"


def test_the_type_comes_from_the_bytes_and_not_the_name(tmp_path):
    """A PNG named as a WebP is served as the PNG it is"""
    assert read_provider_logo("example", _write(tmp_path, PNG, "logo.webp")).media_type == "image/png"


@pytest.mark.parametrize(
    "content",
    [SVG, b"", b"RIFF\x08\x00\x00\x00WAVEbody", b"\x00\x00\x00\x00\x08\x00\x00\x00WEBPbody", b"GIF89a-body", b"\x89PNG"],
    ids=["svg", "empty", "riff-that-is-not-webp", "webp-without-riff", "gif", "truncated-png-signature"],
)
def test_any_other_content_is_refused_whatever_the_name(tmp_path, content):
    """An SVG can carry script and is never accepted, even named as a PNG"""
    with pytest.raises(RuntimeError, match="'example' logo must be a PNG or WebP image, and an SVG is not accepted"):
        read_provider_logo("example", _write(tmp_path, content))


def test_a_file_of_exactly_the_limit_is_read(tmp_path):
    """The limit is inclusive, so a logo of 64 KB is taken"""
    content = PNG + b"x" * (MAX_PROVIDER_LOGO_BYTES - len(PNG))

    assert len(read_provider_logo("example", _write(tmp_path, content)).content) == MAX_PROVIDER_LOGO_BYTES


def test_a_file_one_byte_over_the_limit_is_refused(tmp_path):
    """The check reads past the limit by one byte, so a larger file is refused rather than cut short"""
    content = PNG + b"x" * (MAX_PROVIDER_LOGO_BYTES - len(PNG) + 1)

    with pytest.raises(RuntimeError, match="'example' logo must be at most 64 KB"):
        read_provider_logo("example", _write(tmp_path, content))


def test_a_file_that_cannot_be_read_is_refused(tmp_path):
    """A missing file stops startup instead of leaving a provider with no mark"""
    with pytest.raises(RuntimeError, match="'example' logo cannot be read"):
        read_provider_logo("example", tmp_path / "missing.png")


def test_a_provider_added_with_a_logo_serves_its_checked_bytes_from_memory(tmp_path):
    """The bytes are held from the check, so deleting the file leaves the logo served as it was"""
    path = _write(tmp_path, PNG)
    register_example_provider(logo_path=path)
    path.unlink()

    logo = logo_for("example")

    assert logo is not None
    assert logo.content == PNG
    assert logo_url_for("example") == f"/auth/oidc/providers/example/logo?v={logo.version}"


def test_a_provider_with_a_bad_logo_is_not_added(tmp_path):
    """A logo that fails its check stops the provider from registering at all"""
    with pytest.raises(RuntimeError, match="logo must be a PNG or WebP image"):
        register_example_provider(logo_path=_write(tmp_path, SVG))

    assert sign_in_providers.registered_providers() == []
    assert logo_for("example") is None
