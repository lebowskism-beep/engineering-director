#!/usr/bin/env python3
"""Offline curriculum sequencer. Does not invoke an LLM or install software."""
from __future__ import annotations
import argparse
import hashlib
import json
import sys
from datetime import datetime, timezone
from pathlib import Path

HERE = Path(__file__).resolve().parent
CURRICULUM = HERE / "curriculum.json"


def load_state(path: Path) -> dict:
    if not path.exists():
        return {"schema_version": 1, "completed": {}, "attempts": [], "updated_at": None}
    data = json.loads(path.read_text(encoding="utf-8"))
    if data.get("schema_version") != 1 or not isinstance(data.get("completed"), dict) or not isinstance(data.get("attempts"), list):
        raise ValueError("unsupported or malformed progress state")
    return data


def load_curriculum() -> dict:
    data = json.loads(CURRICULUM.read_text(encoding="utf-8"))
    ids = [m["id"] for m in data["modules"]]
    if len(ids) != len(set(ids)):
        raise ValueError("duplicate module IDs in curriculum")
    known = set(ids)
    for module in data["modules"]:
        missing = set(module.get("prerequisites", [])) - known
        if missing:
            raise ValueError(f"{module['id']} has unknown prerequisites: {sorted(missing)}")
    return data


def next_module(curriculum: dict, state: dict) -> dict | None:
    done = state["completed"]
    for module in curriculum["modules"]:
        if module["id"] in done and done[module["id"]].get("status") == "verified":
            continue
        if all(done.get(p, {}).get("status") == "verified" for p in module.get("prerequisites", [])):
            return module
    return None


def task_prompt(module: dict) -> str:
    checks = "\n".join(f"- {item}" for item in module["checks"])
    return f"""ACADEMY TASK: {module['title']}
Module ID: {module['id']}

Objective:
{module['deliverable']}

Required checks:
{checks}

Work in the assigned student workspace only. First inspect the available tools and constraints. Explain your plan, implement a small vertical slice, run relevant tests, diagnose failures, and preserve evidence. Do not claim a check passed without its actual output. Do not use paid services, alter credentials/providers, weaken requirements, or deploy production. Finish with changed files, commands, exit codes, test results, source hashes, limitations, and one proposed unseen transfer task."""


def atomic_write(path: Path, data: dict) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    temp = path.with_suffix(path.suffix + ".tmp")
    temp.write_text(json.dumps(data, indent=2) + "\n", encoding="utf-8")
    temp.replace(path)


def cmd_next(args: argparse.Namespace) -> int:
    curriculum, state = load_curriculum(), load_state(args.state)
    module = next_module(curriculum, state)
    if module is None:
        print("No currently eligible module. Check prerequisites and evidence.")
        return 0
    result = {"module": module, "prompt": task_prompt(module)}
    print(json.dumps(result, indent=2) if args.json else result["prompt"])
    return 0


def cmd_record(args: argparse.Namespace) -> int:
    curriculum, state = load_curriculum(), load_state(args.state)
    module = next((m for m in curriculum["modules"] if m["id"] == args.module), None)
    if module is None:
        print(f"unknown module: {args.module}", file=sys.stderr)
        return 2
    if args.status == "verified":
        missing = [p for p in module.get("prerequisites", []) if state["completed"].get(p, {}).get("status") != "verified"]
        if missing:
            print(f"cannot verify; prerequisites not verified: {', '.join(missing)}", file=sys.stderr)
            return 2
        if not args.evidence:
            print("verified status requires --evidence", file=sys.stderr)
            return 2
        evidence = Path(args.evidence).resolve()
        if not evidence.is_file():
            print(f"evidence file not found: {evidence}", file=sys.stderr)
            return 2
        evidence_hash = hashlib.sha256(evidence.read_bytes()).hexdigest()
    else:
        evidence_hash = None
    now = datetime.now(timezone.utc).isoformat()
    entry = {"module": args.module, "status": args.status, "evidence": args.evidence, "evidence_sha256": evidence_hash, "notes": args.notes, "recorded_at": now}
    state["attempts"].append(entry)
    if args.status == "verified":
        state["completed"][args.module] = {"status": "verified", "evidence": args.evidence, "evidence_sha256": evidence_hash, "verified_at": now}
    elif args.status == "failed":
        state["completed"].pop(args.module, None)
    state["updated_at"] = now
    atomic_write(args.state, state)
    print(json.dumps(entry, indent=2))
    return 0


def cmd_status(args: argparse.Namespace) -> int:
    curriculum, state = load_curriculum(), load_state(args.state)
    total = len(curriculum["modules"])
    completed = len(state["completed"])
    print(f"Verified modules: {completed}/{total}")
    for module in curriculum["modules"]:
        status = state["completed"].get(module["id"], {}).get("status", "not_started")
        print(f"{status:12} {module['id']}: {module['title']}")
    eligible = next_module(curriculum, state)
    print(f"Next eligible: {eligible['id']}" if eligible else "Next eligible: none")
    return 0


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--state", type=Path, default=Path("progress.json"), help="progress ledger path")
    sub = parser.add_subparsers(dest="command", required=True)
    p_next = sub.add_parser("next", help="emit the next eligible task")
    p_next.add_argument("--json", action="store_true")
    p_next.set_defaults(func=cmd_next)
    p_record = sub.add_parser("record", help="record an attempt or verified result")
    p_record.add_argument("--module", required=True)
    p_record.add_argument("--status", choices=["attempted", "failed", "verified"], required=True)
    p_record.add_argument("--evidence")
    p_record.add_argument("--notes", default="")
    p_record.set_defaults(func=cmd_record)
    p_status = sub.add_parser("status", help="show verified progress")
    p_status.set_defaults(func=cmd_status)
    args = parser.parse_args()
    try:
        return args.func(args)
    except (OSError, json.JSONDecodeError, ValueError) as exc:
        print(f"academy error: {exc}", file=sys.stderr)
        return 2


if __name__ == "__main__":
    raise SystemExit(main())
