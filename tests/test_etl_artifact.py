import io
import json
from pathlib import Path
import subprocess
import tarfile
import tempfile
from types import SimpleNamespace
import unittest

import importlib.util

SOURCE = Path(__file__).resolve().parents[1] / "scripts" / "etl_artifact.py"
spec = importlib.util.spec_from_file_location("etl_artifact", SOURCE)
artifact = importlib.util.module_from_spec(spec)
spec.loader.exec_module(artifact)


class ArtifactTests(unittest.TestCase):
    def test_pack_verify_and_reject_archive_tamper(self):
        with tempfile.TemporaryDirectory() as temp:
            root = Path(temp) / "repo"
            root.mkdir()
            subprocess.run(["git", "init", "-q", str(root)], check=True)
            for name in (*artifact.ROOT_FILES, artifact.CONTENT_FILE, "scripts/check-sync-freshness.ts", "src/lib/a.ts"):
                path = root / name
                path.parent.mkdir(parents=True, exist_ok=True)
                path.write_text("{}")
            binary = root / "node_modules/ts-node/dist/bin.js"
            binary.parent.mkdir(parents=True)
            binary.write_text("synthetic")
            bin_dir = root / "node_modules/.bin"
            bin_dir.mkdir()
            (bin_dir / "ts-node").symlink_to("../ts-node/dist/bin.js")
            subprocess.run(["git", "-C", str(root), "add", "scripts", "src", *artifact.ROOT_FILES, artifact.CONTENT_FILE], check=True)
            subprocess.run(["git", "-C", str(root), "-c", "user.name=Fixture", "-c", "user.email=fixture@example.invalid",
                            "commit", "-qm", "fixture"], check=True)
            revision = artifact.git(root, "rev-parse", "HEAD").decode().strip()
            image_id = "sha256:" + "a" * 64
            output = Path(temp) / "etl.tar.gz"
            args = type("Args", (), {"repo": str(root), "revision": revision,
                                      "image_id": image_id, "output": str(output)})()
            result = artifact.pack(args)
            self.assertEqual(result["revision"], revision)
            check = type("Args", (), {"archive": str(output), "manifest": str(output) + ".json",
                                       "revision": revision, "image_id": image_id})()
            artifact.verify(check)
            self.assertRaises(ValueError, artifact.verify,
                              SimpleNamespace(archive=check.archive, manifest=check.manifest,
                                              revision=revision, image_id="sha256:" + "b" * 64))
            with output.open("ab") as stream:
                stream.write(b"tamper")
            self.assertRaises(ValueError, artifact.verify, check)

    def test_reject_traversal_and_symlink_escape(self):
        for name, link in (("../outside", None), ("node_modules/.bin/ts-node", "../../../etc/passwd")):
            with self.subTest(name=name), tempfile.TemporaryDirectory() as temp:
                path = Path(temp) / "bad.tar.gz"
                with tarfile.open(path, "w:gz") as tar:
                    member = tarfile.TarInfo(name)
                    if link:
                        member.type = tarfile.SYMTYPE
                        member.linkname = link
                        tar.addfile(member)
                    else:
                        member.size = 1
                        tar.addfile(member, io.BytesIO(b"x"))
                self.assertRaises(ValueError, artifact.inspect_archive, path)

    def test_reject_sensitive_path(self):
        for name in ("scripts/.env", "node_modules/pkg/credentials.json", "src/id_rsa"):
            with self.subTest(name=name):
                self.assertRaises(ValueError, artifact.validate_name, name)
        artifact.validate_name("node_modules/google-auth-library/build/src/auth/credentials.js")
        artifact.validate_name("node_modules/google-auth-library/build/src/auth/credentials.d.ts")

    def test_reject_archive_path_through_symlink(self):
        with tempfile.TemporaryDirectory() as temp:
            path = Path(temp) / "bad.tar.gz"
            with tarfile.open(path, "w:gz") as tar:
                link = tarfile.TarInfo("node_modules/pkg")
                link.type = tarfile.SYMTYPE
                link.linkname = "../safe"
                tar.addfile(link)
                item = tarfile.TarInfo("node_modules/pkg/file.js")
                item.size = 1
                tar.addfile(item, io.BytesIO(b"x"))
                safe = tarfile.TarInfo("node_modules/safe")
                safe.type = tarfile.DIRTYPE
                tar.addfile(safe)
            self.assertRaises(ValueError, artifact.inspect_archive, path)


if __name__ == "__main__":
    unittest.main()
