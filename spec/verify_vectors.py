"""Independent check of spec/vectors/receipt-v1.vectors.json and spec/vectors/receipt-v2.vectors.json using only the
Python standard library.

For string, boolean, null, object and array values (the only kinds a receipt body contains: every number in a receipt is a
decimal string), RFC 8785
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


def selected_owner(selected):
    """The owner a selected match is accountable to: the agent's owner for a native payment, the key's for an EVM one."""
    return selected["owner"] if "owner" in selected else selected["keyOwner"]


def decide_native(decoded, sender):
    """The decision for a NATIVE payment, written from the specification and not from the TypeScript: no key is bound, so none
    is read. The payer is tied to the agent the payment names by the agent's registered wallet. In order: the token has an agent
    (else wallet_mismatch: there is no registered wallet to be the sender); the agent is Active (else key_bound_no_active_agent);
    its registered wallet is the sender (else wallet_mismatch). Returns (reason, matched namespace or None)."""
    match = decoded["matches"][0]
    if match["agentStatus"] is None:
        return "wallet_mismatch", None
    if match["agentStatus"] != "Active":
        return "key_bound_no_active_agent", None
    if decoded["agentWallet"] != sender:
        return "wallet_mismatch", None
    return "accountable", match["namespace"]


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
    status, parsed = assess_mandate(mandate["valueHex"], selected_owner(selected), slot)
    checks["mandate.status"] = mandate["status"] == status
    checks["mandate.parsed"] = mandate.get("parsed") == parsed
    checks["mandate.ownerMatches"] = mandate["ownerMatches"] == (
        None if status in ("absent", "malformed") else (status != "stale")
    )
    checks["mandate.read"] = any(r["id"] == "getMetadata" for r in body["reads"])
    requirements = body["payment"]["requirements"]
    if body["payment"]["payloadKind"] == "ccd-exact-sponsored-v1":
        # a native payment moves what its requirements name, in the amount of the transaction the sender signed
        pay_to, value = requirements["payTo"], body["payment"]["transaction"]["amount"]
    else:
        pay_to, value = body["payment"]["authorization"]["to"], body["payment"]["authorization"]["value"]
    decision, reason, field = mandate_verdict(
        policy, status, parsed, requirements["network"], requirements["asset"], pay_to, value
    )
    verdict = body["verdict"]
    if verdict["reason"] in ("attestation_required", "attestation_invalid"):
        # the attestation is applied after the mandate, to a decision the mandate accepted
        verdict = {"decision": "accept", "reason": "accountable"}
    checks["mandate.verdict"] = verdict["decision"] == decision and verdict["reason"] == reason
    if field is not None:
        checks["mandate.field"] = verdict.get("detail") == {"field": field}
    return checks


# ---------------------------------------------------------------------------------------------------------------------
# Owner attestations, written here from the specification and not from the TypeScript. See spec/threat-model.md.
# The ZK proof itself is NOT re-verified here (no Python verifier of it is used); everything around it is recomputed.

ATTESTATION_KEY = "aa/attestation"
ATTESTATION_DOMAIN = "allegedly-autonomous/owner-attestation/v1"
ANCHOR = re.compile(r"v=1;sha256=([0-9a-f]{64})")
B58 = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz"


def uleb128(n):
    out = bytearray()
    while True:
        b = n & 0x7F
        n >>= 7
        out.append(b | (0x80 if n else 0))
        if not n:
            return bytes(out)


def base58check(version, payload):
    body = bytes([version]) + payload
    full = body + hashlib.sha256(hashlib.sha256(body).digest()).digest()[:4]
    n = int.from_bytes(full, "big")
    text = ""
    while n > 0:
        n, r = divmod(n, 58)
        text = B58[r] + text
    return "1" * (len(full) - len(full.lstrip(b"\x00"))) + text


def token_address(index, subindex, token_id_hex):
    """The Base58Check CIS-2 token address (version byte 2) of a token of a contract."""
    return base58check(2, uleb128(int(index)) + uleb128(int(subindex)) + bytes.fromhex(token_id_hex))


def attestation_nonce(token_addr, owner):
    return hashlib.sha256(f"{ATTESTATION_DOMAIN}|{token_addr}|{owner}".encode("utf8")).hexdigest()


def parse_anchor(text):
    m = ANCHOR.fullmatch(text) if isinstance(text, str) else None
    return m.group(1) if m else None


def day_number(ymd):
    """Whole days since 1970-01-01 of a YYYYMMDD, or None when it is not a real date."""
    from datetime import date

    if not isinstance(ymd, str) or re.fullmatch(r"[0-9]{8}", ymd) is None:
        return None
    try:
        return (date(int(ymd[:4]), int(ymd[4:6]), int(ymd[6:])) - date(1970, 1, 1)).days
    except ValueError:
        return None


def latest_birth_for_age(ymd, years):
    """The latest date of birth of a person at least `years` old on `ymd`; a leap day is clamped to the month's last day."""
    import calendar

    if day_number(ymd) is None:
        return None
    y = int(ymd[:4]) - years
    if y < 1:
        return None
    m = int(ymd[4:6])
    d = min(int(ymd[6:]), calendar.monthrange(y, m)[1])
    return f"{y:04d}{m:02d}{d:02d}"


def attestation_statement_check(req, statements, pinned_ymd):
    """(ok, detail) for one required statement against the statements the proof covers, on the pinned block's date."""
    if req["type"] == "minAge":
        cutoff = latest_birth_for_age(pinned_ymd, req["years"])
        cutoff_day = day_number(cutoff) if cutoff else None
        found = [s for s in statements if s["type"] == "AttributeInRange" and s["attributeTag"] == "dob"]
        if not found:
            return False, "missing"
        for s in found:
            up = day_number(s["upper"])
            if up is not None and cutoff_day is not None and up - 1 <= cutoff_day:
                return True, None
        return False, "bound"
    if req["type"] == "idNotExpired":
        found = [s for s in statements if s["type"] == "AttributeInRange" and s["attributeTag"] == "idDocExpiresAt"]
        if not found:
            return False, "missing"
        if any(day_number(s["lower"]) is not None and s["lower"] >= pinned_ymd for s in found):
            return True, None
        return False, "bound"
    found = [s for s in statements if s["type"] == "AttributeInSet" and s["attributeTag"] == "countryOfResidence"]
    if not found:
        return False, "missing"
    allowed = set(req["countries"])
    if any(s["set"] and all(c in allowed for c in s["set"]) for s in found):
        return True, None
    return False, "bound"


def anchor_text_of_read(read):
    """The text stored under aa/attestation, from the recorded return bytes of the getMetadata read (Option<Vec<u8>>)."""
    raw = bytes.fromhex(read["returnHex"])
    if raw[:1] == b"\x00":
        return None
    count = int.from_bytes(raw[1:5], "little")
    value = raw[5 : 5 + count]
    if len(value) != count or count == 0:
        return None
    try:
        return value.decode("utf8")
    except UnicodeDecodeError:
        return "�"


def utc_ms(text):
    return int(datetime.fromisoformat(text.replace("Z", "+00:00")).timestamp() * 1000)


def check_attestation(vector):
    """Recomputes what an owner attestation check records and decides, from the recorded body and the attached presentation."""
    body = vector["body"]
    decoded = body["decoded"]
    mode = body["policy"].get("attestation")
    att = decoded.get("attestation")
    reason = body["verdict"]["reason"]
    checks = {}
    if mode is None:
        # (the reads of a native payer's account keys and of a token's decimals are not attestation reads)
        attestation_reads = [r for r in body.get("nodeReads", []) if r["id"] not in ("accountKeys", "tokenInfo")]
        checks["attestation.absent-means-off"] = att is None and not attestation_reads and reason not in (
            "attestation_required",
            "attestation_invalid",
        )
        return checks
    if att is None:
        # refused before the attestation was read, so it was never looked at
        checks["attestation.none-only-if-refused-first"] = body["verdict"]["decision"] == "refuse" and reason not in (
            "attestation_required",
            "attestation_invalid",
        )
        return checks
    requirement = body["policy"]["attestationRequirement"]
    selected = decoded["selected"]
    pinned = body["chain"]["block"]
    anchor_reads = [r for r in body["reads"] if r["id"] == "getMetadata" and r.get("key") == ATTESTATION_KEY]
    checks["attestation.anchor-read"] = len(anchor_reads) == 1
    anchor = anchor_text_of_read(anchor_reads[0]) if len(anchor_reads) == 1 else None
    recorded = {c["name"]: c for c in att["checks"]}
    presentation = vector.get("attachments", {}).get("attestationPresentation")

    expected_status = "absent" if att["presentationSha256"] is None and not att["checks"] else None
    if att["presentationSha256"] is not None or att["checks"]:
        results = [c["result"] for c in att["checks"]]
        expected_status = "valid" if all(r == "pass" for r in results) else "invalid"
    checks["attestation.status"] = att["status"] == expected_status

    if att["status"] != "absent" and presentation is not None:
        try:
            sha = hashlib.sha256(canonical(presentation).encode("utf8")).hexdigest()
        except ValueError:
            sha = None
        checks["attestation.presentation-hash"] = sha == att["presentationSha256"]
        anchored = parse_anchor(anchor) if anchor is not None else None
        checks["attestation.hash-check"] = recorded["hash"]["result"] == ("pass" if sha is not None and sha == anchored else "fail")
        token = token_address(body["chain"]["agentRegistry"]["index"], body["chain"]["agentRegistry"]["subindex"], selected["tokenId"])
        given = {g["label"]: g["context"] for g in presentation["presentationContext"]["given"]}
        nonce_ok = given.get("Nonce") == attestation_nonce(token, selected_owner(selected)) and given.get("ResourceID") == token
        if recorded["nonce"]["result"] != "skip":
            checks["attestation.nonce-check"] = recorded["nonce"]["result"] == ("pass" if nonce_ok else "fail")
    if att["credential"] is not None and recorded.get("owner", {}).get("result") not in (None, "skip"):
        checks["attestation.owner-check"] = recorded["owner"]["result"] == (
            "pass" if att["credential"]["account"] == selected_owner(selected) else "fail"
        )
    if att["credential"] is not None and recorded.get("status", {}).get("result") not in (None, "skip"):
        checks["attestation.status-check"] = recorded["status"]["result"] == (
            "pass" if att["credential"]["status"] == "Active" else "fail"
        )
    ctx = att["contextBlock"]
    if ctx is not None and ctx["slotTime"] is not None and recorded.get("freshness", {}).get("result") != "skip":
        age_ms = utc_ms(pinned["slotTime"]) - utc_ms(ctx["slotTime"])
        # a receipt holds no JSON number: the age and the requirement's numbers are decimal strings
        checks["attestation.age"] = ctx["ageSeconds"] == str(age_ms // 1000)
        checks["attestation.freshness-check"] = recorded["freshness"]["result"] == (
            "pass" if age_ms <= int(requirement["maxAgeSeconds"]) * 1000 else "fail"
        )
    pinned_ymd = datetime.fromtimestamp(utc_ms(pinned["slotTime"]) // 1000, tz=__import__("datetime").timezone.utc).strftime("%Y%m%d")
    for wire in requirement["statements"]:
        req = dict(wire)
        if "years" in req:
            req["years"] = int(req["years"])
        name = "statement:" + req["type"]
        if name in recorded and recorded[name]["result"] != "skip":
            ok, detail = attestation_statement_check(req, att["statements"], pinned_ymd)
            checks["attestation." + name] = recorded[name]["result"] == ("pass" if ok else "fail") and (
                ok or recorded[name].get("detail") == detail
            )
    node_ids = [r["id"] for r in body.get("nodeReads", []) if r["id"] not in ("accountKeys", "tokenInfo")]
    checks["attestation.node-reads"] = node_ids in ([], ["accountByCredId", "cryptographicParameters"], ["accountByCredId", "cryptographicParameters", "blockInfo"])
    if att["status"] == "absent":
        checks["attestation.absent-has-no-reads"] = node_ids == []

    # the verdict the status and the mode give, on top of an accepted base decision (a mandate may already have refused)
    if body["verdict"]["reason"] in ("accountable", "attestation_required", "attestation_invalid"):
        if mode == "record" or att["status"] == "valid":
            expected = ("accept", "accountable")
        elif att["status"] == "absent":
            expected = ("refuse", "attestation_required")
        else:
            expected = ("refuse", "attestation_invalid")
        checks["attestation.verdict"] = (body["verdict"]["decision"], body["verdict"]["reason"]) == expected
        if expected[1] == "attestation_invalid":
            first = next(c["name"] for c in att["checks"] if c["result"] == "fail")
            checks["attestation.verdict-detail"] = body["verdict"].get("detail") == first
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
            "attestation_required",
            "attestation_invalid",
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


def check_native(body):
    """The rules of a native Concordium payment (payloadKind ccd-exact-sponsored-v1), written from the specification: the payer
    is the transaction sender and exists only when its signature was verified, the keys it was verified against were read at the
    pinned block, the sponsor is the advertised fee payer and not the sender, the transaction pays what the requirements ask, and
    the sender is the registered wallet of the agent for an accept (and not for a wallet_mismatch)."""
    payment = body["payment"]
    if payment["payloadKind"] != "ccd-exact-sponsored-v1":
        return {}
    checks = {}
    tx = payment["transaction"]
    req = payment["requirements"]
    verdict = body["verdict"]
    chain = body["chain"]
    checks["native.binding"] = (
        body["binding"]["keyType"] == "ccd-account" and body["policy"]["acceptNamespaces"] == ["ccd-account"]
    )
    if tx is None:
        return checks
    checks["native.transaction"] = (
        tx["version"] == "1"
        and tx["sender"] != tx["sponsor"]
        and tx["sponsor"] == req["feePayer"]
        and tx["toAddress"] == req["payTo"]
        and tx["amount"] == req["amount"]
        and tx["asset"] == req["asset"]
        and len(tx["senderSignatures"]) == int(tx["numSignatures"])
    )
    # the most execution energy a payment may be signed with, by kind (the sponsor's exposure is bounded by it)
    checks["native.energy"] = int(tx["energy"]) <= {"ccd": 600, "plt": 800}[tx["kind"]]
    reached_signature = chain is not None
    node_reads = [r for r in body.get("nodeReads", []) if r["id"] == "accountKeys"]
    token_reads = [r for r in body.get("nodeReads", []) if r["id"] == "tokenInfo"]
    if reached_signature:
        checks["native.keys-read"] = (
            len(node_reads) == 1
            and node_reads[0]["account"] == tx["sender"]
            and node_reads[0]["blockHash"] == chain["block"]["hash"]
        )
    if verdict["reason"] == "signature_mismatch":
        # the signature did not verify, so there is no payer and nothing about the agent was read
        checks["native.signature-refusal"] = body["payer"] is None and body["reads"] == [] and body["decoded"] is None
    elif reached_signature and verdict["reason"] not in ("module_untrusted", "chain_read_failed", "rate_limited"):
        checks["native.payer"] = body["payer"] == {"kind": "ccd-account", "address": tx["sender"], "signature": "verified"}
        decoded = body["decoded"]
        match = decoded["matches"][0]
        # no key was read on this rail, so nothing about a key is recorded: the match is an agent-wallet binding, and the
        # selection (if any) names the agent's owner as agentOf says, never a key owner
        checks["native.match"] = (
            len(decoded["matches"]) == 1
            and match["via"] == "agent-wallet"
            and match["keyOwner"] is None
            and match["keyStatus"] is None
            and (
                decoded["selected"] is None
                or (
                    set(decoded["selected"]) == {"namespace", "owner", "tokenId"}
                    and decoded["selected"]["owner"] == match["agentOwner"]
                    and decoded["selected"]["tokenId"] == match["tokenId"]
                )
            )
        )
        # the wallet is read exactly for an Active agent, and an accepted agent's wallet is the sender
        wallet_reads = [r for r in body["reads"] if r["id"] == "getAgentWallet"]
        checks["native.wallet-read"] = len(wallet_reads) == (1 if match["agentStatus"] == "Active" else 0)
        if decoded["selected"] is not None:
            checks["native.wallet-accept"] = decoded["agentWallet"] == tx["sender"]
        if verdict["reason"] == "wallet_mismatch" and match["agentStatus"] == "Active":
            checks["native.wallet-refusal"] = decoded["agentWallet"] != tx["sender"]
        # a token's decimals are read at the pinned block exactly for a token payment whose agent was accepted
        expected_token_reads = 1 if (tx["kind"] == "plt" and decoded["selected"] is not None) else 0
        checks["native.token-read"] = len(token_reads) == expected_token_reads and all(
            r["tokenId"] == tx["asset"] and r["blockHash"] == chain["block"]["hash"] for r in token_reads
        )
        checks["native.token-verdict"] = (verdict["reason"] == "token_invalid") <= (expected_token_reads == 1) and (
            verdict["reason"] != "token_invalid" or verdict["detail"] in ("decimals_mismatch", "unknown_token")
        )
    return checks


def check_v2_body(vector):
    body = vector["body"]
    checks = check_v2_extras(vector)
    checks.update(check_native(body))
    decoded = body.get("decoded")
    if decoded is None:
        return checks
    native = body["payment"]["payloadKind"] == "ccd-exact-sponsored-v1"
    if native:
        reason, matched = decide_native(decoded, body["payment"]["transaction"]["sender"])
    else:
        reason, matched = decide_v2(decoded["matches"])
    verdict = body["verdict"]
    decision = {
        "decision.reason": verdict["reason"] == reason,
        "decision.matched": body["binding"]["matched"] == matched,
        "decision.accepted": body["binding"]["accepted"] == [m["namespace"] for m in decoded["matches"]],
    }
    mandate_on = body["policy"].get("mandate", "off") != "off"
    attestation_on = body["policy"].get("attestation") is not None
    if (mandate_on or attestation_on or verdict["reason"] == "token_invalid") and reason == "accountable":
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
        checks.update(check_attestation(vector))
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
