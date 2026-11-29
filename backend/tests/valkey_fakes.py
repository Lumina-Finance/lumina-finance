"""A ValKey server that misbehaves on purpose, for the tests of how the store copes

It speaks just enough of the wire protocol for the client to talk to it: it reads each command
and answers MGET and SET the way a healthy server would, or the way its mode says. A mode can also
be a mapping from a command's name to the mode for that command, as when a server out of memory
still answers reads but refuses writes, with every other command answered as a healthy server would

FakeValkeyCluster is a pair of machines that speak the cluster protocol and keep data in memory, for the
tests of a store over a cluster
"""

import asyncio
import ssl
from collections.abc import AsyncIterator
from contextlib import asynccontextmanager
from datetime import UTC, datetime, timedelta
from functools import partial
from pathlib import Path

from cryptography import x509
from cryptography.hazmat.primitives import hashes, serialization
from cryptography.hazmat.primitives.asymmetric import ec
from cryptography.x509.oid import NameOID
from valkey.crc import key_slot

# Replies sent as they are, for the failures a real server reports in-band
OUT_OF_MEMORY = b"-OOM command not allowed when used memory > 'maxmemory'.\r\n"
STILL_LOADING = b"-LOADING Valkey is loading the dataset in memory\r\n"
READ_ONLY = b"-READONLY You can't write against a read only replica.\r\n"
NOT_A_REPLY = b"!this is not a reply\r\n"

# Modes that act instead of replying with fixed bytes. EMPTY answers like a working server holding
# no keys
ANSWER = "answer"
EMPTY = "empty"
STALL = "stall"
LATE = "late"
TRICKLE = "trickle"

# Longer than the store's operation timeout, so the client has given up before a late reply is sent
LATE_REPLY_DELAY_SECONDS = 0.6

# Each byte of a trickled reply comes sooner than the operation timeout, but together they take longer
TRICKLE_BYTE_DELAY_SECONDS = 0.05

type Mode = str | bytes | dict[bytes, str | bytes]


class FakeValkeyServer:
    """Answers each connection according to the mode at its position in the list

    Attributes:
        url: Address the store connects to
        modes: Mode per connection, in the order they connect. The last one serves any later ones
        connections: How many connections have been accepted
        commands: Every command received, in order
    """

    def __init__(self, modes: list[Mode]) -> None:
        """Remember the modes to serve, before the server has a port

        Args:
            modes: Mode per connection, in order
        """
        self.url = ""
        self.modes = modes
        self.connections = 0
        self.commands: list[list[bytes]] = []

    @property
    def data_commands(self) -> list[list[bytes]]:
        """Only the reads and writes, leaving out the setup commands the client sends on connecting"""
        return [command for command in self.commands if command[0].upper() in (b"MGET", b"SET")]

    async def handle(self, reader: asyncio.StreamReader, writer: asyncio.StreamWriter) -> None:
        """Serve one connection until the client closes it"""
        mode = self.modes[min(self.connections, len(self.modes) - 1)]
        self.connections += 1
        try:
            while command := await _read_command(reader):
                self.commands.append(command)
                await _reply(writer, mode, command)
        except ConnectionError, asyncio.IncompleteReadError:
            pass
        finally:
            writer.close()


async def _read_command(reader: asyncio.StreamReader) -> list[bytes] | None:
    """Read one command, an array of bulk strings, or None when the client has closed"""
    header = await reader.readline()
    if not header:
        return None

    parts = []
    for _ in range(int(header[1:])):
        length = int((await reader.readline())[1:])
        parts.append((await reader.readexactly(length + 2))[:-2])
    return parts


def _healthy_reply(command: list[bytes]) -> bytes:
    """Return what a working server answers: each key read back as its own value, and OK to a write"""
    if command[0].upper() == b"MGET":
        keys = command[1:]
        return b"*%d\r\n" % len(keys) + b"".join(b"$%d\r\n%s\r\n" % (len(key), key) for key in keys)
    return b"+OK\r\n"


def _empty_reply(command: list[bytes]) -> bytes:
    """Return what a working server holding no keys answers: every key read back as absent, and OK to a write"""
    if command[0].upper() == b"MGET":
        return b"*%d\r\n" % (len(command) - 1) + b"$-1\r\n" * (len(command) - 1)
    return b"+OK\r\n"


async def _reply(writer: asyncio.StreamWriter, mode: Mode, command: list[bytes]) -> None:
    """Answer one command as the mode says"""
    if isinstance(mode, dict):
        mode = mode.get(command[0].upper(), ANSWER)

    if isinstance(mode, bytes):
        writer.write(mode)
    elif mode == EMPTY:
        writer.write(_empty_reply(command))
    elif mode == STALL:
        await asyncio.sleep(3600)
    elif mode == LATE:
        await asyncio.sleep(LATE_REPLY_DELAY_SECONDS)
        writer.write(_healthy_reply(command))
    elif mode == TRICKLE:
        for byte in _healthy_reply(command):
            writer.write(bytes([byte]))
            await writer.drain()
            await asyncio.sleep(TRICKLE_BYTE_DELAY_SECONDS)
    else:
        writer.write(_healthy_reply(command))
    await writer.drain()


@asynccontextmanager
async def fake_valkey_server(*modes: Mode) -> AsyncIterator[FakeValkeyServer]:
    """Run a server on a free port, answering each new connection in the next mode given

    Args:
        *modes: Mode per connection, in order. The last one serves any later ones
    """
    fake = FakeValkeyServer(list(modes))
    server = await asyncio.start_server(fake.handle, "127.0.0.1", 0)
    fake.url = f"valkey://127.0.0.1:{server.sockets[0].getsockname()[1]}"
    try:
        yield fake
    finally:
        server.close()
        server.close_clients()
        await server.wait_closed()


# Slots a cluster divides among its machines, and the first slot of the second machine
_SLOT_COUNT = 16384
_SECOND_NODE_FIRST_SLOT = _SLOT_COUNT // 2

# What a server says of each command the store sends, as COMMAND reports it: name, number of
# arguments, flags, and where the keys sit (first, last, step). A client reads this to find the keys
_COMMAND_TABLE = [
    (b"mget", -2, 1, -1, 1),
    (b"set", -3, 1, 1, 1),
    (b"zadd", -4, 1, 1, 1),
    (b"pexpire", -3, 1, 1, 1),
    (b"pttl", 2, 1, 1, 1),
    (b"zremrangebyscore", 4, 1, 1, 1),
    (b"zrange", -4, 1, 1, 1),
]

_CROSS_SLOT = b"-CROSSSLOT Keys in request don't hash to the same slot\r\n"


def _bulk(value: bytes | None) -> bytes:
    """Encode a value as a bulk string, or as the reply for no value"""
    return b"$-1\r\n" if value is None else b"$%d\r\n%s\r\n" % (len(value), value)


def _array(items: list[bytes]) -> bytes:
    """Encode already encoded replies as an array"""
    return b"*%d\r\n" % len(items) + b"".join(items)


class FakeValkeyCluster:
    """Two machines that speak the cluster protocol and keep what they are given in memory

    The first machine holds the first half of the slots and the second the rest. Like a real cluster,
    a machine answers a key in the other's slots with a redirect and a command naming keys in more
    than one slot with an error. The commands the store sends keep their keys in memory, so a value
    written reads back. Expiry is recorded, for PTTL to report, and never applied

    Attributes:
        url: Address of the first machine, the one a client starts from
        commands: Every command that reads or writes data, with the machine's index
        data: Stored values by key
        scores: Scored sets, as a score by member for each key
        lifetimes: Milliseconds each key was given to live
        data_mode: How a data command is answered. A test can change it while it runs
        ports: Port of each machine, in order
    """

    def __init__(self, data_mode: Mode = ANSWER) -> None:
        """Remember how the machines behave before they have ports

        Args:
            data_mode: How a machine answers a data command, as for FakeValkeyServer. The
                commands that describe the cluster are always answered
        """
        self.url = ""
        self.commands: list[tuple[int, list[bytes]]] = []
        self.data: dict[bytes, bytes] = {}
        self.scores: dict[bytes, dict[bytes, float]] = {}
        self.lifetimes: dict[bytes, int] = {}
        self.data_mode = data_mode
        self.ports: list[int] = []

    async def handle(self, reader: asyncio.StreamReader, writer: asyncio.StreamWriter, machine: int) -> None:
        """Serve one connection to a machine until the client closes it"""
        try:
            while command := await _read_command(reader):
                await self._reply(writer, machine, command)
        except ConnectionError, asyncio.IncompleteReadError:
            pass
        finally:
            writer.close()

    async def _reply(self, writer: asyncio.StreamWriter, machine: int, command: list[bytes]) -> None:
        """Answer one command"""
        name = command[0].upper()
        if name == b"CLUSTER" and command[1].upper() == b"SLOTS":
            writer.write(self._slots_reply())
        elif name == b"COMMAND":
            writer.write(
                _array(
                    [
                        _array([_bulk(row[0]), b":%d\r\n" % row[1], _array([]), *(b":%d\r\n" % number for number in row[2:])])
                        for row in _COMMAND_TABLE
                    ]
                )
            )
        elif name.lower() in {row[0] for row in _COMMAND_TABLE}:
            self.commands.append((machine, command))
            await self._reply_to_data_command(writer, machine, command)
        else:
            writer.write(b"+OK\r\n")
        await writer.drain()

    def _slots_reply(self) -> bytes:
        """Describe which machine holds which slots, as CLUSTER SLOTS does"""
        halves = [(0, _SECOND_NODE_FIRST_SLOT - 1), (_SECOND_NODE_FIRST_SLOT, _SLOT_COUNT - 1)]
        return _array(
            [
                _array([b":%d\r\n" % first, b":%d\r\n" % last, _array([_bulk(b"127.0.0.1"), b":%d\r\n" % port, _bulk(b"machine-%d" % index)])])
                for index, ((first, last), port) in enumerate(zip(halves, self.ports, strict=True))
            ]
        )

    async def _reply_to_data_command(self, writer: asyncio.StreamWriter, machine: int, command: list[bytes]) -> None:
        """Answer a command that reads or writes data as the mode says, or as a working cluster does"""
        mode = self.data_mode.get(command[0].upper(), ANSWER) if isinstance(self.data_mode, dict) else self.data_mode
        if isinstance(mode, bytes):
            writer.write(mode)
            return
        if mode == STALL:
            await asyncio.sleep(3600)
            return

        keys = command[1:] if command[0].upper() == b"MGET" else command[1:2]
        slots = {key_slot(key) for key in keys}
        if len(slots) > 1:
            writer.write(_CROSS_SLOT)
            return
        slot = slots.pop()
        if (slot >= _SECOND_NODE_FIRST_SLOT) != (machine == 1):
            writer.write(b"-MOVED %d 127.0.0.1:%d\r\n" % (slot, self.ports[int(slot >= _SECOND_NODE_FIRST_SLOT)]))
            return
        writer.write(self._run(command))

    def _run(self, command: list[bytes]) -> bytes:
        """Carry out a command a machine holds the keys of"""
        name, arguments = command[0].upper(), command[1:]
        if name == b"MGET":
            return _array([_bulk(self.data.get(key)) for key in arguments])
        if name == b"SET":
            key, value, *options = arguments
            flags = [option.upper() for option in options]
            if b"NX" in flags and key in self.data:
                return _bulk(None)
            self.data[key] = value
            self.lifetimes[key] = int(options[flags.index(b"PX") + 1])
            return b"+OK\r\n"
        if name == b"ZADD":
            key, score, member = arguments
            added = member not in self.scores.setdefault(key, {})
            self.scores[key][member] = float(score)
            return b":%d\r\n" % added
        if name == b"PEXPIRE":
            self.lifetimes[arguments[0]] = int(arguments[1])
            return b":1\r\n"
        if name == b"PTTL":
            return b":%d\r\n" % self.lifetimes.get(arguments[0], -2)
        if name == b"ZREMRANGEBYSCORE":
            key, _lowest, highest = arguments
            members = self.scores.get(key, {})
            expired = [member for member, score in members.items() if score < float(highest.removeprefix(b"("))]
            for member in expired:
                del members[member]
            return b":%d\r\n" % len(expired)
        members = self.scores.get(arguments[0], {})
        return _array([_bulk(member) for member, _ in sorted(members.items(), key=lambda item: (item[1], item[0]))])


def make_tls_certificate(directory: Path) -> tuple[ssl.SSLContext, Path]:
    """Make a certificate that signs itself, for a server to present

    Args:
        directory: Folder to write the files in

    Returns:
        The server's TLS settings, and the file holding the certificate a client must trust to accept it
    """
    key = ec.generate_private_key(ec.SECP256R1())
    name = x509.Name([x509.NameAttribute(NameOID.COMMON_NAME, "valkey-test")])
    now = datetime.now(UTC)
    certificate = (
        x509.CertificateBuilder()
        .subject_name(name)
        .issuer_name(name)
        .public_key(key.public_key())
        .serial_number(x509.random_serial_number())
        .not_valid_before(now - timedelta(days=1))
        .not_valid_after(now + timedelta(days=1))
        .add_extension(x509.BasicConstraints(ca=True, path_length=None), critical=True)
        .sign(key, hashes.SHA256())
    )
    certificate_file = directory / "certificate.pem"
    key_file = directory / "key.pem"
    certificate_file.write_bytes(certificate.public_bytes(serialization.Encoding.PEM))
    key_file.write_bytes(key.private_bytes(serialization.Encoding.PEM, serialization.PrivateFormat.PKCS8, serialization.NoEncryption()))

    context = ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER)
    context.load_cert_chain(certificate_file, key_file)
    return context, certificate_file


@asynccontextmanager
async def fake_valkey_cluster(data_mode: Mode = ANSWER, ssl_context: ssl.SSLContext | None = None) -> AsyncIterator[FakeValkeyCluster]:
    """Run a two-machine cluster on free ports

    Args:
        data_mode: How a machine answers a data command, as for fake_valkey_server
        ssl_context: Wraps each connection in TLS when given, and the address then starts with valkeys
    """
    fake = FakeValkeyCluster(data_mode)
    servers = [await asyncio.start_server(partial(fake.handle, machine=machine), "127.0.0.1", 0, ssl=ssl_context) for machine in range(2)]
    fake.ports = [server.sockets[0].getsockname()[1] for server in servers]
    fake.url = f"{'valkeys' if ssl_context else 'valkey'}://127.0.0.1:{fake.ports[0]}"
    try:
        yield fake
    finally:
        for server in servers:
            server.close()
            server.close_clients()
            await server.wait_closed()
