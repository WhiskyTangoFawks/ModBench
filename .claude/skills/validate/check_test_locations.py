#!/usr/bin/env python3
"""Names each test file outside its box's test folder, or in a folder of it named for a part of the box
(spec/architecture/tests.md). A box's test folder is the test/ folder in its source folder on the frontend, and its
test project on mEdit. Fails the run when it names one. Run with the repository's root, it reads every
tracked file."""
import itertools
import re
import subprocess
import sys
from pathlib import PurePosixPath
from typing import NamedTuple

TEST_FOLDER = 'test'
FRONTEND_TEST = re.compile(rf'^modbench/.+(?:\.test\.tsx?|/{TEST_FOLDER}/.+\.tsx?)$')
FRONTEND_PROJECT = re.compile(r'^(modbench/src/(?:.+/)?)tsconfig\.json$')
WEBVIEW = 'webview'
WEBVIEW_SOURCE = f'modbench/{WEBVIEW}/src/'
BACKEND_TEST = re.compile(r'^MEditService/MEditService\.[^/]+(?:\.Tests/.+\.cs|/.+Tests\.cs)$')
BACKEND_PROJECT = re.compile(r'^MEditService/MEditService\.([^/]+)(?<!\.Tests)/MEditService\.\1\.csproj$')
# The frontend's scans and shared support sit in src/test/scans/ and src/test/support/, inside the composition
# root's test folder, so every glob that knows a test by its test/ folder knows them.
SCANS_AND_SHARED = ('MEditService/MEditService.Architecture.Tests/', 'MEditService/MEditService.TestSupport/')


class Box(NamedTuple):
    name: str
    source: str
    test_folder: str


def boxes(tracked: list[str]) -> list[Box]:
    found = [Box(WEBVIEW, WEBVIEW_SOURCE, f'{WEBVIEW_SOURCE}{TEST_FOLDER}/')]
    for path in tracked:
        if project := FRONTEND_PROJECT.match(path):
            found.append(Box(PurePosixPath(project[1]).name, project[1], f'{project[1]}{TEST_FOLDER}/'))
        elif project := BACKEND_PROJECT.match(path):
            found.append(Box(project[1], f'MEditService/MEditService.{project[1]}/', f'MEditService/MEditService.{project[1]}.Tests/'))
    return found


def folders_below(prefix: str, path: str) -> list[str]:
    """Casefolded, as Windows reads a path."""
    return [folder.casefold() for folder in path[len(prefix):].split('/')[:-1]]


def part_names(box: Box, sources: list[str], tracked: list[str]) -> set[str]:
    """The box's name and each folder of its source, outside its test folders and the boxes inside it."""
    inner = tuple(source for source in sources if source != box.source and source.startswith(box.source))
    names = {box.name.casefold()}
    for path in tracked:
        if path.startswith(box.source) and not path.startswith(inner):
            names.update(itertools.takewhile(lambda folder: folder != TEST_FOLDER, folders_below(box.source, path)))
    return names


def out_of_place(tracked: list[str]) -> list[str]:
    found = boxes(tracked)
    parts_by_test_folder = {box.test_folder: part_names(box, [box.source for box in found], tracked) for box in found}

    def placed(path: str) -> bool:
        test_folder = next((folder for folder in parts_by_test_folder if path.startswith(folder)), None)
        return path.startswith(SCANS_AND_SHARED) or (
            test_folder is not None and not parts_by_test_folder[test_folder].intersection(folders_below(test_folder, path)))

    return [path for path in tracked if (FRONTEND_TEST.match(path) or BACKEND_TEST.match(path)) and not placed(path)]


def main(argv: list[str]) -> int:
    tracked = subprocess.run(['git', '-C', argv[0], '-c', 'core.quotePath=false', 'ls-files'],
                             capture_output=True, text=True, check=True).stdout.splitlines()
    found = out_of_place(tracked)
    for path in found:
        print(path)
    print(f'--- {len(found)} TEST FILES OUT OF PLACE ---')
    return int(bool(found))


if __name__ == '__main__':
    sys.exit(main(sys.argv[1:]))
