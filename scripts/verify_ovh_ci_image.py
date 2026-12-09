"""Verify a TodayPharm CI docker-save artifact without Docker or third-party packages.

Usage: python3 scripts/verify_ovh_ci_image.py ARCHIVE.tar.gz manifest.json
"""

import argparse
from contextlib import ExitStack
import gzip
import hashlib
import json
from pathlib import Path, PurePosixPath
import re
import sys
import tarfile


SHA = re.compile(r"sha256:[0-9a-f]{64}\Z")
REVISION = re.compile(r"[0-9a-f]{40}\Z")
LABEL = "org.opencontainers.image.revision"
INDEX = "application/vnd.oci.image.index.v1+json"
MANIFEST = "application/vnd.oci.image.manifest.v1+json"
CONFIG = "application/vnd.oci.image.config.v1+json"
LAYER_GZIP = "application/vnd.oci.image.layer.v1.tar+gzip"
LAYER_TAR = "application/vnd.oci.image.layer.v1.tar"
MAX_ARCHIVE = 16 * 1024**3
MAX_TOTAL_TAR_BYTES = 16 * 1024**3
MAX_LAYER = 8 * 1024**3
MAX_UNCOMPRESSED = 8 * 1024**3
MAX_MEMBERS = 512
MAX_DESCRIPTORS = 64


def require(condition, message):
    if not condition:
        raise ValueError(message)


def digest(data):
    return "sha256:" + hashlib.sha256(data).hexdigest()


def bounded_json(data, limit):
    require(len(data) <= limit, "metadata size limit")
    return json.loads(data)


def member_bytes(tar, members, name, limit):
    member = members.get(name)
    require(member is not None and member.isfile() and 0 < member.size <= limit,
            "missing or oversized archive member: " + str(name))
    with tar.extractfile(member) as stream:
        return stream.read()


def descriptor(tar, members, item, limit):
    require(isinstance(item, dict) and isinstance(item.get("digest"), str)
            and SHA.fullmatch(item["digest"]) and type(item.get("size")) is int
            and 0 < item["size"] <= limit, "invalid OCI descriptor")
    name = "blobs/sha256/" + item["digest"][7:]
    member = members.get(name)
    require(member is not None and member.isfile() and member.size == item["size"],
            "missing OCI descriptor blob")
    return member


def descriptor_bytes(tar, members, item, limit):
    member = descriptor(tar, members, item, limit)
    with tar.extractfile(member) as stream:
        data = stream.read()
    require(digest(data) == item["digest"], "OCI descriptor digest differs")
    return data


def descriptor_hash(tar, members, item, limit):
    member = descriptor(tar, members, item, limit)
    with tar.extractfile(member) as stream:
        require("sha256:" + hashlib.file_digest(stream, "sha256").hexdigest()
                == item["digest"], "OCI descriptor digest differs")


def layer_diff_id(tar, members, item, remaining):
    require(item.get("mediaType") in (LAYER_GZIP, LAYER_TAR), "unsupported OCI layer")
    member = descriptor(tar, members, item, MAX_LAYER)
    descriptor_hash(tar, members, item, MAX_LAYER)
    result = hashlib.sha256()
    total = 0
    with ExitStack() as stack:
        source = stack.enter_context(tar.extractfile(member))
        stream = (stack.enter_context(gzip.GzipFile(fileobj=source))
                  if item["mediaType"] == LAYER_GZIP else source)
        while chunk := stream.read(1024 * 1024):
            total += len(chunk)
            require(total <= MAX_LAYER and total <= remaining, "layer expansion limit")
            result.update(chunk)
    return "sha256:" + result.hexdigest(), total


def oci_entry(tar, members, entry, image_id):
    layout = bounded_json(member_bytes(tar, members, "index.json", 65536), 65536)
    require(isinstance(layout, dict) and layout.get("schemaVersion") == 2
            and isinstance(layout.get("manifests"), list) and len(layout["manifests"]) == 1,
            "invalid OCI layout index")
    selected = []
    visited = set()
    count = 0
    referenced = 0

    def account(item, limit):
        nonlocal count, referenced
        descriptor(tar, members, item, limit)
        count += 1
        referenced += item["size"]
        require(count <= MAX_DESCRIPTORS and referenced <= MAX_ARCHIVE,
                "OCI descriptor budget exceeded")

    def walk(item, depth):
        require(depth <= 3, "OCI index depth exceeded")
        kind = item.get("mediaType")
        require(kind in (INDEX, MANIFEST), "unsupported OCI descriptor")
        account(item, 1048576)
        require(item["digest"] not in visited, "duplicate or cyclic OCI descriptor")
        visited.add(item["digest"])
        data = bounded_json(descriptor_bytes(tar, members, item, 1048576), 1048576)
        require(isinstance(data, dict) and data.get("schemaVersion") == 2,
                "invalid OCI index or manifest")
        if kind == INDEX:
            require(data.get("mediaType") in (None, INDEX)
                    and isinstance(data.get("manifests"), list) and data["manifests"],
                    "invalid OCI nested index")
            for child in data["manifests"]:
                walk(child, depth + 1)
            return
        require(data.get("mediaType") in (None, MANIFEST), "invalid OCI manifest type")
        cfg = data.get("config")
        account(cfg, 1048576)
        config_data = descriptor_bytes(tar, members, cfg, 1048576)
        layers = data.get("layers")
        require(isinstance(layers, list) and layers, "missing OCI layers")
        for layer in layers:
            account(layer, MAX_LAYER)
        platform = item.get("platform")
        if platform is None or (isinstance(platform, dict)
                                and platform.get("os") == "linux"
                                and platform.get("architecture") == "amd64"):
            selected.append((cfg, layers, config_data))
        else:
            for layer in layers:
                descriptor_hash(tar, members, layer, MAX_LAYER)

    root = layout["manifests"][0]
    walk(root, 1)
    require(len(selected) == 1, "OCI runnable manifest is not unique")
    cfg, layers, config_data = selected[0]
    allowed_ids = ({root["digest"]} if root.get("mediaType") == INDEX
                   else {root["digest"], cfg["digest"]})
    require(cfg.get("mediaType") == CONFIG and image_id in allowed_ids,
            "OCI image ID differs")
    require(entry.get("Config") == "blobs/sha256/" + cfg["digest"][7:]
            and entry.get("Layers") == ["blobs/sha256/" + x["digest"][7:]
                                        for x in layers],
            "OCI Docker save entry differs from manifest")
    return config_data, layers


def verify_archive(archive_path, metadata_path):
    metadata_path = Path(metadata_path)
    require(metadata_path.is_file() and metadata_path.stat().st_size <= 65536,
            "invalid CI manifest size")
    metadata = bounded_json(metadata_path.read_bytes(), 65536)
    require(isinstance(metadata, dict), "invalid CI manifest")
    revision = metadata.get("revision")
    image_id = metadata.get("imageId")
    archive_hash = metadata.get("archiveSha256")
    require(isinstance(revision, str) and REVISION.fullmatch(revision), "invalid Git revision")
    require(isinstance(image_id, str) and SHA.fullmatch(image_id), "invalid image ID")
    require(isinstance(archive_hash, str) and re.fullmatch(r"[0-9a-f]{64}", archive_hash),
            "invalid archive SHA256")
    tag = "ovh-todaypharm-production:" + revision
    require(metadata.get("image") == tag, "CI image tag differs")
    path = Path(archive_path)
    require(path.is_file() and not path.is_symlink() and 0 < path.stat().st_size <= MAX_ARCHIVE,
            "invalid archive file or size")
    with path.open("rb") as source:
        require(hashlib.file_digest(source, "sha256").hexdigest() == archive_hash,
                "compressed archive SHA256 differs")
    with tarfile.open(path, mode="r:gz") as tar:
        members = {}
        member_total = 0
        for member in tar:
            parts = PurePosixPath(member.name)
            member_total += member.size
            require(len(members) < MAX_MEMBERS and member.size <= MAX_ARCHIVE
                    and member_total <= MAX_TOTAL_TAR_BYTES
                    and member.name not in members and not parts.is_absolute()
                    and ".." not in parts.parts and (member.isfile() or member.isdir()),
                    "unsafe or duplicate archive member")
            members[member.name] = member
        entries = bounded_json(member_bytes(tar, members, "manifest.json", 65536), 65536)
        require(isinstance(entries, list) and len(entries) == 1
                and isinstance(entries[0], dict), "archive must contain one image")
        entry = entries[0]
        require(entry.get("RepoTags") == [tag], "archive tag differs")
        name = entry.get("Config")
        require(isinstance(name, str), "missing image config")
        if name == image_id[7:] + ".json":
            config_data = member_bytes(tar, members, name, 1048576)
            require(digest(config_data) == image_id, "legacy image ID differs")
            oci_layers = None
        elif name.startswith("blobs/sha256/"):
            config_data, oci_layers = oci_entry(tar, members, entry, image_id)
        else:
            raise ValueError("unrecognized image config path")
        config = bounded_json(config_data, 1048576)
        require(isinstance(config, dict) and config.get("os") == "linux"
                and config.get("architecture") == "amd64", "image platform differs")
        labels = config.get("config", {}).get("Labels") or {}
        require(isinstance(labels, dict) and labels.get(LABEL) == revision,
                "image Git revision differs")
        layers = entry.get("Layers")
        diff_ids = config.get("rootfs", {}).get("diff_ids")
        require(isinstance(layers, list) and layers and isinstance(diff_ids, list)
                and len(layers) == len(diff_ids), "image layers are incomplete")
        total = 0
        for position, (name, expected) in enumerate(zip(layers, diff_ids)):
            require(isinstance(expected, str) and SHA.fullmatch(expected),
                    "invalid layer diff ID")
            if oci_layers is None:
                member = members.get(name) if isinstance(name, str) else None
                require(member is not None and member.isfile()
                        and 0 < member.size <= MAX_LAYER, "legacy layer missing")
                with tar.extractfile(member) as stream:
                    actual = "sha256:" + hashlib.file_digest(stream, "sha256").hexdigest()
                size = member.size
            else:
                actual, size = layer_diff_id(tar, members, oci_layers[position],
                                             MAX_UNCOMPRESSED - total)
            require(actual == expected, "layer diff ID differs")
            total += size
            require(total <= MAX_UNCOMPRESSED, "total layer expansion limit")
    # Reading to EOF also checks the gzip trailer; tarfile can stop at tar EOF first.
    with gzip.open(path, "rb") as stream:
        expanded = 0
        while chunk := stream.read(1024 * 1024):
            expanded += len(chunk)
            require(expanded <= MAX_TOTAL_TAR_BYTES, "gzip stream expansion limit")
    return {"revision": revision, "image": tag, "imageId": image_id,
            "archiveSha256": archive_hash}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("archive", type=Path)
    parser.add_argument("manifest", type=Path)
    args = parser.parse_args()
    try:
        result = verify_archive(args.archive, args.manifest)
    except (OSError, ValueError, KeyError, TypeError, json.JSONDecodeError,
            tarfile.TarError, EOFError) as exc:
        parser.exit(1, f"image verification failed: {exc}\n")
    print(json.dumps(result, sort_keys=True))


if __name__ == "__main__":
    main()
