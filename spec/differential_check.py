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


def main(path):
    with open(path, encoding="utf8") as fh:
        corpus = json.load(fh)
    results = []
    for item in corpus:
        if item["kind"] == "body":
            results.append(body_result(item["body"]))
        elif item["kind"] == "decide":
            results.append(decide_result(item["matches"]))
        else:
            raise ValueError(f"unknown item kind {item['kind']!r}")
    json.dump(results, sys.stdout)
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1]))
