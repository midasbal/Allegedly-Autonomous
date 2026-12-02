"""Differential check: computes, in Python only, what the TypeScript code computes for a corpus of inputs.

It reads a JSON corpus (a list of items) from the path given as the only argument and prints a JSON list of results, one
per item, in the same order. It shares no code with the TypeScript implementation. Only the standard library is used.

Item kinds:
  {"kind": "body", "body": <json>}
      -> {"bytesHex": canonical UTF-8 bytes of the body in hex, "id": sha256 of them in hex,
          "recorderV1": the recorder message string for version 1, "recorderV2": the same for version 2}
         or {"error": true} when the body has no canonical form (a lone surrogate, a number, a value that is not JSON).
  {"kind": "decide", "matches": [<decoded match>, ...]}
      -> {"reason": the v2 verdict reason, "matched": the namespace selected or null}
  {"kind": "mandate", "valueHex", "agentOwner", "slotUnix", "policy", "network", "asset", "payTo", "value"}
      -> {"status", "parsed", "decision", "reason", "field"}: the owner mandate status of the stored bytes at the block,
         and what it does to an accepted payment under policy "enforce" or "require"
  {"kind": "pin", "matches": [...], "expectedOwner"?, "continuedFrom"?}
      -> {"reason", "pin"}: the decision with a pin, where a pin that names a previous signer is a continuation

Usage: python3 -I spec/differential_check.py corpus.json
"""

import hashlib
import importlib.util
import json
import os
import sys

HERE = os.path.dirname(os.path.abspath(__file__))


def load(name):
    spec = importlib.util.spec_from_file_location(name, os.path.join(HERE, f"{name}.py"))
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


# the decision rule as the vector verifier states it, so that one place defines it in Python
verify_vectors = load("verify_vectors")


def body_result(body):
    try:
        text = verify_vectors.canonical(body)
        raw = text.encode("utf8")
    except (ValueError, TypeError, UnicodeEncodeError):
        return {"error": True}
    digest = hashlib.sha256(raw).hexdigest()
    return {
        "bytesHex": raw.hex(),
        "id": digest,
        "recorderV1": f"allegedly-autonomous/receipt/v1:{digest}",
        "recorderV2": f"allegedly-autonomous/receipt/v2:{digest}",
    }


def decide_result(matches):
    reason, matched = verify_vectors.decide_v2(matches)
    return {"reason": reason, "matched": matched}


def mandate_result(item):
    """The owner mandate: the status of stored bytes at one block, and what it does to an accepted payment."""
    status, parsed = verify_vectors.assess_mandate(item["valueHex"], item["agentOwner"], item["slotUnix"])
    decision, reason, field = verify_vectors.mandate_verdict(
        item["policy"], status, parsed, item["network"], item["asset"], item["payTo"], item["value"]
    )
    return {"status": status, "parsed": parsed, "decision": decision, "reason": reason, "field": field}


def pin_result(item):
    """The decision with a pin that may be a continuation: the reason, and what the receipt records about the pin."""
    reason, matched = verify_vectors.decide_v2(item["matches"])
    expected = item.get("expectedOwner")
    continued = item.get("continuedFrom")
    if reason != "accountable":
        return {"reason": reason, "pin": "none"}
    owner = next(m["keyOwner"] for m in item["matches"] if m["namespace"] == matched)
    if continued is not None and expected is None:
        return {"reason": "pin_mismatch", "pin": "fail"}
    if expected is not None and expected != owner:
        return {"reason": "pin_mismatch", "pin": "fail"}
    if continued is not None:
        return {"reason": "accountable", "pin": "continued"}
    return {"reason": "accountable", "pin": "pass" if expected is not None else "none"}


def main(path):
    with open(path, encoding="utf8") as fh:
        corpus = json.load(fh)
    results = []
    for item in corpus:
        if item["kind"] == "body":
            results.append(body_result(item["body"]))
        elif item["kind"] == "decide":
            results.append(decide_result(item["matches"]))
        elif item["kind"] == "mandate":
            results.append(mandate_result(item))
        elif item["kind"] == "pin":
            results.append(pin_result(item))
        else:
            raise ValueError(f"unknown item kind {item['kind']!r}")
    json.dump(results, sys.stdout)
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1]))
