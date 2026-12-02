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


import re
from datetime import datetime

# The owner mandate grammar, written here from the specification and not from the TypeScript. See spec/threat-model.md.
MANDATE_MAX_VALUE_BYTES = 486 - len("aa/mandate")
MANDATE_FIELDS = {"v", "owner", "net", "asset", "max", "payees", "exp"}
MANDATE_ALLOWED = re.compile(r"[A-Za-z0-9=;:|]+")
MANDATE_ACCOUNT = re.compile(r"[1-9A-HJ-NP-Za-km-z]{50}")
MANDATE_NET = re.compile(r"eip155:(0|[1-9][0-9]{0,19})")
MANDATE_ADDRESS = re.compile(r"0x[0-9a-fA-F]{40}")
MANDATE_UINT = re.compile(r"(0|[1-9][0-9]{0,77})")
MANDATE_EXP = re.compile(r"[1-9][0-9]{0,11}")


def parse_mandate(text):
    """Strict parse of a mandate value. Returns the parsed dict, or None when the value is malformed."""
    if not text or len(text) > MANDATE_MAX_VALUE_BYTES or MANDATE_ALLOWED.fullmatch(text) is None:
        return None
    fields = {}
    for segment in text.split(";"):
        name, sep, value = segment.partition("=")
        if sep == "" or name == "" or "=" in value or value == "":
            return None
        if name not in MANDATE_FIELDS or name in fields:
            return None
        fields[name] = value
    if fields.get("v") != "1":
        return None
    if "owner" not in fields or MANDATE_ACCOUNT.fullmatch(fields["owner"]) is None:
        return None
    if "net" not in fields or MANDATE_NET.fullmatch(fields["net"]) is None:
        return None
    if "exp" not in fields or MANDATE_EXP.fullmatch(fields["exp"]) is None:
        return None
    parsed = {"owner": fields["owner"], "net": fields["net"], "exp": fields["exp"]}
    if "asset" in fields:
        if MANDATE_ADDRESS.fullmatch(fields["asset"]) is None:
            return None
        parsed["asset"] = fields["asset"].lower()
    if "max" in fields:
        if MANDATE_UINT.fullmatch(fields["max"]) is None or int(fields["max"]) >= 2**256:
            return None
        parsed["max"] = fields["max"]
    if "payees" in fields:
        payees = fields["payees"].split("|")
        if len(payees) > 16 or any(MANDATE_ADDRESS.fullmatch(p) is None for p in payees):
            return None
        lower = [p.lower() for p in payees]
        if len(set(lower)) != len(lower):
            return None
        parsed["payees"] = lower
    if not ({"asset", "max", "payees"} & set(fields)):
        return None
    return parsed


def mandate_text(value_hex):
    """The ASCII text of stored bytes, or None for anything outside printable ASCII or not whole bytes."""
    if re.fullmatch(r"([0-9a-f]{2})*", value_hex) is None:
        return None
    data = bytes.fromhex(value_hex)
    return data.decode("ascii") if all(0x20 <= b <= 0x7E for b in data) else None


def assess_mandate(value_hex, agent_owner, slot_unix):
    """(status, parsed) for stored bytes at one block. A mandate that names another owner is stale and never enforced."""
    if value_hex is None or value_hex == "":
        return "absent", None
    text = mandate_text(value_hex)
    parsed = parse_mandate(text) if text is not None else None
    if parsed is None:
        return "malformed", None
    if parsed["owner"] != agent_owner:
        return "stale", None
    if int(parsed["exp"]) <= slot_unix:
        return "expired", None
    return "valid", parsed


def mandate_breaks(parsed, network, asset, pay_to, value):
    if network != parsed["net"]:
        return "network"
    if "asset" in parsed and asset.lower() != parsed["asset"]:
        return "asset"
    if "max" in parsed and int(value) > int(parsed["max"]):
        return "max"
    if "payees" in parsed and pay_to.lower() not in parsed["payees"]:
        return "payee"
    return None


def mandate_verdict(policy, status, parsed, network, asset, pay_to, value):
    """What the mandate does to an accepted decision: (decision, reason, field or None)."""
    if status in ("absent", "stale"):
        return ("refuse", "mandate_required", None) if policy == "require" else ("accept", "accountable", None)
    if status in ("malformed", "expired"):
        return "refuse", "mandate_violation", status
    broken = mandate_breaks(parsed, network, asset, pay_to, value)
    return ("accept", "accountable", None) if broken is None else ("refuse", "mandate_violation", broken)


def check_mandate(body):
    """Recomputes the status, the verdict and the recorded fields of an owner mandate from the recorded bytes."""
    decoded = body["decoded"]
    mandate = decoded.get("mandate")
    policy = body["policy"].get("mandate", "off")
    checks = {}
    if mandate is None:
        checks["mandate.absent-means-off"] = policy == "off" or decoded.get("selected") is None or body["verdict"]["decision"] == "refuse"
        return checks
    selected = decoded["selected"]
    slot = int(datetime.fromisoformat(body["chain"]["block"]["slotTime"].replace("Z", "+00:00")).timestamp())
    status, parsed = assess_mandate(mandate["valueHex"], selected["keyOwner"], slot)
    checks["mandate.status"] = mandate["status"] == status
    checks["mandate.parsed"] = mandate.get("parsed") == parsed
    checks["mandate.ownerMatches"] = mandate["ownerMatches"] == (
        None if status in ("absent", "malformed") else (status != "stale")
    )
    checks["mandate.read"] = any(r["id"] == "getMetadata" for r in body["reads"])
    auth = body["payment"]["authorization"]
    requirements = body["payment"]["requirements"]
    decision, reason, field = mandate_verdict(
        policy, status, parsed, requirements["network"], requirements["asset"], auth["to"], auth["value"]
    )
    verdict = body["verdict"]
    checks["mandate.verdict"] = verdict["decision"] == decision and verdict["reason"] == reason
    if field is not None:
        checks["mandate.field"] = verdict.get("detail") == {"field": field}
    return checks


def check_pin_continued(body):
    """A continued pin carries the owner of the selected agent, names the previous signer, and only on an accept."""
    pin = body["pin"]
    policy_pin = body["policy"].get("pin", {})
    checks = {}
    if "continuedFrom" in policy_pin:
        checks["pin.continuedFrom-has-owner"] = "expectedOwner" in policy_pin
    if pin["result"] == "continued":
        selected = body["decoded"]["selected"]
        checks["pin.continued-owner"] = selected is not None and policy_pin.get("expectedOwner") == selected["keyOwner"]
        checks["pin.continued-signer"] = policy_pin.get("continuedFrom") == pin["previousSigner"]
        # accepted by the base decision: the pin never turns a refusal into a continuation. A later mandate may still refuse.
        checks["pin.continued-base"] = body["verdict"]["decision"] == "accept" or body["verdict"]["reason"] in (
            "mandate_violation",
            "mandate_required",
        )
    elif "previousSigner" in pin:
        checks["pin.previousSigner-only-continued"] = False
    return checks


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
    mandate_on = body["policy"].get("mandate", "off") != "off"
    if mandate_on and reason == "accountable":
        # the mandate is applied after an accept, so the base decision is accountable and the mandate says the rest
        decision.pop("decision.reason")
        decision["decision.base-accountable"] = True
    # A pin can turn an otherwise accountable resolution into pin_mismatch.
    if body["pin"]["result"] != "none":
        decision.pop("decision.reason", None)
    checks.update(decision)
    checks.update(check_pin_continued(body))
    if decoded.get("selected") is not None and body["verdict"]["reason"] != "pin_mismatch":
        checks.update(check_mandate(body))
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
