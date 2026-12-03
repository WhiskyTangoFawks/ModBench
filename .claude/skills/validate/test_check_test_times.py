"""Pins check_test_times.py: its 100 ms list, the ceiling and the wall time it reports for each run, that only the
ceiling fails the run, and the yellow flag it raises on each lapse and overrun."""
import contextlib
import io
import pathlib
import tempfile
import unittest

import check_test_times as ctt
import report_fixtures as fx
import reports


class Reports(unittest.TestCase):
    WALLS = '[wall]\nbranch = 300\nmerge = 600\nwindows = 900\n'

    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.dir = pathlib.Path(self.tmp.name)

    def report(self, name, text):
        (self.dir / name).write_text(text)

    def main(self, elapsed: float, run: str = 'branch', approvals: str = '',
             alone: pathlib.Path | None = None) -> str:
        file = self.dir / 'times.toml'
        file.write_text(self.WALLS + approvals)
        printed = io.StringIO()
        with contextlib.redirect_stdout(printed):
            ctt.main([str(self.dir), str(elapsed), str(file), run, *([str(alone)] if alone else [])])
        return printed.getvalue()


class SlowTests(Reports):
    def test_a_test_over_100_ms_is_named_with_its_time_and_one_under_it_is_not(self) -> None:
        self.report('a.trx', fx.trx(fx.trx_result('A.Under', 5, 0.09), fx.trx_result('A.Over', 9, 0.11)))
        self.assertEqual(ctt.slow_tests(reports.results(self.dir)), [('A.Over', 0.11)])

    def test_a_test_with_no_time_is_not_named(self):
        self.report('a.trx', fx.trx(fx.trx_result('A.Skipped', outcome='NotExecuted')))
        self.assertEqual(ctt.slow_tests(reports.results(self.dir)), [])

    def test_the_slowest_comes_first_whichever_report_holds_it(self):
        self.report('unit.json', fx.vitest(('/repo/modbench/src/a.test.ts', [('quick', 'passed', 40), ('slow', 'passed', 2500)])))
        self.report('it.mocha', fx.mocha_log(passed=[('slower', 4000), ('slowest', 7000)]))
        self.assertEqual([name for name, _ in ctt.slow_tests(reports.results(self.dir))], ['slowest', 'slower', 'src/a.test.ts > slow'])


class Main(Reports):
    def test_it_names_each_test_over_100_ms_with_its_time_and_not_the_others(self) -> None:
        self.report('a.trx', fx.trx(fx.trx_result('A.Quick', 5, 0.05), fx.trx_result('A.Slow', 100, 0.25)))
        printed = self.main(100)
        self.assertIn('   0.25 s  A.Slow\n--- 1 TESTS OVER 100 ms ---\n', printed)
        self.assertNotIn('A.Quick', printed)

    def test_it_prints_the_wall_time_against_its_runs_target_and_ends_with_a_flag_when_it_is_over(self):
        for run, elapsed, end in (('branch', 213.4, 'Wall time 213 s of 300 s target\n'),
                                  ('branch', 340, 'Wall time 340 s of 300 s target\n'
                                                  'YELLOW FLAG: the branch run took 340 s, over its 300 s target by 40 s\n'),
                                  ('merge', 640, 'Wall time 640 s of 600 s target\n'
                                                 'YELLOW FLAG: the merge run took 640 s, over its 600 s target by 40 s\n'),
                                  ('windows', 950, 'Wall time 950 s of 900 s target\n'
                                                   'YELLOW FLAG: the windows run took 950 s, over its 900 s target by 50 s\n')):
            with self.subTest(run=run, elapsed=elapsed):
                printed = self.main(elapsed, run)
                self.assertTrue(printed.endswith(end), printed)


class Ceiling(Reports):
    APPROVALS = ('[approved]\n"A.SlowAlone" = "r"\n"A.Theory" = "r"\n'
                 '"A.Lapsed" = "r"\n"A.FastAloneApproved" = "r"\n"A.NotRun" = "r"\n')

    def setUp(self) -> None:
        super().setUp()
        self.report('a.trx', fx.trx(fx.trx_result('A.First', 1, 0.05), fx.trx_result('A.Unapproved', 5, 2),
                                    fx.trx_result('A.SlowAlone', 5, 3), fx.trx_result('A.FastAlone', 5, 2),
                                    fx.trx_result('A.FastAloneApproved', 5, 2),
                                    fx.trx_result('A.Theory(case: 1)', 6, 2.5), fx.trx_result('A.Theory(case: 2)', 6, 1.5),
                                    fx.trx_result('A.Lapsed', 6, 0.4)))
        alone = tempfile.TemporaryDirectory()
        self.addCleanup(alone.cleanup)
        self.alone = pathlib.Path(alone.name)
        (self.alone / 'a.trx').write_text(fx.trx(
            fx.trx_result('A.Unapproved', 3, 1.5), fx.trx_result('A.SlowAlone', 5, 2),
            fx.trx_result('A.FastAlone', 6, 0.5), fx.trx_result('A.FastAloneApproved', 7, 0.5),
            fx.trx_result('A.Theory(case: 1)', 9, 1.5), fx.trx_result('A.Theory(case: 2)', 10, 0.5)))

    def judged(self, approvals: str, run: str = 'merge') -> str:
        return self.main(10, run, approvals, self.alone)

    def test_every_run_names_each_test_over_the_ceiling_no_approval_names_by_its_own_or_its_theorys_and_flags_each_approval_that_lapsed(self) -> None:
        """A.NotRun's approval did not run, so it did not lapse; A.Theory's lapses only once all its cases run under 1 s alone."""
        for run in ('branch', 'merge'):
            with self.subTest(run=run):
                printed = self.judged(self.APPROVALS, run)
                self.assertTrue(printed.endswith('YELLOW FLAG: A.Unapproved took 1.50 s alone, over the 1 s ceiling, and no approval names it\n'
                                                 'YELLOW FLAG: A.FastAloneApproved took 0.50 s at most, so its approval lapsed\n'
                                                 'YELLOW FLAG: A.Lapsed took 0.40 s at most, so its approval lapsed\n'), printed)

    def test_the_report_ends_below_the_100_ms_list_with_the_wall_time_and_the_flags(self) -> None:
        printed = self.judged(self.APPROVALS)
        self.assertTrue(printed.endswith('--- 7 TESTS OVER 100 ms ---\n'
                                         '--- 6 TESTS OVER 1 s RUN AGAIN ALONE ---\n'
                                         'Wall time 10 s of 600 s target\n'
                                         'YELLOW FLAG: A.Unapproved took 1.50 s alone, over the 1 s ceiling, and no approval names it\n'
                                         'YELLOW FLAG: A.FastAloneApproved took 0.50 s at most, so its approval lapsed\n'
                                         'YELLOW FLAG: A.Lapsed took 0.40 s at most, so its approval lapsed\n'), printed)

    def test_a_test_that_ran_alone_twice_is_judged_on_its_faster_run(self) -> None:
        (self.alone / 'b.trx').write_text(fx.trx(fx.trx_result('A.Unapproved', 3, 0.5)))
        self.assertNotIn('A.Unapproved took', self.judged(self.APPROVALS))

    def test_a_test_under_1_s_under_load_that_ran_alone_beside_one_over_it_is_judged_under_load(self) -> None:
        (self.alone / 'b.trx').write_text(fx.trx(fx.trx_result('A.First', 3, 3), fx.trx_result('A.Unapproved', 3.4, 0.4)))
        printed = self.judged(self.APPROVALS)
        self.assertNotIn('A.First', printed)
        self.assertNotIn('A.Unapproved took', printed)

    def test_a_test_slow_alone_that_ran_again_by_itself_is_flagged(self) -> None:
        (self.alone / 'a.trx').write_text(fx.trx(fx.trx_result('A.Unapproved', 3, 1.5)))
        self.assertIn('YELLOW FLAG: A.Unapproved took 1.50 s alone, over the 1 s ceiling, and no approval names it\n', self.judged(self.APPROVALS))

    def test_a_test_over_the_ceiling_under_load_that_did_not_run_again_alone_is_judged_on_its_time_under_load(self) -> None:
        (self.alone / 'a.trx').unlink()
        self.assertIn('YELLOW FLAG: A.Unapproved took 2.00 s, over the 1 s ceiling, and no approval names it\n', self.judged(self.APPROVALS))

    def test_the_windows_run_judges_no_ceiling(self) -> None:
        printed = self.main(10, 'windows')
        self.assertTrue(printed.endswith('--- 7 TESTS OVER 100 ms ---\nWall time 10 s of 900 s target\n'), printed)


if __name__ == '__main__':
    unittest.main()
