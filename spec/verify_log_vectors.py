"""Independent verifier for the receipt log, the anchor data, the agent log and the dispute bundle (Stage 4).

It reads receipt-log-v1.vectors.json or bundle-v1.vectors.json and re-derives, with the standard library only and no code from
the TypeScript implementation, what each vector says:

  * the RFC 8785 canonical form of an entry and its SHA-256 (the entry hash), written here from the RFC;
  * the chain of hashes: contiguous seqs from 1, prev, hash, the form of every field, the meaning of receipt and settlement
    entries, and the FIRST entry that breaks, with the reason;
  * the 81 bytes of an anchor (tag, the 32 bytes inside the base58check account address, the seq, the head), and which bytes are
    not an anchor;
  * for a bundle: the part hashes of the manifest, the string the manifest signature is over, every receipt's id, the log
    segment's chain, that every receipt is in the segment, and the anchors against the segment.

It does NOT check a secp256k1 signature (the standard library has no secp256k1 and no keccak): the recorder signatures of the
receipts and of the manifest are checked by the TypeScript verifier only. It compares the string a manifest was signed over, so a
changed manifest is caught here as "the signature cannot hold", and it says so.

Usage: python3 -I spec/verify_log_vectors.py spec/vectors/receipt-log-v1.vectors.json
       python3 -I spec/verify_log_vectors.py spec/vectors/bundle-v1.vectors.json
"""

import hashlib
import json
import re
import struct
import sys

GENESIS = "0" * 64
HEX64 = re.compile(r"^[0-9a-f]{64}$")
DECIMAL = re.compile(r"^(0|[1-9][0-9]{0,18})$")
SEQ = re.compile(r"^[1-9][0-9]{0,18}$")
B58 = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz"
MAX_SEQ = 9_999_999_999_999_999_999


# --- RFC 8785, for the values these formats hold: strings, booleans, null, arrays and objects (no number is written) -------

def jcs_string(s):
    out = ['"']
    for ch in s:
        o = ord(ch)
        if ch == '"':
            out.append('\\"')
        elif ch == "\\":
            out.append("\\\\")
        elif ch == "\b":
            out.append("\\b")
        elif ch == "\f":
            out.append("\\f")
        elif ch == "\n":
            out.append("\\n")
        elif ch == "\r":
            out.append("\\r")
        elif ch == "\t":
            out.append("\\t")
        elif o < 0x20:
            out.append("\\u%04x" % o)
        else:
            out.append(ch)
    out.append('"')
    return "".join(out)


def canonical(v):
    if v is None:
        return "null"
    if v is True:
        return "true"
    if v is False:
        return "false"
    if isinstance(v, str):
        return jcs_string(v)
    if isinstance(v, bool) or isinstance(v, (int, float)):
        raise ValueError("a number: these formats write every number as a decimal string")
    if isinstance(v, list):
        return "[" + ",".join(canonical(x) for x in v) + "]"
    if isinstance(v, dict):
        # property names sorted by UTF-16 code units, as RFC 8785 requires
        keys = sorted(v.keys(), key=lambda k: k.encode("utf-16-be"))
        return "{" + ",".join(jcs_string(k) + ":" + canonical(v[k]) for k in keys) + "}"
    raise ValueError("not JSON")


def sha256_hex(text):
    return hashlib.sha256(text.encode("utf-8")).hexdigest()


def entry_hash(entry):
    return sha256_hex(canonical({k: v for k, v in entry.items() if k != "hash"}))


# --- the shape of an entry -----------------------------------------------------------------------------------------------

def is_str(v, pattern=None):
    return isinstance(v, str) and (pattern is None or pattern.search(v) is not None)


def receipt_entry_ok(e):
    return (
        isinstance(e, dict)
        and sorted(e.keys()) == sorted(["seq", "kind", "receiptId", "recordedAtUnix", "prev", "hash"])
        and is_str(e["seq"], SEQ)
        and e["kind"] in ("receipt", "settlement")
        and is_str(e["receiptId"], HEX64)
        and is_str(e["recordedAtUnix"], DECIMAL)
        and is_str(e["prev"], HEX64)
        and is_str(e["hash"], HEX64)
    )


PRINTABLE = re.compile(r"^[\x20-\x7e]{0,200}$")
ORIGIN = re.compile(r"^https?://[^/\s?#]{1,200}$")
SETTLEMENT = re.compile(r"^(0x[0-9a-fA-F]{64}|[0-9a-f]{64})$")


def block_ok(b):
    return b is None or (
        isinstance(b, dict) and sorted(b.keys()) == ["hash", "height"] and is_str(b["height"], DECIMAL) and is_str(b["hash"], HEX64)
    )


def null_or(v, f):
    return v is None or (isinstance(v, str) and f(v))


def agent_entry_ok(e):
    if not isinstance(e, dict) or sorted(e.keys()) != sorted(
        ["seq", "sellerOrigin", "receiptIdHeader", "settlementTx", "rail", "payer", "payTo", "amount", "asset", "block", "payeeCheck", "outcome", "prev", "hash"]
    ):
        return False
    p = e["payeeCheck"]
    short = lambda s: PRINTABLE.search(s) is not None and len(s) > 0
    return (
        is_str(e["seq"], SEQ)
        and is_str(e["sellerOrigin"], ORIGIN)
        and null_or(e["receiptIdHeader"], lambda s: HEX64.search(s) is not None)
        and null_or(e["settlementTx"], lambda s: SETTLEMENT.search(s) is not None)
        and e["rail"] in (None, "evm", "ccd")
        and null_or(e["payer"], short)
        and null_or(e["payTo"], short)
        and null_or(e["amount"], lambda s: DECIMAL.search(s) is not None)
        and null_or(e["asset"], short)
        and block_ok(e["block"])
        and isinstance(p, dict)
        and sorted(p.keys()) == sorted(["policy", "checked", "accountable", "reason", "owner", "token", "namespace", "block"])
        and p["policy"] in ("off", "record", "require")
        and isinstance(p["checked"], bool)
        and isinstance(p["accountable"], bool)
        and isinstance(p["reason"], str)
        and PRINTABLE.search(p["reason"]) is not None
        and null_or(p["owner"], lambda s: PRINTABLE.search(s) is not None)
        and null_or(p["token"], lambda s: PRINTABLE.search(s) is not None)
        and null_or(p["namespace"], lambda s: PRINTABLE.search(s) is not None)
        and block_ok(p["block"])
        and e["outcome"] in ("paid", "seller_refused", "payee_refused", "preflight_refused", "no_acceptable_requirement", "failed")
        and is_str(e["prev"], HEX64)
        and is_str(e["hash"], HEX64)
    )


# --- the chain -------------------------------------------------------------------------------------------------------------

def chain(entries, shape, first_prev=GENESIS, first_seq=1):
    """Returns ('ok', count, head) or ('break', index, seq, reason), naming the first entry that breaks."""
    prev, seq = first_prev, first_seq
    for index, e in enumerate(entries):
        if not shape(e):
            s = e.get("seq") if isinstance(e, dict) and isinstance(e.get("seq"), str) else None
            return ("break", index, s, "entry_malformed")
        if e["seq"] != str(seq):
            return ("break", index, e["seq"], "seq_not_contiguous")
        if e["prev"] != prev:
            return ("break", index, e["seq"], "prev_mismatch")
        if e["hash"] != entry_hash(e):
            return ("break", index, e["seq"], "hash_mismatch")
        prev, seq = e["hash"], seq + 1
    head = None if not entries else {"seq": entries[-1]["seq"], "hash": entries[-1]["hash"]}
    return ("ok", len(entries), head)


def receipt_log(entries, first_prev=GENESIS, first_seq=1, segment=False):
    result = chain(entries, receipt_entry_ok, first_prev, first_seq)
    limit = len(entries) if result[0] == "ok" else result[1]
    receipts, settled = set(), set()
    for index in range(limit):
        e = entries[index]
        if e["kind"] == "receipt":
            if e["receiptId"] in receipts:
                return ("break", index, e["seq"], "receipt_id_repeated")
            receipts.add(e["receiptId"])
        else:
            if not segment and e["receiptId"] not in receipts:
                return ("break", index, e["seq"], "settlement_without_receipt")
            if e["receiptId"] in settled:
                return ("break", index, e["seq"], "settlement_repeated")
            settled.add(e["receiptId"])
    return result


def as_expect(result):
    if result[0] == "ok":
        return {"ok": True, "count": result[1], "head": result[2]}
    return {"ok": False, "index": result[1], "seq": result[2], "reason": result[3]}


# --- the anchor data -------------------------------------------------------------------------------------------------------

def b58_decode(text):
    n = 0
    for ch in text:
        i = B58.find(ch)
        if i < 0:
            return None
        n = n * 58 + i
    raw = n.to_bytes((n.bit_length() + 7) // 8, "big") if n else b""
    pad = len(text) - len(text.lstrip("1"))
    return b"\x00" * pad + raw


def b58_encode(raw):
    n = int.from_bytes(raw, "big")
    out = ""
    while n:
        n, r = divmod(n, 58)
        out = B58[r] + out
    return "1" * (len(raw) - len(raw.lstrip(b"\x00"))) + out


def account_bytes(address):
    """The 32 bytes inside a Concordium account address: base58check with version byte 1 and a 4-byte double-SHA-256 checksum."""
    raw = b58_decode(address)
    if raw is None or len(raw) != 37 or raw[0] != 1:
        raise ValueError("not an account address")
    if hashlib.sha256(hashlib.sha256(raw[:33]).digest()).digest()[:4] != raw[33:]:
        raise ValueError("bad checksum")
    return raw[1:33]


def account_address(bytes32):
    payload = b"\x01" + bytes32
    return b58_encode(payload + hashlib.sha256(hashlib.sha256(payload).digest()).digest()[:4])


def encode_anchor(seller, seq, head):
    if not (1 <= int(seq) <= MAX_SEQ):
        raise ValueError("seq")
    return b"aa-log/v1" + account_bytes(seller) + struct.pack(">Q", int(seq)) + bytes.fromhex(head)


def decode_anchor(data):
    if len(data) != 81 or data[:9] != b"aa-log/v1":
        return None
    seq = struct.unpack(">Q", data[41:49])[0]
    if seq < 1 or seq > MAX_SEQ:
        return None
    return {"seller": account_address(data[9:41]), "seq": str(seq), "head": data[49:81].hex()}


def anchors_offline(entries, anchors):
    by_seq = {e["seq"]: e["hash"] for e in entries}
    for index, a in enumerate(anchors):
        ok = (
            isinstance(a, dict)
            and sorted(a.keys()) == sorted(["txHash", "block", "seq", "head", "seller", "atUnix"])
            and is_str(a["txHash"], HEX64)
            and is_str(a["block"], HEX64)
            and is_str(a["seq"], SEQ)
            and is_str(a["head"], HEX64)
            and is_str(a["seller"])
            and is_str(a["atUnix"], DECIMAL)
        )
        if not ok:
            return {"index": index, "reason": "anchor_malformed"}
        if a["seq"] not in by_seq:
            return {"index": index, "reason": "anchor_seq_not_in_log"}
        if by_seq[a["seq"]] != a["head"]:
            return {"index": index, "reason": "anchor_head_not_in_log"}
    return None


# --- the vector files ---------------------------------------------------------------------------------------------------

failures = 0


def report(name, ok, detail=""):
    global failures
    if not ok:
        failures += 1
    print(f"{name}: {'ok' if ok else 'FAIL ' + detail}")


def verify_receipt_log_doc(doc):
    logs = {}
    for v in doc["logs"]:
        seg = v.get("segment")
        result = receipt_log(v["entries"], seg["firstPrev"], int(seg["firstSeq"]), True) if seg else receipt_log(v["entries"])
        got, want = as_expect(result), v["expect"]
        report(f"log {v['name']}", got == want, f"python says {got}, the vector says {want}")
        logs[v["name"]] = v["entries"]
    for v in doc["anchorCases"]:
        got = anchors_offline(logs[v["log"]], v["anchors"])
        report(f"anchors {v['name']}", got == v["expect"], f"python says {got}, the vector says {v['expect']}")
    for v in doc["anchorData"]:
        data = bytes.fromhex(v["hex"])
        decoded = decode_anchor(data)
        if v["valid"]:
            claim = v["claim"]
            ok = decoded == claim and encode_anchor(claim["seller"], claim["seq"], claim["head"]) == data and len(data) == 81 < doc["anchor"]["registerDataLimitBytes"]
        else:
            ok = decoded is None
        report(f"anchor data {v['name']}", ok, f"decoded {decoded}")
    for v in doc["agentLogs"]:
        got, want = as_expect(chain(v["entries"], agent_entry_ok)), v["expect"]
        report(f"agent log {v['name']}", got == want, f"python says {got}, the vector says {want}")


def verify_bundle_doc(doc):
    prefix = doc["signaturePrefix"]
    for v in doc["vectors"]:
        b = v["bundle"]
        m = b["manifest"]
        failing = set(v["expectFailing"])
        name = v["name"]

        # the string the manifest signature is over: a changed manifest is not the one that was signed
        message = prefix + sha256_hex(canonical(m))
        if message != v["signedMessage"]:
            report(f"bundle {name}: manifest message", "manifest.signature" in failing, "the manifest differs from the signed one and the vector does not say so")
        else:
            report(f"bundle {name}: manifest message", True)

        # the part hashes
        by_name = {f"receipt/{r['id']}": r for r in b["receipts"]}
        if b["log"] is not None:
            by_name["log/entries"] = b["log"]["entries"]
            by_name["log/anchors"] = b["log"]["anchors"]
        if b["agentLog"] is not None:
            by_name["agentLog/entries"] = b["agentLog"]["entries"]
        bad = None
        for part in m["parts"]:
            if part["name"] not in by_name:
                bad = f"{part['name']} is listed and not present"
                break
            if sha256_hex(canonical(by_name[part["name"]])) != part["sha256"]:
                bad = f"{part['name']} has another hash"
                break
        if bad is None:
            listed = {p["name"] for p in m["parts"]}
            extra = [n for n in by_name if n not in listed]
            if extra:
                bad = f"{extra[0]} is present and not listed"
        report(f"bundle {name}: parts.hashes", (bad is not None) == ("parts.hashes" in failing), f"python says {bad}")

        # every receipt is the receipt its id says
        id_bad = next((r["id"] for r in b["receipts"] if sha256_hex(canonical(r["body"])) != r["id"]), None)
        if id_bad is not None:
            report(f"bundle {name}: receipts.id", "receipts" in failing, f"receipt {id_bad} is not the hash of its body and the vector does not say so")
        else:
            report(f"bundle {name}: receipts.id", True)

        # the log segment
        if m["log"] is not None and b["log"] is not None:
            seg = receipt_log(b["log"]["entries"], m["log"]["firstPrev"], int(m["log"]["fromSeq"]), True)
            seg_bad = seg[0] != "ok" or seg[2] is None or seg[2]["seq"] != m["log"]["toSeq"] or seg[2]["hash"] != m["log"]["head"]
            report(f"bundle {name}: log.segment", seg_bad == ("log.segment" in failing), f"python says {seg}")

            in_log = {}
            for e in b["log"]["entries"]:
                slot = in_log.setdefault(e.get("receiptId"), {"receipt": False, "settlement": False})
                slot[e.get("kind")] = True
            lacking = next(
                (r["id"] for r in b["receipts"] if r["id"] not in in_log or not in_log[r["id"]]["receipt"] or ("settlement" in r and not in_log[r["id"]]["settlement"])),
                None,
            )
            report(f"bundle {name}: log.contains", (lacking is not None) == ("log.contains" in failing), f"python says {lacking}")

            problem = anchors_offline(b["log"]["entries"], b["log"]["anchors"])
            anchored_bad = problem is not None or (m["log"]["anchored"] and not any(a.get("seq") == m["log"]["toSeq"] for a in b["log"]["anchors"]))
            report(f"bundle {name}: log.anchors", anchored_bad == ("log.anchors" in failing), f"python says {problem}")

        # the agent segment
        if m["agentLog"] is not None and b["agentLog"] is not None:
            seg = chain(b["agentLog"]["entries"], agent_entry_ok, m["agentLog"]["firstPrev"], int(m["agentLog"]["fromSeq"]))
            seg_bad = seg[0] != "ok" or seg[2] is None or seg[2]["seq"] != m["agentLog"]["toSeq"] or seg[2]["hash"] != m["agentLog"]["head"]
            report(f"bundle {name}: agentLog.segment", seg_bad == ("agentLog.segment" in failing), f"python says {seg}")


def main(path):
    with open(path, encoding="utf-8") as f:
        doc = json.load(f)
    if "logs" in doc:
        verify_receipt_log_doc(doc)
    elif "signaturePrefix" in doc:
        verify_bundle_doc(doc)
    else:
        raise SystemExit("not a vector file this verifier knows")
    return failures


if __name__ == "__main__":
    sys.exit(1 if main(sys.argv[1]) else 0)
