"""The bundled proxy's port and trust settings, read from its file since the test environment has no Caddy to run"""

import re
from pathlib import Path

_CADDYFILE = Path(__file__).parents[2] / "docker" / "Caddyfile"


def test_the_web_server_listens_on_a_port_an_unprivileged_user_can_open():
    """Some hosts refuse ports below 1024 to the app's user, and the container then fails to start"""
    ports = re.findall(r"^:(\d+) \{", _CADDYFILE.read_text(), re.MULTILINE)

    assert ports
    assert all(int(port) >= 1024 for port in ports)


def test_only_named_proxies_are_trusted_and_read_from_the_trusted_end():
    """No proxy is trusted unless TRUSTED_PROXIES names it, and a client's forged value never wins"""
    servers = re.search(r"servers \{(.*?)\n\t\}", _CADDYFILE.read_text(), re.DOTALL).group(1).split("\n")

    assert "\t\ttrusted_proxies static {$TRUSTED_PROXIES}" in servers
    assert "\t\ttrusted_proxies_strict" in servers
