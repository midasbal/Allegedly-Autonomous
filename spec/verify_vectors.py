"""Independent check of spec/vectors/receipt-v1.vectors.json using only the Python standard library.

For string, boolean, null, object and array values (the only kinds a receipt body contains), RFC 8785
canonical JSON equals json.dumps with sorted keys, no whitespace and ensure_ascii disabled, provided that
property names stay inside the Basic Multilingual Plane (Python sorts by code point, RFC 8785 sorts by
UTF-16 code unit, and the two orders agree there). The vectors respect that limit.

Usage: python3 -I spec/verify_vectors.py spec/vectors/receipt-v1.vectors.json
"""

import hashlib
import json
import sys


def canonical(value):
    return json.dumps(value, sort_keys=True, separators=(",", ":"), ensure_ascii=False)


def main(path):
    with open(path, encoding="utf8") as fh:
        doc = json.load(fh)
    failures = 0
    for vector in doc["vectors"]:
        text = canonical(vector["body"])
        raw = text.encode("utf8")
        checks = {
            "canonicalJson": text == vector["canonicalJson"],
            "canonicalUtf8Hex": raw.hex() == vector["canonicalUtf8Hex"],
            "id": hashlib.sha256(raw).hexdigest() == vector["id"],
        }
        status = "ok" if all(checks.values()) else "FAIL " + ",".join(k for k, v in checks.items() if not v)
        failures += 0 if all(checks.values()) else 1
        print(f"{vector['name']}: {status}")
    recorder = doc["recorderVector"]
    expected_message = doc["recorderMessagePrefix"] + next(v["id"] for v in doc["vectors"] if v["name"] == recorder["vector"])
    message_ok = expected_message == recorder["message"]
    print(f"recorder message string: {'ok' if message_ok else 'FAIL'}")
    failures += 0 if message_ok else 1
    return failures


if __name__ == "__main__":
    sys.exit(1 if main(sys.argv[1]) else 0)
