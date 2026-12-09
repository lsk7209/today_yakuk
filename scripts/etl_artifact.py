"""Candidate CI packer and read-only validator for a TodayPharm ETL artifact.

Only tracked scripts/src plus fixed root files and npm-ci node_modules enter
the archive. Verification never extracts or connects to Docker or production.
"""
import argparse
import hashlib
import json
import os
from pathlib import Path, PurePosixPath
import re
import stat
import subprocess
import tarfile

SHA40 = re.compile(r"[0-9a-f]{40}\Z")
SHA256 = re.compile(r"[0-9a-f]{64}\Z")
IMAGE = re.compile(r"sha256:[0-9a-f]{64}\Z")
ROOT_FILES = ("package.json", "package-lock.json", "tsconfig.json", "tsconfig.sync.json")
SOURCE_DIRS = ("scripts", "src")
CONTENT_FILE = "content/reviews/publication-reviews.json"
MAX_FILES = 120000
MAX_BYTES = 4 * 1024**3
SENSITIVE = re.compile(r"(^|/)(\.env($|\.)|\.npmrc$|id_rsa$|id_ed25519$|credentials?($|\.(json|ya?ml|ini|toml)$)|[^/]+\.(pem|key|p12|pfx)$)", re.I)


def fail(code):
    raise ValueError(code)


def git(repo, *args):
    return subprocess.check_output(["git", "-C", str(repo), *args], stderr=subprocess.DEVNULL)


def sha(path):
    h = hashlib.sha256()
    with open(path, "rb") as stream:
        for block in iter(lambda: stream.read(1024 * 1024), b""):
            h.update(block)
    return h.hexdigest()


def validate_name(name):
    if not isinstance(name, str) or "\\" in name or "\x00" in name or name.startswith("/"):
        fail("BAD_PATH")
    parts = name.split("/")
    if not parts or any(part in ("", ".", "..") for part in parts) or SENSITIVE.search(name):
        fail("BAD_PATH")
    if name == CONTENT_FILE:
        return parts
    if parts[0] not in (*SOURCE_DIRS, "node_modules", *ROOT_FILES):
        fail("BAD_PATH")
    if parts[0] in ROOT_FILES and len(parts) != 1:
        fail("BAD_PATH")
    return parts


def link_target(name, target):
    if not target or target.startswith("/") or "\\" in target or "\x00" in target:
        fail("LINK_ESCAPE")
    parts = name.split("/")[:-1]
    for part in target.split("/"):
        if part == "..":
            if not parts:
                fail("LINK_ESCAPE")
            parts.pop()
        elif part not in ("", "."):
            parts.append(part)
    resolved = "/".join(parts)
    validate_name(resolved)
    return resolved


def inspect_archive(path):
    names = {}
    total = 0
    lock_hash = None
    with tarfile.open(path, "r:gz") as tar:
        for member in tar:
            validate_name(member.name)
            if member.name in names or len(names) >= MAX_FILES:
                fail("DUPLICATE_OR_LIMIT")
            if member.isdir():
                pass
            elif member.issym():
                link_target(member.name, member.linkname)
            elif member.isfile():
                if member.size < 0:
                    fail("SIZE_LIMIT")
                total += member.size
                if total > MAX_BYTES:
                    fail("SIZE_LIMIT")
                if member.name == "package-lock.json":
                    digest = hashlib.sha256()
                    stream = tar.extractfile(member)
                    for block in iter(lambda: stream.read(1024 * 1024), b""):
                        digest.update(block)
                    lock_hash = digest.hexdigest()
                else:
                    stream = tar.extractfile(member)
                    while stream.read(1024 * 1024):
                        pass
            else:
                fail("SPECIAL_FILE")
            names[member.name] = member
    for link in (m for m in names.values() if m.issym()):
        seen = {link.name}
        current = link
        for _ in range(32):
            target = link_target(current.name, current.linkname)
            if target not in names or target in seen:
                fail("LINK_DANGLING_OR_LOOP")
            current = names[target]
            if not current.issym():
                break
            seen.add(target)
        else:
            fail("LINK_LOOP")
    for name in names:
        parts = name.split("/")
        if any(names.get("/".join(parts[:index]), None) is not None and
               names["/".join(parts[:index])].issym() for index in range(1, len(parts))):
            fail("PATH_THROUGH_LINK")
    for required in (*ROOT_FILES, CONTENT_FILE, "scripts/check-sync-freshness.ts", "node_modules/.bin/ts-node"):
        if required not in names:
            fail("REQUIRED_MISSING")
    return lock_hash, len(names), total


def pack(args):
    repo = Path(args.repo).resolve(strict=True)
    revision = git(repo, "rev-parse", "HEAD").decode().strip()
    if not SHA40.fullmatch(revision) or revision != args.revision:
        fail("REVISION_MISMATCH")
    if git(repo, "status", "--porcelain", "--untracked-files=all", "--", *SOURCE_DIRS, *ROOT_FILES, CONTENT_FILE):
        fail("SOURCE_DIRTY")
    tracked = set(git(repo, "ls-files", "-z", "--", *SOURCE_DIRS, *ROOT_FILES, CONTENT_FILE).decode().strip("\x00").split("\x00"))
    if not {*ROOT_FILES, CONTENT_FILE}.issubset(tracked):
        fail("REQUIRED_MISSING")
    paths = set(tracked)
    node = repo / "node_modules"
    if not node.is_dir() or node.is_symlink():
        fail("NODE_MODULES_MISSING")
    for base, dirs, files in os.walk(node, followlinks=False):
        for item in dirs + files:
            paths.add((Path(base) / item).relative_to(repo).as_posix())
        dirs[:] = [d for d in dirs if not (Path(base) / d).is_symlink()]
    if len(paths) > MAX_FILES:
        fail("FILE_LIMIT")
    destination = Path(args.output)
    if destination.exists():
        fail("OUTPUT_EXISTS")
    destination.parent.mkdir(parents=True, exist_ok=True)
    with tarfile.open(destination, "x:gz", compresslevel=1, dereference=False) as tar:
        for name in sorted(paths):
            validate_name(name)
            path = repo / name
            info = path.lstat()
            if not (stat.S_ISREG(info.st_mode) or stat.S_ISDIR(info.st_mode) or stat.S_ISLNK(info.st_mode)):
                fail("SPECIAL_FILE")
            if stat.S_ISLNK(info.st_mode):
                link_target(name, os.readlink(path))
            tar.add(path, arcname=name, recursive=False)
    lock_hash, count, total = inspect_archive(destination)
    if lock_hash != sha(repo / "package-lock.json"):
        fail("LOCK_MISMATCH")
    manifest = {"revision": revision, "sourceTree": git(repo, "rev-parse", "HEAD^{tree}").decode().strip(),
                "imageId": args.image_id, "archiveSha256": sha(destination),
                "packageLockSha256": lock_hash, "members": count, "uncompressedBytes": total}
    with open(str(destination) + ".json", "x", encoding="utf-8") as output:
        json.dump(manifest, output, sort_keys=True)
        output.write("\n")
    return manifest


def verify(args):
    archive = Path(args.archive)
    manifest = json.loads(Path(args.manifest).read_text(encoding="utf-8"))
    if set(manifest) != {"revision", "sourceTree", "imageId", "archiveSha256",
                         "packageLockSha256", "members", "uncompressedBytes"}:
        fail("MANIFEST_FIELDS")
    if not SHA40.fullmatch(args.revision) or not IMAGE.fullmatch(args.image_id) or \
            manifest["revision"] != args.revision or manifest["imageId"] != args.image_id or \
            not SHA40.fullmatch(manifest["sourceTree"]) or \
            not SHA256.fullmatch(manifest["archiveSha256"]) or \
            not SHA256.fullmatch(manifest["packageLockSha256"]):
        fail("IDENTITY_MISMATCH")
    if sha(archive) != manifest["archiveSha256"]:
        fail("ARCHIVE_HASH_MISMATCH")
    lock_hash, count, total = inspect_archive(archive)
    if (lock_hash, count, total) != (manifest["packageLockSha256"],
                                      manifest["members"], manifest["uncompressedBytes"]):
        fail("ARCHIVE_CONTENT_MISMATCH")
    return manifest


def main():
    parser = argparse.ArgumentParser()
    commands = parser.add_subparsers(dest="command", required=True)
    p = commands.add_parser("pack")
    p.add_argument("--repo", required=True)
    p.add_argument("--revision", required=True)
    p.add_argument("--image-id", required=True)
    p.add_argument("--output", required=True)
    v = commands.add_parser("verify")
    v.add_argument("--archive", required=True)
    v.add_argument("--manifest", required=True)
    v.add_argument("--revision", required=True)
    v.add_argument("--image-id", required=True)
    args = parser.parse_args()
    try:
        if not IMAGE.fullmatch(args.image_id):
            fail("IMAGE_ID_INVALID")
        result = pack(args) if args.command == "pack" else verify(args)
        print(json.dumps({"status": "PACKED" if args.command == "pack" else "VERIFIED",
                          "revision": result["revision"], "imageId": result["imageId"],
                          "archiveSha256": result["archiveSha256"]}, sort_keys=True))
    except (ValueError, OSError, subprocess.SubprocessError, tarfile.TarError, KeyError, TypeError):
        parser.exit(1, "ETL_ARTIFACT_FAILED\n")


if __name__ == "__main__":
    main()
