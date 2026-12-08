"""Small synthetic docker-save archives; no Docker or network access."""

import gzip
import hashlib
import importlib.util
import io
import json
from pathlib import Path
import tarfile
import tempfile
import unittest
from unittest import mock


SOURCE = Path(__file__).resolve().parents[1] / "scripts" / "verify_ovh_ci_image.py"
spec = importlib.util.spec_from_file_location("verify_ovh_ci_image", SOURCE)
verify = importlib.util.module_from_spec(spec)
spec.loader.exec_module(verify)


def digest(data):
    return "sha256:" + hashlib.sha256(data).hexdigest()


def encoded(data):
    return json.dumps(data, sort_keys=True).encode()


class VerifyImageTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.archive = Path(self.temp.name) / "image.tar.gz"
        self.manifest = Path(self.temp.name) / "manifest.json"
        self.revision = "a" * 40
        self.tag = "ovh-todaypharm-production:" + self.revision
        self.layer = b"synthetic layer tar bytes"

    def write(self, files, image_id):
        with tarfile.open(self.archive, "w:gz") as tar:
            for name, body in files:
                member = tarfile.TarInfo(name)
                member.size = len(body)
                tar.addfile(member, io.BytesIO(body))
        self.manifest.write_text(json.dumps({
            "revision": self.revision, "image": self.tag, "imageId": image_id,
            "archiveSha256": hashlib.sha256(self.archive.read_bytes()).hexdigest(),
        }))

    def config(self, diff_id=None, platform="amd64", revision=None):
        return encoded({"os": "linux", "architecture": platform,
                        "config": {"Labels": {verify.LABEL: revision or self.revision}},
                        "rootfs": {"diff_ids": [diff_id or digest(self.layer)]}})

    def legacy(self, *, layer=None, platform="amd64"):
        config = self.config(platform=platform)
        image_id = digest(config)
        self.write([("manifest.json", encoded([{
            "Config": image_id[7:] + ".json", "RepoTags": [self.tag],
            "Layers": ["layer/layer.tar"]}])),
            (image_id[7:] + ".json", config),
            ("layer/layer.tar", self.layer if layer is None else layer)], image_id)
        return image_id

    def oci(self, *, layer=None, diff_id=None, corrupt_index=False,
            root_index=False, identity="config"):
        raw = self.layer if layer is None else layer
        compressed = gzip.compress(raw, mtime=0)
        config = self.config(diff_id=diff_id)
        image_id = digest(config)
        cfg = {"mediaType": verify.CONFIG, "digest": image_id, "size": len(config)}
        lyr = {"mediaType": verify.LAYER_GZIP, "digest": digest(compressed),
               "size": len(compressed)}
        manifest = encoded({"schemaVersion": 2, "mediaType": verify.MANIFEST,
                            "config": cfg, "layers": [lyr]})
        child_descriptor = {
            "mediaType": verify.MANIFEST, "digest": digest(manifest),
            "size": len(manifest), "platform": {"os": "linux", "architecture": "amd64"}}
        nested = encoded({"schemaVersion": 2, "mediaType": verify.INDEX,
                          "manifests": [child_descriptor]})
        root_descriptor = ({"mediaType": verify.INDEX, "digest": digest(nested),
                            "size": len(nested)} if root_index else child_descriptor)
        index = encoded({"schemaVersion": 2, "manifests": [root_descriptor]})
        expected_id = {"config": image_id, "root": root_descriptor["digest"],
                       "child": child_descriptor["digest"]}[identity]
        self.write([("manifest.json", encoded([{
            "Config": "blobs/sha256/" + image_id[7:], "RepoTags": [self.tag],
            "Layers": ["blobs/sha256/" + digest(compressed)[7:]]}])),
            ("index.json", index),
            ("blobs/sha256/" + digest(manifest)[7:], b"bad" if corrupt_index else manifest),
            *([("blobs/sha256/" + digest(nested)[7:], nested)] if root_index else []),
            ("blobs/sha256/" + image_id[7:], config),
            ("blobs/sha256/" + digest(compressed)[7:], compressed)], expected_id)
        return expected_id

    def test_legacy_passes_and_binds_layer_platform(self):
        self.legacy()
        self.assertEqual(verify.verify_archive(self.archive, self.manifest)["image"], self.tag)
        for defect in ({"layer": b"wrong"}, {"platform": "arm64"}):
            with self.subTest(defect=defect):
                self.legacy(**defect)
                with self.assertRaises(ValueError):
                    verify.verify_archive(self.archive, self.manifest)

    def test_oci_passes_and_binds_descriptor_and_diff_id(self):
        self.oci()
        self.assertEqual(verify.verify_archive(self.archive, self.manifest)["revision"],
                         self.revision)
        for defect in ({"corrupt_index": True}, {"diff_id": "sha256:" + "0" * 64},
                       {"layer": b"different"}):
            with self.subTest(defect=defect):
                self.oci(**defect)
                with self.assertRaises(ValueError):
                    verify.verify_archive(self.archive, self.manifest)

    def test_oci_config_root_manifest_and_root_index_ids(self):
        for root_index, identity in ((False, "config"), (False, "root"),
                                     (True, "root")):
            with self.subTest(root_index=root_index, identity=identity):
                self.oci(root_index=root_index, identity=identity)
                self.assertEqual(verify.verify_archive(self.archive, self.manifest)["imageId"],
                                 json.loads(self.manifest.read_text())["imageId"])
        self.oci(root_index=True, identity="config")
        with self.assertRaisesRegex(ValueError, "image ID differs"):
            verify.verify_archive(self.archive, self.manifest)
        # A nested child manifest is valid, but its digest is not a root identity.
        self.oci(root_index=True, identity="child")
        with self.assertRaisesRegex(ValueError, "image ID differs"):
            verify.verify_archive(self.archive, self.manifest)

    def test_manifest_identity_and_archive_hash_are_bound(self):
        self.legacy()
        baseline = json.loads(self.manifest.read_text())
        for key, value in (("image", "other:tag"),
                           ("imageId", "sha256:" + "0" * 64),
                           ("archiveSha256", "0" * 64),
                           ("revision", "b" * 40)):
            with self.subTest(key=key):
                altered = dict(baseline, **{key: value})
                self.manifest.write_text(json.dumps(altered))
                with self.assertRaises(ValueError):
                    verify.verify_archive(self.archive, self.manifest)

    def test_truncated_gzip_rejected(self):
        self.legacy()
        self.archive.write_bytes(self.archive.read_bytes()[:-8])
        metadata = json.loads(self.manifest.read_text())
        metadata["archiveSha256"] = hashlib.sha256(self.archive.read_bytes()).hexdigest()
        self.manifest.write_text(json.dumps(metadata))
        with self.assertRaises((EOFError, OSError)):
            verify.verify_archive(self.archive, self.manifest)

    def test_cumulative_member_size_and_trailing_gzip_expansion(self):
        self.legacy()
        with mock.patch.object(verify, "MAX_TOTAL_TAR_BYTES", len(self.layer) - 1):
            with self.assertRaisesRegex(ValueError, "archive member"):
                verify.verify_archive(self.archive, self.manifest)
        original_size = len(gzip.decompress(self.archive.read_bytes()))
        self.archive.write_bytes(self.archive.read_bytes() + gzip.compress(b"x" * 2048))
        metadata = json.loads(self.manifest.read_text())
        metadata["archiveSha256"] = hashlib.sha256(self.archive.read_bytes()).hexdigest()
        self.manifest.write_text(json.dumps(metadata))
        with mock.patch.object(verify, "MAX_TOTAL_TAR_BYTES", original_size + 1024):
            with self.assertRaisesRegex(ValueError, "gzip stream expansion"):
                verify.verify_archive(self.archive, self.manifest)


if __name__ == "__main__":
    unittest.main()
