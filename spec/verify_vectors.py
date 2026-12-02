"""Independent check of spec/vectors/receipt-v1.vectors.json and spec/vectors/receipt-v2.vectors.json using only the
Python standard library.

For string, boolean, null, object and array values (the only kinds a receipt body contains), RFC 8785
canonical JSON is written here by a small recursive function: property names are sorted by UTF-16 code unit
(Python's own sort is by code point, which differs for a name with a character above U+FFFF, so the names are sorted by
their UTF-16 bytes), strings are written by json.dumps with ensure_ascii disabled (the same escapes RFC 8785 asks for),
and anything else (a number, a lone surrogate) is refused with an error, as RFC 8785 and I-JSON require. The
differential test in spec/differential_check.py found that an earlier version of this function, which used
sort_keys, disagreed with the TypeScript implementation on a name with a character above U+FFFF.

Version 2 vectors get two more checks. The recorder message uses the v2 prefix, and the verdict of every accept or
conflict decision is recomputed from the recorded per-namespace matches by a second implementation of the decision
order (conflict, then the most specific namespace with an Active key and an Active agent of the same owner, then the
four older reasons), so the rule is not defined only by the TypeScript code.

Usage: python3 -I spec/verify_vectors.py spec/vectors/receipt-v1.vectors.json
       python3 -I spec/verify_vectors.py spec/vectors/receipt-v2.vectors.json
"""

import hashlib
import json
import sys


def canonical(value):
    if isinstance(value, dict):
        # RFC 8785 section 3.2.3: sort by the UTF-16 code units of the names. surrogatepass lets a lone surrogate reach
        # the final UTF-8 encoding, where it is refused, instead of failing here with a less clear error.
        items = sorted(value.items(), key=lambda kv: kv[0].encode("utf-16-be", "surrogatepass"))
        return "{" + ",".join(json.dumps(k, ensure_ascii=False) + ":" + canonical(v) for k, v in items) + "}"
    if isinstance(value, list):
        return "[" + ",".join(canonical(v) for v in value) + "]"
    if value is None or isinstance(value, (str, bool)):
        return json.dumps(value, ensure_ascii=False)
    raise ValueError("not a string, boolean, null, object or array: no canonical form here")


def decide_v2(matches):
    """The v2 decision over matches in policy order. Returns (reason, matched namespace or None)."""
    keyed = [m for m in matches if m["keyOwner"] is not None]
    owners = {m["keyOwner"] for m in keyed}
    if len(owners) > 1 and any(m["keyStatus"] == "Active" for m in keyed):
        return "binding_conflict", None
    for m in matches:
        if (
            m["keyStatus"] == "Active"
            and m["agentStatus"] == "Active"
            and m["agentOwner"] == m["keyOwner"]
        ):
            return "accountable", m["namespace"]
    active = [m for m in matches if m["keyStatus"] == "Active"]
    if not keyed:
        return "key_not_bound", None
    if not active:
        return "key_revoked", None
    if any(m["agentStatus"] == "Active" and m["agentOwner"] != m["keyOwner"] for m in active):
        return "owner_mismatch", None
    return "key_bound_no_active_agent", None


def check_v2_extras(vector):
    """Checks that do not depend on the decision: provenance and block, module policy, and the informational nodes."""
    body = vector["body"]
    chain = body.get("chain")
    verdict = body["verdict"]
    checks = {"provenance": vector.get("provenance") == "recorded"}
    checks["block"] = chain is not None and vector.get("block") == {
        "hash": chain["block"]["hash"],
        "height": chain["block"]["height"],
    }
    modules = body["policy"].get("modules")
    if verdict["reason"] == "module_untrusted":
        # the refusal names a registry and a module, reads nothing, and only happens under the refuse policy
        checks["module.policy"] = modules == "refuse"
        checks["module.noreads"] = body["reads"] == [] and body["decoded"] is None
        checks["module.detail"] = set(verdict["detail"]) == {"registry", "moduleRef"} and verdict["detail"]["registry"] in (
            "keyRegistry",
            "agentRegistry",
        )
    if chain is not None and "untrustedModules" in chain:
        # a module flagged as untrusted was accepted, which only the record policy does
        checks["module.flagged"] = modules == "record" and verdict["decision"] == "accept"
    if chain is not None and "nodes" in chain:
        nodes = chain["nodes"]
        roles = [n["role"] for n in nodes]
        checks["nodes.agreed"] = all(("agreed" in n) == (n["role"] == "crosscheck") for n in nodes)
        checks["nodes.primary"] = roles.count("primary") <= 1 and roles.count("crosscheck") <= 1
        checks["nodes.transport"] = all(n["transport"] in ("tls", "plaintext") for n in nodes)
    return checks


def check_v2_body(vector):
    body = vector["body"]
    checks = check_v2_extras(vector)
    decoded = body.get("decoded")
    if decoded is None:
        return checks
    reason, matched = decide_v2(decoded["matches"])
    verdict = body["verdict"]
    decision = {
        "decision.reason": verdict["reason"] == reason,
        "decision.matched": body["binding"]["matched"] == matched,
        "decision.accepted": body["binding"]["accepted"] == [m["namespace"] for m in decoded["matches"]],
    }
    # A pin can turn an otherwise accountable resolution into pin_mismatch; no vector here carries a pin.
    if body["pin"]["result"] != "none":
        decision = {k: v for k, v in decision.items() if k != "decision.reason"}
    checks.update(decision)
    return checks


def main(path):
    with open(path, encoding="utf8") as fh:
        doc = json.load(fh)
    version = "2" if doc["recorderMessagePrefix"].endswith("/v2:") else "1"
    failures = 0
    entries = list(doc["vectors"])
    for case in doc.get("dispatch", {}).get("cases", []):
        entries.append(case)
    for vector in entries:
        text = canonical(vector["body"])
        raw = text.encode("utf8")
        checks = {"id": hashlib.sha256(raw).hexdigest() == vector["id"]}
        if "canonicalJson" in vector:
            checks["canonicalJson"] = text == vector["canonicalJson"]
            checks["canonicalUtf8Hex"] = raw.hex() == vector["canonicalUtf8Hex"]
        if version == "2" and vector in doc["vectors"]:
            checks.update(check_v2_body(vector))
        status = "ok" if all(checks.values()) else "FAIL " + ",".join(k for k, v in checks.items() if not v)
        failures += 0 if all(checks.values()) else 1
        print(f"{vector['name']}: {status}")
    recorder = doc["recorderVector"]
    prefix_ok = doc["recorderMessagePrefix"] == f"allegedly-autonomous/receipt/v{version}:"
    expected_message = doc["recorderMessagePrefix"] + next(v["id"] for v in doc["vectors"] if v["name"] == recorder["vector"])
    message_ok = prefix_ok and expected_message == recorder["message"]
    print(f"recorder message string (v{version} prefix): {'ok' if message_ok else 'FAIL'}")
    failures += 0 if message_ok else 1
    return failures


if __name__ == "__main__":
    sys.exit(1 if main(sys.argv[1]) else 0)
