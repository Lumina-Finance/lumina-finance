"""Lets the app's server run in a web page, where Python has no threads and no sockets

Pyodide runs the server, and PGlite, PostgreSQL built for the browser, holds the database. PGlite has
one connection and answers each message at once, which is what makes these stand-ins possible:

- greenlet: SQLAlchemy's async layer switches into a greenlet whenever it waits on the database. Here
  each wait is driven to its end on the spot, since the answer is already there
- the socket: asyncpg, unchanged, talks to PGlite through a transport that hands its bytes over
- threads: work the app sends to a thread runs in place
- argon2: the password hash runs on one thread, since the library asks for as many as it has lanes
- the engines: every engine holds its one connection, since PGlite has only one

Install them, with `install()`, before anything imports SQLAlchemy or the app
"""

import asyncio
import base64
import socket
import struct
import sys
import types

from pyodide.ffi import to_js

# The database's host name in the server's settings. Only a connection to it reaches PGlite
DATABASE_HOST = "pglite"

# Replies PGlite gave that a protocol hasn't read yet, as (protocol, bytes), or None when the
# connection closed
_pending: list = []

# The role the one connection acts as, and whether a transaction is open on it, from the status byte of
# the last ReadyForQuery: I when idle, T in a transaction, E in a failed one
_session = {"role": None, "status": b"I"}

# Set by install(): the page's PGlite instance
_database = None


def _flush() -> bool:
    """Hand every waiting reply to its protocol, and return whether there were any"""
    delivered = False
    while _pending:
        protocol, data = _pending.pop(0)
        delivered = True
        if data is None:
            protocol.connection_lost(None)
        else:
            protocol.data_received(data)
    return delivered


def drive(awaitable):
    """Run an awaitable to its end without returning to the event loop

    Every wait inside it is a database reply, which is already waiting, so handing over the replies
    finishes it. Anything else it waits for would never come, and is refused
    """
    iterator = awaitable.__await__()
    send_value = None
    while True:
        try:
            waited = iterator.send(send_value)
        except StopIteration as stop:
            return stop.value
        send_value = None
        if waited is None:
            continue
        while not waited.done():
            if not _flush():
                raise RuntimeError(f"The demo's server would wait forever on {waited!r}")


class _Greenlet:
    """The part of greenlet SQLAlchemy uses, where a child's wait is driven by the parent at once"""

    def __init__(self, run=None, parent=None):
        self.run = run
        self.parent = parent if parent is not None else _greenlet_state["current"]
        self.dead = False

    def switch(self, *args, **kwargs):
        current = _greenlet_state["current"]
        # A child handing its parent something to wait for: wait for it here and hand back the answer
        if current is not self and current.parent is self:
            return drive(args[0])
        # The parent starting the child: run it to its end
        _greenlet_state["current"] = self
        try:
            return self.run(*args, **kwargs)
        finally:
            self.dead = True
            _greenlet_state["current"] = current

    def throw(self, *args):
        raise RuntimeError("The demo's greenlet never pauses, so nothing is thrown into it")


_root = _Greenlet.__new__(_Greenlet)
_root.run = None
_root.parent = None
_root.dead = False
_greenlet_state = {"current": _root}


def _message(kind: bytes, body: bytes) -> bytes:
    """Frame one PostgreSQL protocol message"""
    return kind + struct.pack("!I", len(body) + 4) + body


def _startup_reply() -> bytes:
    """What a server says after a login: signed in, its settings, then ready"""

    def parameter(name, value):
        return _message(b"S", name.encode() + b"\0" + value.encode() + b"\0")

    return (
        _message(b"R", struct.pack("!I", 0))
        + parameter("server_version", "17.5")
        + parameter("client_encoding", "UTF8")
        + parameter("server_encoding", "UTF8")
        + parameter("standard_conforming_strings", "on")
        + parameter("integer_datetimes", "on")
        + parameter("DateStyle", "ISO, MDY")
        + parameter("TimeZone", "UTC")
        + _message(b"K", struct.pack("!II", 1, 1))
        + _message(b"Z", b"I")
    )


def _run(data: bytes) -> bytes:
    """Send protocol messages to PGlite and return its reply"""
    reply = _database.execProtocolRawSync(to_js(data)).to_bytes()
    marker = reply.rfind(b"Z\x00\x00\x00\x05")
    if marker != -1:
        _session["status"] = reply[marker + 5 : marker + 6]
    return reply


class _NoSocket:
    """What asyncpg reads from the transport's socket: a family with no TCP options to set"""

    family = getattr(socket, "AF_UNIX", 1)

    def setsockopt(self, *args):
        pass


class PGliteTransport(asyncio.Transport):
    """A connection's transport that writes into PGlite and queues its replies for the protocol"""

    def __init__(self, protocol):
        super().__init__()
        self._protocol = protocol
        self._closed = False
        self._started = False
        self._user = None

    def write(self, data):
        data = bytes(data)
        if not self._started:
            # The startup message: its length and protocol version, then name and value pairs. The
            # password is never asked for, since the one connection is already signed in
            self._started = True
            fields = data[8:].split(b"\0")
            pairs = dict(zip(fields[0::2], fields[1::2], strict=False))
            self._user = pairs.get(b"user", b"").decode()
            _pending.append((self._protocol, _startup_reply()))
            return
        if data[:1] == b"X":
            self.close()
            return
        if self._user and _session["role"] != self._user:
            # A role set inside a transaction would be undone by its rollback, so a role is only set
            # between transactions, and two logins sharing one open transaction is refused
            if _session["status"] != b"I":
                raise RuntimeError(f"The demo's {self._user} login wrote while another login's transaction was open")
            _run(_message(b"Q", f'SET ROLE "{self._user}"'.encode() + b"\0"))
            _session["role"] = self._user
        reply = _run(data)
        if reply:
            _pending.append((self._protocol, reply))

    def writelines(self, chunks):
        self.write(b"".join(chunks))

    def is_closing(self):
        return self._closed

    def close(self):
        if not self._closed:
            self._closed = True
            # Delivered by whichever comes first, a wait being driven or the event loop's next turn
            _pending.append((self._protocol, None))
            asyncio.get_event_loop().call_soon(_flush)

    abort = close

    def get_extra_info(self, name, default=None):
        return _NoSocket() if name == "socket" else default

    def pause_reading(self):
        pass

    def resume_reading(self):
        pass

    def get_write_buffer_size(self):
        return 0

    def set_write_buffer_limits(self, high=None, low=None):
        pass

    def can_write_eof(self):
        return False


async def _create_connection(self, protocol_factory, host=None, port=None, **kwargs):
    """Open a connection to PGlite when the app asks for its database, and refuse any other host"""
    if host != DATABASE_HOST:
        raise OSError(f"The demo connects only to its own database, not {host}")
    protocol = protocol_factory()
    transport = PGliteTransport(protocol)
    protocol.connection_made(transport)
    return transport, protocol


async def _run_sync_here(func, *args, **kwargs):
    """Run what the app sends to a worker thread in place"""
    return func(*args)


async def _to_thread_here(func, /, *args, **kwargs):
    """Run what the app sends to a thread in place"""
    return func(*args, **kwargs)


def _install_argon2() -> None:
    """Hash and check passwords on one thread, as the same argon2id hashes the library makes"""
    import argon2._password_hasher
    import argon2.low_level as low_level
    from argon2.exceptions import VerificationError, VerifyMismatchError

    def raw_hash(secret, salt, time_cost, memory_cost, parallelism, hash_len, kind, version):
        ffi, lib = low_level.ffi, low_level.lib
        out = ffi.new("uint8_t[]", hash_len)
        secret_buffer = ffi.from_buffer(secret)
        salt_buffer = ffi.from_buffer(salt)
        context = ffi.new(
            "argon2_context *",
            {
                "out": out,
                "outlen": hash_len,
                "pwd": secret_buffer,
                "pwdlen": len(secret),
                "salt": salt_buffer,
                "saltlen": len(salt),
                "secret": ffi.NULL,
                "secretlen": 0,
                "ad": ffi.NULL,
                "adlen": 0,
                "t_cost": time_cost,
                "m_cost": memory_cost,
                "lanes": parallelism,
                "threads": 1,
                "version": version,
                "allocate_cbk": ffi.NULL,
                "free_cbk": ffi.NULL,
                "flags": lib.ARGON2_DEFAULT_FLAGS,
            },
        )
        result = low_level.core(context, kind.value)
        if result != lib.ARGON2_OK:
            raise VerificationError(low_level.error_to_str(result))
        return bytes(ffi.buffer(out, hash_len))

    def encode(data):
        return base64.b64encode(data).decode().rstrip("=")

    def decode(text):
        return base64.b64decode(text + "=" * (-len(text) % 4))

    def hash_secret(secret, salt, time_cost, memory_cost, parallelism, hash_len, type, version=19):
        digest = raw_hash(secret, salt, time_cost, memory_cost, parallelism, hash_len, type, version)
        name = {0: "argon2d", 1: "argon2i", 2: "argon2id"}[type.value]
        return f"${name}$v={version}$m={memory_cost},t={time_cost},p={parallelism}${encode(salt)}${encode(digest)}".encode()

    def verify_secret(hash, secret, type):
        _, _name, version, params, salt, digest = hash.decode().split("$")
        values = dict(part.split("=") for part in params.split(","))
        expected = decode(digest)
        actual = raw_hash(secret, decode(salt), int(values["t"]), int(values["m"]), int(values["p"]), len(expected), type, int(version[2:]))
        if actual != expected:
            raise VerifyMismatchError("The secret does not match the hash")
        return True

    for module in (low_level, argon2._password_hasher):
        module.hash_secret = hash_secret
        module.verify_secret = verify_secret


def _install_engines() -> None:
    """Give every engine one connection that never leaves, and have SQLAlchemy accept waits that finish at once"""
    import sqlalchemy.ext.asyncio
    import sqlalchemy.ext.asyncio.engine
    import sqlalchemy.util.concurrency as concurrency
    from sqlalchemy.pool import StaticPool

    create_async_engine = sqlalchemy.ext.asyncio.engine.create_async_engine

    def create_demo_engine(url, **kwargs):
        for name in ("pool_size", "max_overflow", "pool_timeout", "pool_pre_ping", "poolclass"):
            kwargs.pop(name, None)
        connect_args = dict(kwargs.pop("connect_args", {}))
        connect_args["ssl"] = False
        return create_async_engine(url, poolclass=StaticPool, connect_args=connect_args, **kwargs)

    sqlalchemy.ext.asyncio.create_async_engine = create_demo_engine
    sqlalchemy.ext.asyncio.engine.create_async_engine = create_demo_engine

    # SQLAlchemy checks that a statement handed its wait back to the event loop. Every wait here
    # finishes inside the greenlet, so the check would refuse every statement. Each module that
    # imported the function by name gets the version that doesn't ask
    greenlet_spawn = concurrency.greenlet_spawn

    async def greenlet_spawn_here(fn, *args, _require_await=False, **kwargs):
        return await greenlet_spawn(fn, *args, **kwargs)

    for module in list(sys.modules.values()):
        if getattr(module, "greenlet_spawn", None) is greenlet_spawn:
            module.greenlet_spawn = greenlet_spawn_here


def install(database) -> None:
    """Install every stand-in, talking to the given PGlite instance"""
    global _database
    _database = database

    greenlet = types.ModuleType("greenlet")
    greenlet.greenlet = _Greenlet
    greenlet.getcurrent = lambda: _greenlet_state["current"]
    sys.modules["greenlet"] = greenlet

    asyncio.get_event_loop().__class__.create_connection = _create_connection

    import anyio.to_thread

    anyio.to_thread.run_sync = _run_sync_here
    asyncio.to_thread = _to_thread_here

    _install_argon2()
    _install_engines()
