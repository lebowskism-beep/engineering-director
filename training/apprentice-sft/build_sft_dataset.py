#!/usr/bin/env python3
"""Build leakage-resistant SFT JSONL from independently approved Academy records."""
from __future__ import annotations
import argparse, hashlib, json, re, sys
from collections import Counter
from pathlib import Path
from typing import Any

SCHEMA_VERSION = 1
MAX_LINE_BYTES = 1_000_000
MAX_EXAMPLES = 100_000
MAX_MESSAGES = 64
MAX_CONTENT_CHARS = 32_000
ROLES = {"user", "assistant", "system"}
SECRET_PATTERNS = [
    re.compile(r"-----BEGIN (?:RSA |EC |OPENSSH )?PRIVATE KEY-----", re.I),
    re.compile(r"\bAKIA[0-9A-Z]{16}\b"),
    re.compile(r"\b(?:ghp|github_pat|gho|ghu|ghs|ghr)_[A-Za-z0-9_]{20,}\b"),
    re.compile(r"\bsk-[A-Za-z0-9_-]{20,}\b"),
    re.compile(r"(?i)\b(?:api[_-]?key|access[_-]?token|password|client[_-]?secret)\s*[:=]\s*['\"]?[A-Za-z0-9_./+=-]{8,}"),
]
PII_PATTERNS = [
    re.compile(r"\b[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}\b", re.I),
    re.compile(r"\b\d{3}-\d{2}-\d{4}\b"),
    re.compile(r"(?<!\d)(?:\+?1[ .-]?)?(?:\(?\d{3}\)?[ .-]?)\d{3}[ .-]\d{4}(?!\d)"),
]

class Rejected(ValueError):
    pass

def digest(data: bytes) -> str:
    return hashlib.sha256(data).hexdigest()

def canonical(value: Any) -> bytes:
    return json.dumps(value, ensure_ascii=False, sort_keys=True, separators=(",", ":")).encode()

def required(obj: dict[str, Any], key: str, limit: int = 4096) -> str:
    value = obj.get(key)
    if not isinstance(value, str) or not value.strip() or len(value) > limit:
        raise Rejected("invalid_" + key)
    return value.strip()

def scan_text(value: str) -> None:
    if any(p.search(value) for p in SECRET_PATTERNS):
        raise Rejected("secret_pattern")
    if any(p.search(value) for p in PII_PATTERNS):
        raise Rejected("possible_personal_data")

def validate(record: Any, target: str, base: str, revision: str) -> dict[str, Any]:
    if not isinstance(record, dict) or record.get("schema_version") != SCHEMA_VERSION:
        raise Rejected("schema_version")
    eid, group = required(record, "example_id", 200), required(record, "group_id", 300)
    if record.get("status") != "approved":
        raise Rejected("not_independently_approved")
    if required(record, "target_model_id") != target:
        raise Rejected("wrong_target_model")
    if required(record, "base_model_id") != base:
        raise Rejected("wrong_base_model")
    if required(record, "base_model_revision") != revision:
        raise Rejected("wrong_base_revision")
    author, reviewer = required(record, "author_id", 200), required(record, "reviewer_id", 200)
    if author == reviewer:
        raise Rejected("not_independent_review")
    verified = required(record, "verified_at", 80)
    if not re.fullmatch(r"\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d+)?(?:Z|[+-]\d\d:\d\d)", verified):
        raise Rejected("invalid_verified_at")
    rights = record.get("rights")
    if not isinstance(rights, dict) or rights.get("status") != "cleared":
        raise Rejected("rights_not_cleared")
    if rights.get("consent") not in {"granted", "not_required"}:
        raise Rejected("consent_not_cleared")
    rights_basis = required(rights, "basis", 1000)
    artifact = record.get("source_artifact")
    if not isinstance(artifact, dict):
        raise Rejected("missing_source_artifact")
    artifact_meta = {k: required(artifact, k, 2000 if k == "ref" else 300) for k in ("ref", "revision", "sha256")}
    if not re.fullmatch(r"[a-f0-9]{64}", artifact_meta["sha256"]):
        raise Rejected("invalid_artifact_hash")
    evidence = record.get("evidence")
    if not isinstance(evidence, list) or not 1 <= len(evidence) <= 100:
        raise Rejected("missing_evidence")
    refs, clean_evidence = set(), []
    for item in evidence:
        if not isinstance(item, dict):
            raise Rejected("invalid_evidence")
        ref, sha, kind = required(item, "ref", 2000), required(item, "sha256", 64), required(item, "kind", 50)
        if ref in refs or not re.fullmatch(r"[a-f0-9]{64}", sha):
            raise Rejected("duplicate_or_invalid_evidence")
        if kind not in {"explicit_user", "source_backed", "execution_backed", "test_backed", "external"}:
            raise Rejected("unsupported_evidence_kind")
        refs.add(ref)
        clean_evidence.append({"ref": ref, "sha256": sha, "kind": kind})
    messages = record.get("messages")
    if not isinstance(messages, list) or not 2 <= len(messages) <= MAX_MESSAGES:
        raise Rejected("invalid_messages")
    clean, previous, assistant_seen = [], None, False
    for index, message in enumerate(messages):
        if not isinstance(message, dict) or message.get("role") not in ROLES:
            raise Rejected("invalid_message_role")
        role, content = message["role"], message.get("content")
        if not isinstance(content, str) or not content.strip() or len(content) > MAX_CONTENT_CHARS:
            raise Rejected("invalid_message_content")
        if role == "system" and index != 0:
            raise Rejected("system_message_not_first")
        if role == previous and role != "system":
            raise Rejected("non_alternating_dialogue")
        if role == "assistant":
            assistant_seen = True
        scan_text(content)
        clean.append({"role": role, "content": content.strip()})
        previous = role
    if not assistant_seen or clean[-1]["role"] != "assistant":
        raise Rejected("assistant_completion_required")
    return {
        "example_id": eid, "group_id": group, "messages": clean,
        "provenance": {
            "author_id": author, "reviewer_id": reviewer, "verified_at": verified,
            "source_artifact": artifact_meta, "evidence": clean_evidence,
            "rights": {"status": "cleared", "consent": rights["consent"], "basis": rights_basis},
        },
    }

def split_group(group: str, seed: str) -> str:
    bucket = int.from_bytes(hashlib.sha256((seed + "\0" + group).encode()).digest()[:8], "big") % 10000
    return "train" if bucket < 8000 else ("validation" if bucket < 9000 else "test")

def build(input_path: Path, output_dir: Path, *, target_model_id: str, base_model_id: str,
          base_model_revision: str, seed: str) -> dict[str, Any]:
    if not input_path.is_file():
        raise FileNotFoundError(input_path)
    accepted, rejected, ids, contents = [], Counter(), set(), set()
    with input_path.open("rb") as source:
        for raw in source:
            if not raw.strip():
                continue
            if len(raw) > MAX_LINE_BYTES:
                rejected["line_too_large"] += 1
                continue
            try:
                item = validate(json.loads(raw), target_model_id, base_model_id, base_model_revision)
                if item["example_id"] in ids:
                    raise Rejected("duplicate_example_id")
                content_hash = digest(canonical(item["messages"]))
                if content_hash in contents:
                    raise Rejected("duplicate_content")
                ids.add(item["example_id"])
                contents.add(content_hash)
                item["content_sha256"] = content_hash
                item["split"] = split_group(item["group_id"], seed)
                accepted.append(item)
                if len(accepted) > MAX_EXAMPLES:
                    raise Rejected("example_limit_exceeded")
            except (json.JSONDecodeError, UnicodeDecodeError):
                rejected["invalid_json"] += 1
            except Rejected as exc:
                rejected[str(exc)] += 1
    output_dir.mkdir(parents=True, exist_ok=True)
    buckets = {name: [] for name in ("train", "validation", "test")}
    manifest_examples = []
    for item in sorted(accepted, key=lambda x: x["example_id"]):
        buckets[item["split"]].append({"messages": item["messages"]})
        manifest_examples.append({k: item[k] for k in ("example_id", "group_id", "split", "content_sha256", "provenance")})
    hashes = {}
    for name, records in buckets.items():
        payload = b"".join(canonical(record) + b"\n" for record in records)
        filename = name + ".jsonl"
        (output_dir / filename).write_bytes(payload)
        hashes[filename] = digest(payload)
    manifest = {
        "schema_version": 1, "format": "chat_messages_jsonl",
        "target_model_id": target_model_id, "base_model_id": base_model_id,
        "base_model_revision": base_model_revision, "split_seed": seed,
        "split_policy": {"train": 0.8, "validation": 0.1, "test": 0.1, "grouped_by": "group_id"},
        "counts": {k: len(v) for k, v in buckets.items()}, "accepted": len(accepted),
        "rejected": dict(sorted(rejected.items())), "outputs": hashes,
        "examples": manifest_examples, "training_status": "dataset_only_no_weights_changed",
    }
    (output_dir / "manifest.json").write_text(json.dumps(manifest, ensure_ascii=False, indent=2, sort_keys=True) + "\n", encoding="utf-8")
    return manifest

def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--input", required=True, type=Path)
    parser.add_argument("--output-dir", required=True, type=Path)
    parser.add_argument("--target-model-id", required=True)
    parser.add_argument("--base-model-id", required=True)
    parser.add_argument("--base-model-revision", required=True)
    parser.add_argument("--seed", default="apprentice-sft-v1")
    args = parser.parse_args(argv)
    try:
        result = build(args.input, args.output_dir, target_model_id=args.target_model_id,
                       base_model_id=args.base_model_id, base_model_revision=args.base_model_revision, seed=args.seed)
    except (OSError, ValueError) as exc:
        print("dataset build failed: " + str(exc), file=sys.stderr)
        return 2
    print(json.dumps({k: result[k] for k in ("accepted", "rejected", "counts", "outputs", "training_status")}, indent=2))
    return 0 if result["accepted"] else 1

if __name__ == "__main__":
    raise SystemExit(main())
