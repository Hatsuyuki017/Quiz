import contextlib
import io
import json
import shutil
import tempfile
import unittest
from copy import deepcopy
from pathlib import Path
from unittest.mock import patch

from tools import bundle, sync_quizzz as sync


class QuizzzSync(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.banks = Path(tmp.name) / "banks"
        shutil.copytree(bundle.BANKS, self.banks)
        self.src = {p.relative_to(self.banks).as_posix(): json.loads(p.read_bytes())
                    for p in self.banks.rglob("*.json")}
        group = self.src["catalog.json"]["semesters"][0]
        group["id"] = sync.TERM
        group["courses"] = [c for c in group["courses"] if c["id"] in sync.COURSES]
        for c in group["courses"]:
            self.src[c["bank"]]["course"].pop("term")
        self.first = "2026-s2/statx303.json"
        self.last = "2026-s2/stat3006.json"
        self.questions = self.src[self.first]["questions"]
        self.original = self.snapshot()

    def snapshot(self):
        return {p.relative_to(self.banks): p.read_bytes() for p in self.banks.rglob("*") if p.is_file()}

    def run_sync(self, apply=True):
        with contextlib.redirect_stdout(io.StringIO()):
            return sync.synchronize(lambda path: deepcopy(self.src[path]), self.banks, apply)

    def test_repeat_and_preview(self):
        self.assertEqual(self.run_sync(), [])
        extra = deepcopy(next(q for q in self.questions if not q.get("figure")))
        extra["id"] = "extra-26s2-demo"
        self.questions.append(extra)
        self.questions[0]["explanation"] = "Revised explanation"
        self.assertEqual(self.run_sync(False), [self.first, "bundle.js"])
        self.assertEqual(self.snapshot(), self.original)
        self.assertEqual(self.run_sync(), [self.first, "bundle.js"])
        self.assertEqual(self.run_sync(), [])
        current = self.snapshot()
        self.assertEqual({str(k) for k in current if current[k] != self.original[k]}, {self.first, "bundle.js"})
        target = json.loads(current[Path(self.first)])
        self.assertEqual(target["course"]["term"], "2026-s2")
        self.assertEqual(target["questions"], self.questions)
        self.assertEqual(current[Path("bundle.js")], bundle.render(self.banks).encode())

    def test_no_destructive_updates(self):
        self.questions.pop()
        with self.assertRaisesRegex(ValueError, "题号消失"):
            self.run_sync()
        self.assertEqual(self.snapshot(), self.original)

    def test_no_partial_write_on_mismatched_last_bank(self):
        self.questions[0]["explanation"] = "Revised explanation"
        self.src[self.last]["course"]["term"] = "2027-s2"
        with self.assertRaisesRegex(ValueError, "学期"):
            self.run_sync()
        self.assertEqual(self.snapshot(), self.original)

    def test_stale_and_missing_diagrams(self):
        figs = self.src["2026-s2/stat3006.figures.json"]
        key = next(iter(figs))
        figs[key]["hash"] = "outdated"
        with self.assertRaisesRegex(ValueError, "配图与题目"):
            self.run_sync()
        del figs[key]
        with self.assertRaisesRegex(ValueError, "配图列表"):
            self.run_sync()
        self.assertEqual(self.snapshot(), self.original)

    def test_write_error_restores_banks(self):
        self.questions[0]["explanation"] = "Revised explanation"
        replace = Path.replace

        def fail_bundle(src, target):
            if target.name == "bundle.js":
                raise OSError("write error")
            return replace(src, target)

        with patch.object(Path, "replace", fail_bundle), self.assertRaises(OSError):
            self.run_sync()
        self.assertEqual(self.snapshot(), self.original)

    def test_remote_reads_use_one_revision(self):
        sha = "a" * 40
        with patch.object(sync, "request", side_effect=[{"sha": sha}, {}, {}]) as get:
            read = sync.source_checkout(None, None)
            read("catalog.json")
            read(self.first)
        self.assertEqual(get.call_count, 3)
        for call in get.call_args_list[1:]:
            self.assertIn("/" + sha + "/banks/", call.args[0])


if __name__ == "__main__":
    unittest.main()
