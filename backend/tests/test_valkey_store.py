"""The ValKey store keeps a cache from ever failing or stalling a request

Tests with a healthy server use the real test ValKey. The failure cases use a server that misbehaves
on purpose, since a real one cannot be made to stall mid-reply on demand
"""

import logging
import time
from datetime import timedelta

import pytest

from app import valkey_store as store_module
from app.valkey_store import (
    CHUNK_SIZE,
    DEFAULT_NAMESPACE,
    FAILURE_COOLDOWN_SECONDS,
    OPERATION_TIMEOUT_SECONDS,
    ClusterValkeyStore,
    ValkeyEntry,
    ValkeyStore,
    get_valkey,
    use_valkey,
)
from tests.valkey_fakes import (
    ANSWER,
    LATE,
    NOT_A_REPLY,
    OUT_OF_MEMORY,
    READ_ONLY,
    STALL,
    STILL_LOADING,
    TRICKLE,
    fake_valkey_cluster,
    fake_valkey_server,
    make_tls_certificate,
)

# A bound far above what a timed-out call takes (the operation timeout), and far below the cooldown
# and the seconds a stalled server would hold a call for, so a slow runner cannot fail the test
_CALL_TIME_LIMIT_SECONDS = 2.0

_ONE_HOUR = timedelta(hours=1)

# A cluster command's deadline for the test that shortens it, above the client's own timeout so the
# deadline ends the wait, and well below the time the client takes to give up without one
_SHORT_DEADLINE_SECONDS = 0.3


@pytest.fixture
def clock(monkeypatch):
    """Move the store's clock forward on demand, returning the function that does it"""
    offset = [0.0]
    monkeypatch.setattr(store_module, "monotonic", lambda: time.monotonic() + offset[0])

    def advance(seconds: float) -> None:
        offset[0] += seconds

    return advance


async def _timed(call) -> tuple[object, float]:
    """Await a call, returning its result and how long it took"""
    started_at = time.monotonic()
    result = await call
    return result, time.monotonic() - started_at


async def test_values_round_trip_under_their_keys(each_valkey_store):
    """Each stored value comes back under its key, and a key never stored is left out

    How long ValKey holds each entry is checked through the exchange rate cache's lifetime table
    """
    await each_valkey_store.set_many(
        [
            ValkeyEntry("short", b"1.25", timedelta(minutes=5)),
            ValkeyEntry("long", b"missing", timedelta(days=180)),
        ]
    )

    found = await each_valkey_store.get_many(["short", "long", "absent"])

    assert found == {"short": b"1.25", "long": b"missing"}


async def test_keep_existing_leaves_a_stored_value_and_a_plain_set_replaces_it(each_valkey_store):
    """A value written to keep what is there never overwrites it, while an ordinary write does"""
    await each_valkey_store.set_many([ValkeyEntry("rate", b"1.25", _ONE_HOUR)])

    await each_valkey_store.set_many(
        [ValkeyEntry("rate", b"missing", _ONE_HOUR), ValkeyEntry("new", b"missing", _ONE_HOUR)], keep_existing=True
    )
    assert await each_valkey_store.get_many(["rate", "new"]) == {"rate": b"1.25", "new": b"missing"}

    await each_valkey_store.set_many([ValkeyEntry("rate", b"1.5", _ONE_HOUR)])
    assert await each_valkey_store.get_many(["rate"]) == {"rate": b"1.5"}


async def test_a_scored_set_keeps_the_latest_score_trims_on_read_and_expires_as_a_whole(each_valkey_store):
    """A member added again moves to its new score, a read drops the members below the minimum for good, and a missing set is empty"""
    await each_valkey_store.add_to_scored_set("pairs", "USD/CAD", 100, timedelta(seconds=100))
    await each_valkey_store.add_to_scored_set("pairs", "EUR/CAD", 200, _ONE_HOUR)
    await each_valkey_store.add_to_scored_set("pairs", "GBP/CAD", 300, _ONE_HOUR)
    await each_valkey_store.add_to_scored_set("pairs", "USD/CAD", 400, _ONE_HOUR)

    assert await each_valkey_store.get_scored_set("pairs", min_score=0) == ["EUR/CAD", "GBP/CAD", "USD/CAD"]
    assert await each_valkey_store.get_scored_set("pairs", min_score=300) == ["GBP/CAD", "USD/CAD"]
    assert await each_valkey_store.get_scored_set("pairs", min_score=0) == ["GBP/CAD", "USD/CAD"], "a read removes what it trimmed"
    assert await each_valkey_store.get_scored_set("other", min_score=0) == []
    left_ms = await each_valkey_store.client.pttl(each_valkey_store.namespace + "pairs")
    assert timedelta(minutes=59) < timedelta(milliseconds=left_ms) <= _ONE_HOUR


async def test_namespaces_keep_one_store_from_reading_anothers_keys(each_valkey_store):
    """Two stores on one ValKey with different namespaces do not see each other's entries"""
    other = type(each_valkey_store)(each_valkey_store.client, namespace=each_valkey_store.namespace + "other:")
    await each_valkey_store.set_many([ValkeyEntry("rate", b"1.25", _ONE_HOUR)])

    assert await other.get_many(["rate"]) == {}


async def test_more_keys_than_one_chunk_all_round_trip(each_valkey_store):
    """A range longer than a chunk is read and written in several commands without losing a key

    On a cluster the keys also sit in different slots, so one read has to go to several machines
    """
    keys = [f"day-{index}" for index in range(CHUNK_SIZE * 2 + 1)]
    await each_valkey_store.set_many([ValkeyEntry(key, key.encode(), _ONE_HOUR) for key in keys])

    found = await each_valkey_store.get_many(keys)

    assert found == {key: key.encode() for key in keys}


async def test_a_pool_that_cannot_be_built_logs_a_warning_and_runs_without_the_cache(monkeypatch, caplog):
    """The server starts when the client rejects the address, with no cache and a warning that omits it"""
    calls = []

    def refuse(url, namespace=DEFAULT_NAMESPACE):
        calls.append(url)
        raise ValueError("the client did not like this")

    monkeypatch.setattr(store_module, "VALKEY_URL", "valkey://:hunter2@cache.example.test:6379")
    monkeypatch.setattr(ValkeyStore, "from_url", refuse)

    with caplog.at_level(logging.WARNING, logger="app.valkey_store"):
        async with use_valkey() as published:
            assert published is None
            assert get_valkey() is None

    assert len(calls) == 1
    assert "ValueError" in caplog.text
    assert "hunter2" not in caplog.text


async def test_no_configured_address_publishes_no_store(monkeypatch):
    """Without VALKEY_URL nothing connects and the app asks the provider on every read"""
    monkeypatch.setattr(store_module, "VALKEY_URL", None)

    async with use_valkey() as published:
        assert published is None
        assert get_valkey() is None


async def test_a_stalled_server_is_a_miss_then_skipped_until_the_cooldown_ends(clock):
    """A server that never answers costs one timeout, then no connection until the cooldown ends

    After it, a server that answers is read again and gives the right value for the key asked
    """
    async with fake_valkey_server(STALL, ANSWER) as server:
        store = ValkeyStore.from_url(server.url, namespace="t:")
        try:
            found, read_seconds = await _timed(store.get_many(["a"]))
            assert found == {}
            assert OPERATION_TIMEOUT_SECONDS <= read_seconds < _CALL_TIME_LIMIT_SECONDS
            assert server.connections == 1

            _, write_seconds = await _timed(store.set_many([ValkeyEntry("a", b"1.25", _ONE_HOUR)]))
            found, skipped_seconds = await _timed(store.get_many(["a"]))
            assert write_seconds < OPERATION_TIMEOUT_SECONDS
            assert found == {}
            assert skipped_seconds < OPERATION_TIMEOUT_SECONDS
            assert server.connections == 1

            clock(FAILURE_COOLDOWN_SECONDS + 1)
            assert await store.get_many(["b"]) == {"b": b"t:b"}
            assert server.connections == 2
        finally:
            await store.aclose()


async def test_a_timed_out_call_never_hands_its_late_reply_to_the_next_call(clock):
    """With one connection in the pool, a reply that arrives after its call gave up is not read as the next answer

    The first connection answers 'a' only after the client has given up. A pool that kept that
    connection would read the late reply for 'a' as the answer to 'b'
    """
    async with fake_valkey_server(LATE, ANSWER) as server:
        store = ValkeyStore.from_url(server.url, namespace="t:")
        store.client.connection_pool.max_connections = 1
        try:
            assert await store.get_many(["a"]) == {}

            clock(FAILURE_COOLDOWN_SECONDS + 1)
            assert await store.get_many(["b"]) == {"b": b"t:b"}
            assert server.connections == 2
        finally:
            await store.aclose()


async def test_a_reply_trickling_in_a_byte_at_a_time_is_a_miss_within_the_time_limit():
    """A server that sends each byte in time but takes too long overall cannot hold a call past the limit"""
    async with fake_valkey_server(TRICKLE) as server:
        store = ValkeyStore.from_url(server.url, namespace="t:")
        try:
            found, seconds = await _timed(store.get_many(["a-key-long-enough-to-trickle-past-the-limit"]))
        finally:
            await store.aclose()

    assert found == {}
    assert OPERATION_TIMEOUT_SECONDS <= seconds < _CALL_TIME_LIMIT_SECONDS


@pytest.mark.parametrize("reply", [OUT_OF_MEMORY, STILL_LOADING, READ_ONLY, NOT_A_REPLY], ids=["oom", "loading", "readonly", "garbage"])
async def test_an_error_reply_is_a_miss_and_a_skipped_write_and_starts_the_cooldown(reply):
    """A server that answers with an error, or with bytes that are no reply, never raises into the request"""
    async with fake_valkey_server(reply) as server:
        store = ValkeyStore.from_url(server.url, namespace="t:")
        try:
            assert await store.get_many(["a"]) == {}
            await store.set_many([ValkeyEntry("a", b"1.25", _ONE_HOUR)])
            assert await store.get_many(["a"]) == {}
            commands_sent = len(server.data_commands)
            connections = server.connections
        finally:
            await store.aclose()

    # Some replies fail the client's setup on connecting, before any read is sent. Either way the
    # cooldown held the later calls back, so the server saw one connection and at most the first read
    assert commands_sent <= 1
    assert connections == 1


async def test_an_error_that_is_not_the_clients_own_is_still_a_miss_and_a_skipped_write_and_starts_the_cooldown():
    """Whatever a client call raises, not only the client's own errors, stays inside the best-effort boundary

    The real client passes through errors from its socket, TLS and reply parser. This one raises a
    RuntimeError from mget and from the pipeline's execute, which no error-reply test reaches
    """
    calls: list[str] = []

    class BrokenPipeline:
        async def __aenter__(self):
            return self

        async def __aexit__(self, *exc_info):
            return False

        def set(self, *args, **kwargs):
            pass

        def zadd(self, *args, **kwargs):
            pass

        def pexpire(self, *args, **kwargs):
            pass

        def zremrangebyscore(self, *args, **kwargs):
            pass

        def zrange(self, *args, **kwargs):
            pass

        async def execute(self):
            calls.append("execute")
            raise RuntimeError("not a ValKey error")

    class BrokenClient:
        async def mget(self, keys):
            calls.append("mget")
            raise RuntimeError("not a ValKey error")

        def pipeline(self, transaction):
            return BrokenPipeline()

    reading = ValkeyStore(BrokenClient(), namespace="t:")
    assert await reading.get_many(["a"]) == {}
    assert await reading.get_many(["a"]) == {}
    assert calls == ["mget"]

    calls.clear()
    writing = ValkeyStore(BrokenClient(), namespace="t:")
    await writing.set_many([ValkeyEntry("a", b"1.25", _ONE_HOUR)])
    await writing.set_many([ValkeyEntry("a", b"1.25", _ONE_HOUR)])
    assert calls == ["execute"]

    calls.clear()
    recording = ValkeyStore(BrokenClient(), namespace="t:")
    await recording.add_to_scored_set("pairs", "USD/CAD", 100, _ONE_HOUR)
    await recording.add_to_scored_set("pairs", "USD/CAD", 100, _ONE_HOUR)
    assert await recording.get_scored_set("pairs", min_score=0) is None
    assert calls == ["execute"], "the first failure starts the cooldown, so the later write and the read never reach ValKey"

    calls.clear()
    listing = ValkeyStore(BrokenClient(), namespace="t:")
    assert await listing.get_scored_set("pairs", min_score=0) is None, "a failed read is unknown, never an empty set"
    assert await listing.get_scored_set("pairs", min_score=0) is None
    await listing.add_to_scored_set("pairs", "USD/CAD", 100, _ONE_HOUR)
    assert calls == ["execute"], "a failed read starts the cooldown too, so the later read and write never reach ValKey"


async def test_a_server_that_is_not_there_is_a_miss_and_a_skipped_write():
    """Nothing listening on the address is the same as an empty cache"""
    async with fake_valkey_server(ANSWER) as server:
        url = server.url

    store = ValkeyStore.from_url(url, namespace="t:")
    try:
        found, read_seconds = await _timed(store.get_many(["a"]))
        await store.set_many([ValkeyEntry("a", b"1.25", _ONE_HOUR)])
    finally:
        await store.aclose()

    assert found == {}
    assert read_seconds < _CALL_TIME_LIMIT_SECONDS


async def test_keys_in_different_slots_are_written_and_read_on_each_machine_holding_them():
    """A read of keys that a cluster keeps on two machines asks both, as one command may not span them"""
    keys = [f"day-{index}" for index in range(40)]
    async with fake_valkey_cluster() as cluster:
        store = ClusterValkeyStore.from_url(cluster.url, namespace="t:")
        try:
            await store.set_many([ValkeyEntry(key, key.encode(), _ONE_HOUR) for key in keys])
            found = await store.get_many(keys)
        finally:
            await store.aclose()

    assert found == {key: key.encode() for key in keys}
    assert {machine for machine, command in cluster.commands if command[0] == b"MGET"} == {0, 1}, "each machine was asked for its own keys"


async def test_a_cluster_address_with_a_tls_scheme_connects_over_tls_to_a_server_whose_certificate_is_trusted(tmp_path, monkeypatch):
    """The client checks the server's certificate, so a cluster whose certificate is not trusted is an empty cache"""
    context, certificate = make_tls_certificate(tmp_path)
    async with fake_valkey_cluster(ssl_context=context) as cluster:
        distrusting = ClusterValkeyStore.from_url(cluster.url, namespace="t:")
        try:
            await distrusting.set_many([ValkeyEntry("a", b"1.25", _ONE_HOUR)])
            assert await distrusting.get_many(["a"]) == {}
        finally:
            await distrusting.aclose()
        assert cluster.data == {}, "nothing reached a server that was not trusted"

        monkeypatch.setenv("SSL_CERT_FILE", str(certificate))
        trusting = ClusterValkeyStore.from_url(cluster.url, namespace="t:")
        try:
            await trusting.set_many([ValkeyEntry("a", b"1.25", _ONE_HOUR)])
            assert await trusting.get_many(["a"]) == {"a": b"1.25"}
        finally:
            await trusting.aclose()


async def test_a_cluster_that_stops_answering_is_a_miss_within_the_deadline_then_skipped_until_the_cooldown_ends(clock, monkeypatch):
    """A cluster that stalls costs one deadline, then no command until the cooldown ends, and is read again after it

    The client alone retries a stalled command for well over a second, so a deadline shorter than that
    shows the store is what ends the wait
    """
    async with fake_valkey_cluster() as cluster:
        store = ClusterValkeyStore.from_url(cluster.url, namespace="t:")
        try:
            await store.set_many([ValkeyEntry("a", b"1.25", _ONE_HOUR)])
            assert await store.get_many(["a"]) == {"a": b"1.25"}, "the cluster answers before it stalls"

            monkeypatch.setattr(store_module, "CLUSTER_COMMAND_DEADLINE_SECONDS", _SHORT_DEADLINE_SECONDS)
            cluster.data_mode = STALL
            found, read_seconds = await _timed(store.get_many(["a"]))
            assert found == {}
            assert read_seconds < _SHORT_DEADLINE_SECONDS * 3
            commands_sent = len(cluster.commands)

            await store.set_many([ValkeyEntry("b", b"1.5", _ONE_HOUR)])
            assert await store.get_many(["a"]) == {}
            assert len(cluster.commands) == commands_sent, "the cooldown keeps every later call from reaching the cluster"

            cluster.data_mode = ANSWER
            clock(FAILURE_COOLDOWN_SECONDS + 1)
            assert await store.get_many(["a"]) == {"a": b"1.25"}
        finally:
            await store.aclose()


async def test_a_cluster_error_reply_is_a_miss_and_a_skipped_write_and_starts_the_cooldown():
    """A cluster that answers with an error never raises into the request, and is not asked again at once"""
    async with fake_valkey_cluster(OUT_OF_MEMORY) as cluster:
        store = ClusterValkeyStore.from_url(cluster.url, namespace="t:")
        try:
            assert await store.get_many(["a"]) == {}
            commands_sent = len(cluster.commands)
            await store.set_many([ValkeyEntry("a", b"1.25", _ONE_HOUR)])
            await store.add_to_scored_set("pairs", "USD/CAD", 100, _ONE_HOUR)
            assert await store.get_scored_set("pairs", min_score=0) is None
        finally:
            await store.aclose()

    assert commands_sent >= 1
    assert len(cluster.commands) == commands_sent


async def test_a_cluster_that_is_not_there_is_a_miss_and_a_skipped_write():
    """Nothing listening on the address is the same as an empty cache, and costs no more than a plain server does"""
    async with fake_valkey_cluster() as cluster:
        url = cluster.url

    store = ClusterValkeyStore.from_url(url, namespace="t:")
    try:
        found, read_seconds = await _timed(store.get_many(["a"]))
        await store.set_many([ValkeyEntry("a", b"1.25", _ONE_HOUR)])
    finally:
        await store.aclose()

    assert found == {}
    assert read_seconds < _CALL_TIME_LIMIT_SECONDS


async def test_the_cluster_setting_makes_the_configured_store_a_cluster_store_and_leaving_it_off_keeps_the_plain_one(monkeypatch):
    """The address is read the plain way unless the setting is on, and is closed with the block either way"""
    async with fake_valkey_server(ANSWER) as server:
        monkeypatch.setattr(store_module, "VALKEY_URL", server.url)
        monkeypatch.setattr(store_module, "VALKEY_CLUSTER", False)
        async with use_valkey() as published:
            assert type(published) is ValkeyStore
            assert await published.get_many(["a"]) == {"a": b"lumina:a"}

    async with fake_valkey_cluster() as cluster:
        monkeypatch.setattr(store_module, "VALKEY_URL", cluster.url)
        monkeypatch.setattr(store_module, "VALKEY_CLUSTER", True)
        async with use_valkey() as published:
            assert type(published) is ClusterValkeyStore
            await published.set_many([ValkeyEntry("a", b"1.25", _ONE_HOUR)])
            assert await published.get_many(["a"]) == {"a": b"1.25"}
