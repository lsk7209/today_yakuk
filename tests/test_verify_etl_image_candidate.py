"""Synthetic contract tests; the Docker smoke itself requires a Linux daemon."""

import importlib.util
from contextlib import closing
import json
from pathlib import Path
import sqlite3
import subprocess
import tempfile
import unittest
from unittest import mock


SOURCE = Path(__file__).resolve().parents[1] / "scripts" / "verify_etl_image_candidate.py"
spec = importlib.util.spec_from_file_location("verify_etl_image_candidate", SOURCE)
verify = importlib.util.module_from_spec(spec)
spec.loader.exec_module(verify)


class EtlImageCandidateTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.root = Path(self.temp.name)
        self.revision = "a" * 40
        self.image = "sha256:" + "b" * 64

    def test_fixture_has_expected_fresh_and_stale_rows(self):
        for stale, expected in ((False, 3), (True, 2)):
            path = self.root / ("stale.sqlite" if stale else "fresh.sqlite")
            verify.create_fixture(path, stale=stale)
            with closing(sqlite3.connect(path)) as db:
                rows = db.execute("SELECT source FROM public_data_sync_runs ORDER BY source").fetchall()
            self.assertEqual(len(rows), expected)
            self.assertEqual(("pharmacies",) in rows, not stale)

    def test_runner_command_uses_exact_image_offline_mounts_and_readonly_source(self):
        source = self.root / "source"
        db_dir = self.root / "fixture"
        args = verify.command(self.image, source, db_dir, "a" * 32)
        self.assertEqual(args[-5:], ["--entrypoint", "npm", self.image,
                                     "run", "check:sync-freshness"])
        self.assertIn("none", args)
        self.assertIn("--read-only", args)
        self.assertEqual(args[args.index("--name") + 1], "todaypharm-etl-smoke-" + "a" * 32)
        self.assertEqual(args[args.index("--label") + 1], verify.SMOKE_LABEL + "=" + "a" * 32)
        self.assertIn("--pull", args)
        self.assertEqual(args[args.index("--pull") + 1], "never")
        mounts = [args[i + 1] for i, value in enumerate(args[:-1]) if value == "--mount"]
        self.assertIn(f"type=bind,source={db_dir},target=/data", mounts)
        for relative in verify.MOUNTS:
            self.assertIn(f"type=bind,source={source / relative},target=/app/{relative},readonly", mounts)
        self.assertNotIn("--env-file", args)
        self.assertNotIn("--network host", " ".join(args))

    def test_image_identity_and_revision_are_required(self):
        info = [{"Id": self.image, "Os": "linux", "Architecture": "amd64",
                 "Config": {"Labels": {verify.LABEL: self.revision}}}]
        with mock.patch.object(verify, "run", return_value=mock.Mock(stdout=json.dumps(info))) as called:
            verify.validate_image(self.image, self.revision)
            self.assertEqual(called.call_args.args[0], ["docker", "image", "inspect", self.image])
        for change in ({"Id": "sha256:" + "c" * 64},
                       {"Config": {"Labels": {verify.LABEL: "d" * 40}}},
                       {"Architecture": "arm64"}):
            with self.subTest(change=change):
                with mock.patch.object(verify, "run", return_value=mock.Mock(stdout=json.dumps([info[0] | change]))):
                    with self.assertRaises(ValueError):
                        verify.validate_image(self.image, self.revision)

    def test_source_must_match_revision_and_have_runtime_dependencies(self):
        source = self.root / "source"
        source.mkdir()
        (source / ".git").mkdir()
        for relative in (*verify.MOUNTS, "node_modules/.bin/ts-node",
                         "node_modules/@libsql/client", "node_modules/dotenv",
                         "scripts/check-sync-freshness.ts"):
            path = source / relative
            if path.suffix or path.name == "ts-node":
                path.parent.mkdir(parents=True, exist_ok=True)
                path.touch()
            else:
                path.mkdir(parents=True, exist_ok=True)
        with mock.patch.object(verify, "run", side_effect=[
            mock.Mock(stdout=self.revision + "\n"), mock.Mock(stdout="")]) as commands:
            self.assertEqual(verify.validate_source(source, self.revision), source)
            self.assertEqual(commands.call_args.args[0][-8:],
                             ["--untracked-files=all", "--", "scripts", "src",
                              "package.json", "tsconfig.json", "tsconfig.sync.json",
                              "package-lock.json"])
        with mock.patch.object(verify, "run", side_effect=[
            mock.Mock(stdout=self.revision + "\n"), mock.Mock(stdout=" M scripts/check-sync-freshness.ts\n")]):
            with self.assertRaisesRegex(ValueError, "mounted edits"):
                verify.validate_source(source, self.revision)
        with mock.patch.object(verify, "run", side_effect=[
            mock.Mock(stdout=self.revision + "\n"), mock.Mock(stdout="?? scripts/extra.ts\n")]):
            with self.assertRaisesRegex(ValueError, "untracked files"):
                verify.validate_source(source, self.revision)

    def test_smoke_requires_both_real_etl_markers(self):
        outputs = ["[sync-freshness] stale_sources=none\n",
                   "[sync-freshness] stale_sources=pharmacies\n"]
        with mock.patch.object(verify, "validate_source", return_value=self.root), \
             mock.patch.object(verify, "validate_image"), \
             mock.patch.object(verify, "run_fixture", side_effect=outputs) as executed:
            result = verify.verify(self.image, self.revision, self.root)
        self.assertEqual(result["freshnessCases"], ["none", "pharmacies"])
        self.assertEqual(executed.call_count, 2)
        with mock.patch.object(verify, "validate_source", return_value=self.root), \
             mock.patch.object(verify, "validate_image"), \
             mock.patch.object(verify, "run_fixture", side_effect=[outputs[0], outputs[0]]):
            with self.assertRaisesRegex(ValueError, "freshness result differs"):
                verify.verify(self.image, self.revision, self.root)

    def test_failed_fixture_has_bounded_diagnostics_and_exact_cleanup(self):
        failure = subprocess.CalledProcessError(7, ["docker", "run"],
                                                output="x" * 5000, stderr="fixture failed")
        with mock.patch.object(verify, "run", side_effect=failure), \
             mock.patch.object(verify, "cleanup_container") as cleanup, \
             mock.patch.object(verify.uuid, "uuid4", return_value=mock.Mock(hex="a" * 32)):
            with self.assertRaisesRegex(RuntimeError, "fixture failed") as raised:
                verify.run_fixture(self.image, self.root, self.root)
        self.assertEqual(cleanup.call_args.args,
                         ("todaypharm-etl-smoke-" + "a" * 32, "a" * 32))
        self.assertNotIn("x" * 2049, str(raised.exception))
        self.assertIn("x" * 2048, str(raised.exception))

    def test_cleanup_refuses_identity_mismatch(self):
        details = [{"Id": "c" * 64, "Name": "/todaypharm-etl-smoke-" + "a" * 32,
                    "Config": {"Labels": {verify.SMOKE_LABEL: "wrong"}}}]
        with mock.patch.object(verify.subprocess, "run", return_value=mock.Mock(
                returncode=0, stdout=json.dumps(details), stderr="")) as docker:
            with self.assertRaisesRegex(RuntimeError, "identity differs"):
                verify.cleanup_container("todaypharm-etl-smoke-" + "a" * 32, "a" * 32)
        self.assertEqual(docker.call_count, 1)


if __name__ == "__main__":
    unittest.main()
