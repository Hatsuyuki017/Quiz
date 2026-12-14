import unittest

from tools import build


class GeneralCatalogTest(unittest.TestCase):
    def test_optional_year_and_school_fields(self):
        for extra in ({}, {"year": 2026}):
            course = {"scope": "general", "title": "考研真题", **extra}
            entry = {"id": "exam", **course}
            report = build.Report()
            build.check_catalog_course(entry, dict(course, institution="", term=""), report)
            build.check_catalog_course(dict(entry, school="", term=""), course, report)
            self.assertEqual(report.errors, [])
            for field, bad in (("scope", "school"), ("school", "某大学"), ("term", "2025-s1"),
                               ("year", 2025), ("year", None), ("title", "另一题库")):
                report = build.Report()
                build.check_catalog_course({**entry, field: bad}, course, report)
                self.assertTrue(report.errors, field)

    def test_school_scope_defaults_for_old_entries(self):
        course = {"institution": "某大学", "term": "2026-s2", "title": "数学"}
        entry = {"id": "math", "school": "某大学", "term": "2026-s2", "title": "数学"}
        report = build.Report()
        build.check_catalog_course(entry, dict(course, scope="school"), report)
        build.check_catalog_course(dict(entry, scope="school"), course, report)
        self.assertEqual(report.errors, [])
