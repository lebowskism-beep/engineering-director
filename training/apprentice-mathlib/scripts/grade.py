#!/usr/bin/env python3
"""Compile a student Lean file and an instructor-controlled contract.

Run from the root of an existing Lake project. This script does not install
packages, edit Lean files, or execute student-supplied shell commands.
"""
from __future__ import annotations

import argparse
import hashlib
import json
import os
import subprocess
import sys
from datetime import datetime, timezone
from pathlib import Path
from typing import Any


def sha256(path: Path) -> str:
    digest = hashlib.sha256()
    with path.open("rb") as handle:
        for chunk in iter(lambda: handle.read(1024 * 1024), b""):
            digest.update(chunk)
    return digest.hexdigest()


def safe_project_file(root: Path, raw: str) -> Path:
    candidate = (root / raw).resolve()
    try:
        candidate.relative_to(root)
    except ValueError as exc:
        raise ValueError(f"path must stay inside project root: {raw}") from exc
    if not candidate.is_file():
        raise FileNotFoundError(f"file does not exist: {raw}")
    if candidate.suffix != ".lean":
        raise ValueError(f"expected a .lean file: {raw}")
    return candidate


def run(command: list[str], cwd: Path, timeout: int) -> dict[str, Any]:
    try:
        proc = subprocess.run(
            command, cwd=cwd, text=True, capture_output=True,
            timeout=timeout, check=False, env=os.environ.copy()
        )
        return {
            "command": command, "exit_code": proc.returncode,
            "stdout": proc.stdout, "stderr": proc.stderr, "timed_out": False
        }
    except subprocess.TimeoutExpired as exc:
        def as_text(value: str | bytes | None) -> str:
            if isinstance(value, bytes):
                return value.decode(errors="replace")
            return value or ""
        return {
            "command": command, "exit_code": None,
            "stdout": as_text(exc.stdout), "stderr": as_text(exc.stderr),
            "timed_out": True
        }
    except FileNotFoundError as exc:
        return {
            "command": command, "exit_code": None, "stdout": "",
            "stderr": str(exc), "timed_out": False
        }


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--student", required=True, help="student .lean file, relative to project root")
    parser.add_argument("--contract", required=True, help="instructor contract .lean file, relative to project root")
    parser.add_argument("--out", required=True, help="JSON report path, relative to project root")
    parser.add_argument("--timeout", type=int, default=120, help="seconds per compiler invocation")
    args = parser.parse_args()

    root = Path.cwd().resolve()
    report_path = (root / args.out).resolve()
    try:
        report_path.relative_to(root)
        student = safe_project_file(root, args.student)
        contract = safe_project_file(root, args.contract)
        if report_path.suffix != ".json":
            raise ValueError("report path must end in .json")
        if report_path in {student, contract}:
            raise ValueError("report path must not overwrite a Lean source file")
        if args.timeout < 1:
            raise ValueError("timeout must be at least one second")
    except (ValueError, FileNotFoundError) as exc:
        print(f"preflight failed: {exc}", file=sys.stderr)
        return 2

    report: dict[str, Any] = {
        "schema_version": 1,
        "timestamp_utc": datetime.now(timezone.utc).isoformat(),
        "project_root": str(root),
        "student": {"path": str(student.relative_to(root)), "sha256": sha256(student)},
        "contract": {"path": str(contract.relative_to(root)), "sha256": sha256(contract)},
        "tool_versions": {}, "git_head": None, "results": {}, "overall": "blocked"
    }

    for label, command in {
        "lake": ["lake", "--version"],
        "lean": ["lake", "env", "lean", "--version"]
    }.items():
        result = run(command, root, args.timeout)
        report["tool_versions"][label] = result
        if result["exit_code"] != 0:
            report["blocker"] = f"{label} unavailable or failed"
            break

    if "blocker" not in report:
        git = run(["git", "rev-parse", "HEAD"], root, args.timeout)
        if git["exit_code"] == 0:
            report["git_head"] = git["stdout"].strip()

        student_result = run(
            ["lake", "env", "lean", str(student.relative_to(root))],
            root, args.timeout
        )
        report["results"]["student_compile"] = student_result

        if student_result["exit_code"] == 0:
            contract_result = run(
                ["lake", "env", "lean", str(contract.relative_to(root))],
                root, args.timeout
            )
            report["results"]["contract_compile"] = contract_result
            report["overall"] = "pass" if contract_result["exit_code"] == 0 else "fail"
        else:
            report["overall"] = "fail"

    report_path.parent.mkdir(parents=True, exist_ok=True)
    report_path.write_text(json.dumps(report, indent=2) + "\n", encoding="utf-8")
    print(json.dumps({
        "overall": report["overall"],
        "report": str(report_path.relative_to(root)),
        "git_head": report["git_head"],
        "blocker": report.get("blocker")
    }, indent=2))
    return 0 if report["overall"] == "pass" else 1


if __name__ == "__main__":
    raise SystemExit(main())
