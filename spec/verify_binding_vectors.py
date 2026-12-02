"""Independent check of spec/vectors/binding-proof-v1.vectors.json using only the Python standard library.

It shares no code with the TypeScript implementation. For each vector it recomputes, from the request and the declared
public key, the CIS-8 canonical bytes, their sha256, the key that the EIP-191 personal_sign signature recovers to, and
the EVM address (keccak256 of the key, with its EIP-55 checksum), and it applies the format rules of
spec/binding-proof-v1.schema.json. It then requires that exactly the checks listed in expectFailing fail.

Usage: python3 -I spec/verify_binding_vectors.py spec/vectors/binding-proof-v1.vectors.json
"""

import hashlib
import json
import re
import sys
import unicodedata

# ---------------------------------------------------------------------------------------------------------------
# Keccak-256 (the original Keccak padding that Ethereum uses, not NIST SHA3)

_RC = [
    0x0000000000000001, 0x0000000000008082, 0x800000000000808A, 0x8000000080008000,
    0x000000000000808B, 0x0000000080000001, 0x8000000080008081, 0x8000000000008009,
    0x000000000000008A, 0x0000000000000088, 0x0000000080008009, 0x000000008000000A,
    0x000000008000808B, 0x800000000000008B, 0x8000000000008089, 0x8000000000008003,
    0x8000000000008002, 0x8000000000000080, 0x000000000000800A, 0x800000008000000A,
    0x8000000080008081, 0x8000000000008080, 0x0000000080000001, 0x8000000080008008,
]
_ROT = [
    [0, 36, 3, 41, 18], [1, 44, 10, 45, 2], [62, 6, 43, 15, 61], [28, 55, 25, 21, 56], [27, 20, 39, 8, 14],
]
_MASK = (1 << 64) - 1


def _rol(x, n):
    n %= 64
    return ((x << n) | (x >> (64 - n))) & _MASK if n else x


def _keccak_f(a):
    for rc in _RC:
        c = [a[x][0] ^ a[x][1] ^ a[x][2] ^ a[x][3] ^ a[x][4] for x in range(5)]
        d = [c[(x - 1) % 5] ^ _rol(c[(x + 1) % 5], 1) for x in range(5)]
        a = [[a[x][y] ^ d[x] for y in range(5)] for x in range(5)]
        b = [[0] * 5 for _ in range(5)]
        for x in range(5):
            for y in range(5):
                b[y][(2 * x + 3 * y) % 5] = _rol(a[x][y], _ROT[x][y])
        a = [[b[x][y] ^ ((~b[(x + 1) % 5][y]) & b[(x + 2) % 5][y]) for y in range(5)] for x in range(5)]
        a[0][0] ^= rc
    return a


def keccak256(data: bytes) -> bytes:
    rate = 136
    padded = bytearray(data) + b"\x01"
    while len(padded) % rate:
        padded += b"\x00"
    padded[-1] |= 0x80
    state = [[0] * 5 for _ in range(5)]
    for offset in range(0, len(padded), rate):
        block = padded[offset : offset + rate]
        for i in range(rate // 8):
            state[i % 5][i // 5] ^= int.from_bytes(block[8 * i : 8 * i + 8], "little")
        state = _keccak_f(state)
    out = b"".join(state[i % 5][i // 5].to_bytes(8, "little") for i in range(rate // 8))
    return out[:32]


# ---------------------------------------------------------------------------------------------------------------
# secp256k1 public key recovery

P = 0xFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFEFFFFFC2F
N = 0xFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFEBAAEDCE6AF48A03BBFD25E8CD0364141
G = (
    0x79BE667EF9DCBBAC55A06295CE870B07029BFCDB2DCE28D959F2815B16F81798,
    0x483ADA7726A3C4655DA4FBFC0E1108A8FD17B448A68554199C47D08FFB10D4B8,
)


def _add(p, q):
    if p is None:
        return q
    if q is None:
        return p
    if p[0] == q[0] and (p[1] + q[1]) % P == 0:
        return None
    if p == q:
        slope = 3 * p[0] * p[0] * pow(2 * p[1], -1, P) % P
    else:
        slope = (q[1] - p[1]) * pow(q[0] - p[0], -1, P) % P
    x = (slope * slope - p[0] - q[0]) % P
    return (x, (slope * (p[0] - x) - p[1]) % P)


def _mul(k, point):
    result = None
    while k:
        if k & 1:
            result = _add(result, point)
        point = _add(point, point)
        k >>= 1
    return result


def recover(message_hash: bytes, signature: bytes):
    """Returns the uncompressed public key (65 bytes) or None if the signature does not recover."""
    r = int.from_bytes(signature[:32], "big")
    s = int.from_bytes(signature[32:64], "big")
    v = signature[64]
    if v not in (27, 28) or not (1 <= r < N) or not (1 <= s < N):
        return None
    y_squared = (pow(r, 3, P) + 7) % P
    y = pow(y_squared, (P + 1) // 4, P)
    if y * y % P != y_squared:
        return None
    if (y & 1) != (v - 27):
        y = P - y
    e = int.from_bytes(message_hash, "big")
    r_inv = pow(r, -1, N)
    q = _mul(r_inv, _add(_mul(s, (r, y)), _mul((-e) % N, G)))
    if q is None:
        return None
    return b"\x04" + q[0].to_bytes(32, "big") + q[1].to_bytes(32, "big")


# ---------------------------------------------------------------------------------------------------------------
# Concordium account address: base58check, a version byte 1, 32 bytes, a 4-byte checksum of sha256(sha256(...))

_B58 = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz"


def account_bytes(address: str):
    number = 0
    for ch in address:
        number = number * 58 + _B58.index(ch)
    raw = number.to_bytes(37, "big")
    if raw[0] != 1:
        raise ValueError("version byte")
    if hashlib.sha256(hashlib.sha256(raw[:33]).digest()).digest()[:4] != raw[33:]:
        raise ValueError("checksum")
    return raw[1:33]


# ---------------------------------------------------------------------------------------------------------------
# The binding proof


def u32(n):
    return n.to_bytes(4, "little")


def text(value: str):
    raw = value.encode("utf8")
    return u32(len(raw)) + raw


def canonical(request, public_key: bytes) -> bytes:
    return b"".join(
        [
            b"CIS-8/v1/canonical",
            account_bytes(request["concordiumAccount"]),
            int(request["keyRegistry"]["index"]).to_bytes(8, "little"),
            int(request["keyRegistry"]["subindex"]).to_bytes(8, "little"),
            bytes.fromhex(request["genesisHash"]),
            text(request["namespace"]),
            text(request["namespace"]),
            text("secp256k1-uncompressed"),
            u32(len(public_key)) + public_key,
            text(request["scheme"]),
        ]
    )


def eip55(address_hex: str) -> str:
    lower = address_hex.lower()
    digest = keccak256(lower.encode("ascii")).hex()
    return "0x" + "".join(c.upper() if int(digest[i], 16) >= 8 else c for i, c in enumerate(lower))


def _is_object(value, keys):
    return isinstance(value, dict) and set(value.keys()) == set(keys)


def _is_u64(value):
    return isinstance(value, str) and re.fullmatch(r"0|[1-9][0-9]{0,19}", value) is not None and int(value) < (1 << 64)


def _label_ok(label):
    if not isinstance(label, str) or not (1 <= len(label) <= 80) or label.strip() != label:
        return False
    return not any(unicodedata.category(ch) in ("Cc", "Cf", "Zl", "Zp") for ch in label)


def namespace_ok(version, namespace) -> bool:
    """Version 1 files name the legacy bare namespace only. Version 2 also allows eip155:<chainId> (decimal, no leading zeros)."""
    if not isinstance(namespace, str):
        return False
    if version == 1:
        return namespace == "eip155"
    return re.fullmatch(r"eip155(:(0|[1-9][0-9]{0,19}))?", namespace) is not None


def format_ok(proof) -> bool:
    keys = ["v", "request", "publicKey", "address", "signature", "canonicalHex", "sha256"]
    if not _is_object(proof, keys) or proof["v"] not in (1, 2) or isinstance(proof["v"], bool):
        return False
    request = proof["request"]
    request_keys = ["v", "concordiumAccount", "genesisHash", "keyRegistry", "namespace", "scheme", "label", "createdAt"]
    if not _is_object(request, request_keys) or request["v"] != proof["v"] or isinstance(request["v"], bool):
        return False
    try:
        account_bytes(request["concordiumAccount"])
    except (ValueError, TypeError):
        return False
    registry = request["keyRegistry"]
    checks = [
        re.fullmatch(r"[0-9a-f]{64}", str(request["genesisHash"])) is not None,
        _is_object(registry, ["index", "subindex"]) and _is_u64(registry["index"]) and _is_u64(registry["subindex"]),
        namespace_ok(proof["v"], request["namespace"]),
        request["scheme"] == "ethereum-personal-sign",
        _label_ok(request["label"]),
        re.fullmatch(r"[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}Z", str(request["createdAt"])) is not None,
        re.fullmatch(r"04[0-9a-f]{128}", str(proof["publicKey"])) is not None,
        re.fullmatch(r"0x[0-9a-fA-F]{40}", str(proof["address"])) is not None,
        re.fullmatch(r"0x[0-9a-f]{128}(1b|1c)", str(proof["signature"])) is not None,
        re.fullmatch(r"([0-9a-f]{2}){1,1024}", str(proof["canonicalHex"])) is not None,
        re.fullmatch(r"[0-9a-f]{64}", str(proof["sha256"])) is not None,
    ]
    return all(checks)


def failing_checks(proof):
    if not format_ok(proof):
        return ["format"]
    failed = []
    public_key = bytes.fromhex(proof["publicKey"])
    message = canonical(proof["request"], public_key)
    if message.hex() != proof["canonicalHex"]:
        failed.append("canonical")
    if hashlib.sha256(message).hexdigest() != proof["sha256"]:
        failed.append("sha256")
    prefixed = b"\x19Ethereum Signed Message:\n" + str(len(message)).encode("ascii") + message
    recovered = recover(keccak256(prefixed), bytes.fromhex(proof["signature"][2:]))
    if recovered is None or recovered != public_key:
        failed.append("signature")
    derived = keccak256(public_key[1:])[-20:].hex()
    declared = proof["address"][2:]
    mixed = declared != declared.lower() and declared != declared.upper()
    address_ok = declared.lower() == derived and (not mixed or proof["address"] == eip55(derived))
    if not address_ok:
        failed.append("address")
    return failed


def main(path):
    with open(path, encoding="utf8") as fh:
        doc = json.load(fh)
    failures = 0
    # self-test of the primitives against known answers, so a wrong implementation cannot pass by agreeing with itself
    if keccak256(b"").hex() != "c5d2460186f7233c927e7db2dcc703c0e500b653ca82273b7bfad8045d85a470":
        print("keccak256 self-test: FAIL")
        return 1
    for vector in doc["vectors"]:
        got = failing_checks(vector["proof"])
        ok = sorted(got) == sorted(vector["expectFailing"])
        failures += 0 if ok else 1
        print(f"{vector['name']}: {'ok' if ok else 'FAIL expected ' + str(vector['expectFailing']) + ' got ' + str(got)}")
    return failures


if __name__ == "__main__":
    sys.exit(1 if main(sys.argv[1]) else 0)
