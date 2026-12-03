#!/usr/bin/env python3
"""Reads the test reports under a directory (see reports.py), names each test over 100 ms, and prints the run's
wall time against its target in the times file. Once FAILS_THE_RUN is on, a Linux run fails on a test over the 1 s
ceiling the file does not approve. Nothing else fails: each approval that lapsed and a run over its target end the
report with a yellow flag for the developer."""
import sys
import tomllib
from pathlib import Path

import reports

SLOW_SECONDS = 0.1
CEILING_SECONDS = 1.0
FAILS_THE_RUN = False
WINDOWS = 'windows'
FLAG = 'YELLOW FLAG: '


def slow_tests(results: list[reports.Result]) -> list[tuple[str, float]]:
    return sorted(((result.name, result.seconds) for result in results
                   if result.seconds is not None and result.seconds > SLOW_SECONDS),
                  key=lambda over: -over[1])


def approval_of(name: str, approved: dict[str, str]) -> str | None:
    """A theory's name approves each of its cases."""
    return next((key for key in approved if name == key or name.startswith(f'{key}(')), None)


def lapse_flags(results: list[reports.Result], approved: dict[str, str]) -> list[str]:
    """Each approval whose tests ran, all under the ceiling, slowest first."""
    slowest: dict[str, float] = {}
    for result in results:
        if result.seconds is not None and (key := approval_of(result.name, approved)) is not None:
            slowest[key] = max(slowest.get(key, 0), result.seconds)
    return [f'{key} took {seconds:.2f} s at most, so its approval lapsed'
            for key, seconds in sorted(slowest.items(), key=lambda lapse: -lapse[1]) if seconds < CEILING_SECONDS]


def fastest_runs(results: list[reports.Result]) -> dict[str, float]:
    """Each test's fastest timed run."""
    fastest: dict[str, float] = {}
    for result in results:
        if result.seconds is not None:
            fastest[result.name] = min(result.seconds, fastest.get(result.name, result.seconds))
    return fastest


def report_ceiling(results: list[reports.Result], alone: list[reports.Result], approved: dict[str, str]) -> tuple[int, list[str]]:
    """The number of tests over the ceiling no approval names, and the flags of the approvals that lapsed. A test over
    the ceiling under load that ran again alone is judged on its fastest run there."""
    fastest_alone = fastest_runs(alone)
    ran_again = {result.name for result in results if (result.seconds or 0) > CEILING_SECONDS and result.name in fastest_alone}
    judged = [result._replace(seconds=fastest_alone[result.name]) if result.name in ran_again else result for result in results]
    unapproved = [(name, seconds) for name, seconds in slow_tests(judged)
                  if seconds > CEILING_SECONDS and approval_of(name, approved) is None]
    for name, seconds in unapproved:
        print(f'{seconds:7.2f} s  {name}: OVER THE {CEILING_SECONDS:g} s CEILING{" ALONE" if name in ran_again else ""}, NOT APPROVED')
    print(f'--- {len(ran_again)} TESTS OVER {CEILING_SECONDS:g} s RUN AGAIN ALONE, {len(unapproved)} OVER THE CEILING NOT APPROVED ---')
    return len(unapproved), lapse_flags(judged, approved)


def report_wall(elapsed: float, target: float, run: str) -> list[str]:
    print(f'Wall time {elapsed:.0f} s of {target:.0f} s target')
    return [f'the {run} run took {elapsed:.0f} s, over its {target:g} s target by {elapsed - target:.0f} s'] if elapsed > target else []


def main(argv: list[str] | None = None) -> int:
    """The run is a times file's key under [wall]: branch, merge or windows."""
    directory, elapsed_argument, times_file, run, *optional = sys.argv[1:] if argv is None else argv
    (alone_folder,) = optional or [None]
    times = tomllib.loads(Path(times_file).read_text())
    results = reports.results(Path(directory))
    slow = slow_tests(results)
    for name, seconds in slow:
        print(f'{seconds:7.2f} s  {name}')
    print(f'--- {len(slow)} TESTS OVER {SLOW_SECONDS * 1000:.0f} ms ---')
    unapproved = 0
    flags: list[str] = []
    if run != WINDOWS:
        alone = reports.results(Path(alone_folder)) if alone_folder else []
        unapproved, flags = report_ceiling(results, alone, times.get('approved', {}))
    flags += report_wall(float(elapsed_argument), times['wall'][run], run)
    for flag in flags:
        print(f'{FLAG}{flag}')
    return int(FAILS_THE_RUN and bool(unapproved))


if __name__ == '__main__':
    sys.exit(main())
