"""Offline ETL freshness smoke using an exact CI image and a separate source checkout.

Run on a Linux Docker host after installing the checkout's Linux dependencies:
  npm ci --prefix /path/to/clean/revision/checkout
  python3 scripts/verify_etl_image_candidate.py --image sha256:<64 hex> \
      --revision <40 hex> --source /path/to/clean/revision/checkout

The image supplies Node/npm; the checkout supplies the same read-only source and
node_modules mounts as the OVH ETL runner. Only a disposable SQLite file is writable.
Install node_modules from that revision's package-lock.json immediately before
running this check; this smoke exercises dependencies but does not attest their
provenance. It does not exercise API jobs, production data, OVH guards, or deploy.
"""

import argparse
from contextlib import closing
from datetime import datetime, timezone
import json
from pathlib import Path
import re
import sqlite3
import subprocess
import sys
import tempfile
import uuid


IMAGE_ID = re.compile(r"sha256:[0-9a-f]{64}\Z")
REVISION = re.compile(r"[0-9a-f]{40}\Z")
MOUNTS = ("node_modules", "scripts", "src", "tsconfig.json",
          "tsconfig.sync.json", "package.json")
LABEL = "org.opencontainers.image.revision"
SMOKE_LABEL = "ovh.todaypharm-etl-smoke"


def run(args, *, timeout=30):
    return subprocess.run(args, check=True, capture_output=True, text=True,
                          timeout=timeout)


def validate_source(source, revision):
    source = Path(source).resolve(strict=True)
    if not source.is_dir() or not (source / ".git").exists():
        raise ValueError("source must be a Git checkout")
    if run(["git", "-C", str(source), "rev-parse", "HEAD"]).stdout.strip() != revision:
        raise ValueError("source revision differs from candidate")
    if run(["git", "-C", str(source), "status", "--porcelain",
            "--untracked-files=all", "--", "scripts", "src", "package.json",
            "tsconfig.json", "tsconfig.sync.json", "package-lock.json"]).stdout:
        raise ValueError("source has mounted edits or untracked files")
    for relative in MOUNTS:
        path = source / relative
        if not path.exists() or path.is_symlink():
            raise ValueError("source runtime dependency missing: " + relative)
    for relative in ("node_modules/.bin/ts-node", "node_modules/@libsql/client",
                     "node_modules/dotenv", "scripts/check-sync-freshness.ts"):
        if not (source / relative).exists():
            raise ValueError("source runtime dependency missing: " + relative)
    return source


def validate_image(image, revision):
    if not IMAGE_ID.fullmatch(image):
        raise ValueError("image must be an exact sha256 ID")
    info = json.loads(run(["docker", "image", "inspect", image]).stdout)
    if len(info) != 1 or info[0].get("Id") != image:
        raise ValueError("candidate image identity differs")
    labels = info[0].get("Config", {}).get("Labels") or {}
    if labels.get(LABEL) != revision or info[0].get("Os") != "linux" or info[0].get("Architecture") != "amd64":
        raise ValueError("candidate image revision or platform differs")


def create_fixture(path, *, stale):
    with closing(sqlite3.connect(path)) as db:
        db.execute("CREATE TABLE public_data_sync_runs (source TEXT, finished_at TEXT, status TEXT, verification_status TEXT)")
        now = datetime.now(timezone.utc).isoformat()
        for source in ("pharmacies", "hff", "medicines"):
            if stale and source == "pharmacies":
                continue
            db.execute("INSERT INTO public_data_sync_runs VALUES (?, ?, 'success', 'passed')",
                       (source, now))
        db.commit()


def command(image, source, db_dir, run_id):
    name = "todaypharm-etl-smoke-" + run_id
    args = ["docker", "run", "--rm", "--pull", "never", "--network", "none",
            "--name", name, "--label", f"{SMOKE_LABEL}={run_id}",
            "--read-only", "--user", "1001:1001", "--cap-drop", "ALL",
            "--security-opt", "no-new-privileges", "--pids-limit", "128",
            "--memory", "1g", "--cpus", "0.5", "--tmpfs",
            "/tmp:rw,nosuid,nodev,size=64m", "--tmpfs",
            "/app:rw,nosuid,nodev,noexec,mode=0755,size=64m",
            "--workdir", "/app", "--mount",
            f"type=bind,source={db_dir},target=/data", "--env",
            "TURSO_DATABASE_URL=file:/data/todaypharm.sqlite", "--env",
            "TURSO_AUTH_TOKEN=local-file-unused", "--env",
            "TS_NODE_TRANSPILE_ONLY=true", "--env", "npm_config_cache=/tmp/npm"]
    for relative in MOUNTS:
        args += ["--mount", f"type=bind,source={source / relative},target=/app/{relative},readonly"]
    return args + ["--entrypoint", "npm", image, "run", "check:sync-freshness"]


def bounded_output(value):
    if isinstance(value, str):
        value = value.encode("utf-8", errors="replace")
    return repr((value or b"")[:2048].decode("utf-8", errors="replace"))


def cleanup_container(name, run_id):
    inspected = subprocess.run(["docker", "container", "inspect", name],
                               check=False, capture_output=True, text=True, timeout=15)
    if inspected.returncode != 0:
        if "No such object" in inspected.stderr or "No such container" in inspected.stderr:
            return
        raise RuntimeError("smoke container cleanup unverified: inspect failed")
    details = json.loads(inspected.stdout)
    if len(details) != 1 or details[0].get("Name") != "/" + name or \
            (details[0].get("Config", {}).get("Labels") or {}).get(SMOKE_LABEL) != run_id:
        raise RuntimeError("smoke container cleanup unverified: identity differs")
    container_id = details[0].get("Id")
    if not isinstance(container_id, str) or not re.fullmatch(r"[0-9a-f]{64}", container_id):
        raise RuntimeError("smoke container cleanup unverified: invalid ID")
    subprocess.run(["docker", "rm", "-f", container_id], check=True,
                   capture_output=True, text=True, timeout=30)
    after = subprocess.run(["docker", "container", "inspect", container_id],
                           check=False, capture_output=True, text=True, timeout=15)
    if after.returncode == 0 or not ("No such object" in after.stderr or
                                     "No such container" in after.stderr):
        raise RuntimeError("smoke container cleanup unverified: still present")


def run_fixture(image, source, db_dir):
    run_id = uuid.uuid4().hex
    name = "todaypharm-etl-smoke-" + run_id
    try:
        return run(command(image, source, db_dir, run_id), timeout=120).stdout
    except (subprocess.CalledProcessError, subprocess.TimeoutExpired) as error:
        diagnosis = ("synthetic Docker ETL failed: " + type(error).__name__ +
                     " stdout=" + bounded_output(error.stdout) +
                     " stderr=" + bounded_output(error.stderr))
        try:
            cleanup_container(name, run_id)
        except (OSError, ValueError, RuntimeError, subprocess.SubprocessError) as cleanup_error:
            raise RuntimeError(diagnosis + "; " + str(cleanup_error)) from error
        raise RuntimeError(diagnosis) from error


def verify(image, revision, source):
    if not REVISION.fullmatch(revision):
        raise ValueError("invalid revision")
    source = validate_source(source, revision)
    validate_image(image, revision)
    observed = []
    with tempfile.TemporaryDirectory(prefix="todaypharm-etl-smoke-") as root:
        root = Path(root)
        root.chmod(0o755)
        for stale, expected in ((False, "none"), (True, "pharmacies")):
            db_dir = root / ("stale" if stale else "fresh")
            db_dir.mkdir(mode=0o777)
            db_dir.chmod(0o777)
            db_path = db_dir / "todaypharm.sqlite"
            create_fixture(db_path, stale=stale)
            db_path.chmod(0o666)
            output = run_fixture(image, source, db_dir)
            marker = re.findall(r"(?m)^\[sync-freshness\] stale_sources=([^\r\n]*)\r?$", output)
            if marker != [expected]:
                raise ValueError("ETL freshness result differs: " + expected)
            observed.append(expected)
    return {"imageId": image, "sourceRevision": revision,
            "sourceDependencies": "mounted from checkout", "network": "none",
            "nodeModulesProvenance": "not attested by this smoke",
            "fixture": "disposable", "freshnessCases": observed}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--image", required=True)
    parser.add_argument("--revision", required=True)
    parser.add_argument("--source", required=True, type=Path)
    args = parser.parse_args()
    try:
        result = verify(args.image, args.revision, args.source)
    except (OSError, ValueError, RuntimeError, subprocess.SubprocessError, sqlite3.Error,
            json.JSONDecodeError) as exc:
        parser.exit(1, f"ETL candidate smoke failed: {type(exc).__name__}: {exc}\n")
    print(json.dumps(result, sort_keys=True))


if __name__ == "__main__":
    main()
