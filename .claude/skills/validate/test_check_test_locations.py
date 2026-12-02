"""Pins check_test_locations.py: a test file outside its box's test folder is named, and one in it passes."""
import contextlib
import io
import pathlib
import subprocess
import tempfile
import unittest

import check_test_locations as ctl

PROJECTS = ['modbench/src/tsconfig.json', 'modbench/src/mods/tsconfig.json', 'modbench/src/mods/rows/row.ts',
            'MEditService/MEditService.LoadOrder/MEditService.LoadOrder.csproj',
            'MEditService/MEditService.LoadOrder/Plugins/PluginOrder.cs']


class Locations(unittest.TestCase):
    def test_a_test_file_outside_its_box_test_folder_is_named(self) -> None:
        for path in ('modbench/src/mods/modList.test.ts', 'modbench/src/mods/rows/test/row.test.ts',
                     'modbench/src/dialog.test.ts', 'modbench/webview/src/Grid.test.tsx',
                     'MEditService/MEditService.LoadOrder/OrderTests.cs', 'MEditService/MEditService.Orphan.Tests/OrphanTests.cs'):
            with self.subTest(path=path):
                self.assertEqual(ctl.out_of_place([*PROJECTS, path]), [path])

    def test_a_test_file_in_a_folder_of_its_test_folder_named_for_a_part_of_the_box_is_named(self) -> None:
        for path in ('modbench/src/mods/test/rows/row.test.ts', 'modbench/src/mods/test/Rows/row.test.ts',
                     'modbench/src/mods/test/fixtures/rows/rowFixture.ts',
                     'modbench/src/mods/test/mods/modList.test.ts', 'modbench/webview/src/test/webview/Grid.test.tsx',
                     'MEditService/MEditService.LoadOrder.Tests/Plugins/PluginOrderTests.cs',
                     'MEditService/MEditService.LoadOrder.Tests/LoadOrder/OrderTests.cs'):
            with self.subTest(path=path):
                self.assertEqual(ctl.out_of_place([*PROJECTS, path]), [path])

    def test_a_test_file_in_its_box_test_folder_the_scans_folder_or_the_shared_folder_passes(self) -> None:
        for path in ('modbench/src/mods/test/modList.test.ts', 'modbench/src/mods/test/fakeRows.ts',
                     'modbench/src/test/activation.test.ts', 'modbench/webview/src/test/Grid.test.tsx',
                     'MEditService/MEditService.LoadOrder.Tests/OrderTests.cs',
                     'modbench/src/mods/test/fixtures/rowFixture.ts', 'modbench/src/test/mods/modsWiring.test.ts',
                     'MEditService/MEditService.LoadOrder.Tests/TestSupport/FakeOrder.cs',
                     'MEditService/MEditService.Architecture.Tests/LayerTests.cs',
                     'MEditService/MEditService.TestSupport/RunFolderTests.cs'):
            with self.subTest(path=path):
                self.assertEqual(ctl.out_of_place([*PROJECTS, path]), [])


class Tree(unittest.TestCase):
    def run_over(self, test_file: str) -> tuple[int, str]:
        with tempfile.TemporaryDirectory() as directory:
            root = pathlib.Path(directory)
            for path in (*PROJECTS, test_file):
                (root / path).parent.mkdir(parents=True, exist_ok=True)
                (root / path).write_text('')
            subprocess.run(['git', 'init', '-q', root], check=True)
            subprocess.run(['git', '-C', root, 'add', '.'], check=True)
            out = io.StringIO()
            with contextlib.redirect_stdout(out):
                status = ctl.main([str(root)])
            return status, out.getvalue()

    def test_a_tracked_test_file_out_of_place_is_named_and_fails_the_run(self) -> None:
        self.assertEqual(self.run_over('modbench/src/dialog.test.ts'),
                         (1, 'modbench/src/dialog.test.ts\n--- 1 TEST FILES OUT OF PLACE ---\n'))

    def test_a_tree_with_every_test_file_in_place_passes(self) -> None:
        self.assertEqual(self.run_over('modbench/src/test/dialog.test.ts'), (0, '--- 0 TEST FILES OUT OF PLACE ---\n'))
