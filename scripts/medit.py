import http.client
import io
import json
import os
import pathlib
import re
import urllib.error
import urllib.parse
import urllib.request
from collections.abc import Iterable, Iterator
from dataclasses import dataclass
from typing import Any, Literal, NamedTuple

JsonRecord = dict[str, Any]
Name = str | tuple[str, str]
EditOp = Literal['set', 'add', 'remove', 'move']
CopyMode = Literal['override', 'new']


class MEditError(Exception):
    pass


class Plugin(NamedTuple):
    name: str
    origin: str


class RecordCopy(NamedTuple):
    plugin: Plugin
    conflict_this: str | None


@dataclass(frozen=True)
class RecordName:
    form_key: str
    editor_id: str | None


class SourceLeftBehind(NamedTuple):
    plugin: Plugin
    reason: str


class CopyLeftBehind(NamedTuple):
    plugin: Plugin
    form_key: str


@dataclass(frozen=True)
class Edited:
    """A FormKey change's new FormKey, and each plugin source and copy left naming the old one, or why those copies went unread."""
    new_form_key: str | None
    left_behind: list[SourceLeftBehind]
    copies_left_behind: list[CopyLeftBehind]
    copies_unread: str | None


class NewRecord(NamedTuple):
    """A record no active or compiled plugin holds, as make_patch_plugin takes one: its record type, such as npc_, and its document."""
    record_type: str
    document: JsonRecord


class Diagnostic(NamedTuple):
    """What compile warns of a plugin it wrote, and the record it concerns, if one."""
    form_key: str | None
    message: str


@dataclass(frozen=True)
class Patch:
    plugin: Plugin
    diagnostics: list[Diagnostic]


@dataclass(frozen=True)
class Referrer:
    plugin: Plugin
    form_key: str
    field_path: str
    record_type: str
    editor_id: str | None


_STOPPED_SHORT = "mEdit's rows stopped before their last line, so they may not be every row the SELECT selects."


class Rows:
    """The rows of one SELECT, each a dict of its columns, read once as mEdit sends them. list() keeps them."""

    def __init__(self, response: io.BufferedIOBase) -> None:
        self._response = response
        self._taken = False

    def __iter__(self) -> Iterator[JsonRecord]:
        if self._taken:
            raise MEditError('These rows were read once already: call list() on select() to read them again.')
        self._taken = True
        return self._read()

    def __bool__(self) -> bool:
        raise MEditError('Rows arrive as they are read, so they are neither empty nor not until then: call list() on select() first.')

    def _read(self) -> Iterator[JsonRecord]:
        with self._response as response:
            try:
                for line in response:
                    sent = json.loads(line)
                    if 'row' in sent:
                        yield sent['row']
                    elif 'end' in sent:
                        return
                    else:
                        raise MEditError(sent['detail'])
            except (http.client.IncompleteRead, ConnectionError) as cut:
                raise MEditError(_STOPPED_SHORT) from cut
        raise MEditError(_STOPPED_SHORT)


def select(sql: str) -> Rows:
    """The rows of one SQL SELECT over the views of every plugin the index holds, each a dict of its columns, read once
    as they arrive: list() keeps them. view_columns lists the views."""
    return Rows(_open('POST', '/records/select', _in_build({'sql': sql})))


def resolve(*names: Name) -> list[Plugin | RecordName]:
    """What each name means: a plugin file name, or a record's EditorID or FormKey; (name, origin) picks a plugin."""
    queries = [{'name': name} if isinstance(name, str) else {'name': name[0], 'origin': name[1]} for name in names]
    return [_named(named) for named in _call('POST', '/names/resolve', _in_build({'names': queries}, marks=False))]


def read(plugin: Name, form_key: str) -> JsonRecord:
    """The plugin's copy of a record whole, as the document plugin source holds it."""
    name, origin = _plugin(plugin)
    _mark_read_in_build()
    document = _call('GET', f'/plugins/{_quoted(name)}/records/{_quoted(form_key)}/rendered-document?origin={_quoted(origin)}')
    return json.loads(document['text'])


def compare(form_keys: list[str], plugin: Name | None = None) -> dict[str, list[RecordCopy]]:
    """Each record's copies with their xEdit state against the master, such as IdenticalToMaster: within a plugin and its masters, or the active load order."""
    body: JsonRecord = {'formKeys': form_keys}
    if plugin is not None:
        named = _plugin(plugin)
        body['plugin'] = {'name': named.name, 'origin': named.origin}
    answered = _call('POST', '/records/copy-states', _in_build(body))
    return {
        record['formKey']: [RecordCopy(_plugin_of(copy['plugin']), copy['conflictThis']) for copy in record['copies']]
        for record in answered}


def referenced_by(form_key: str) -> list[Referrer]:
    """The records in the active plugins and the compiled ones that reference a record, each with its plugin and the field that holds the reference."""
    return [
        Referrer(
            plugin=Plugin(referrer['plugin'], referrer['origin']), form_key=referrer['formKey'],
            field_path=referrer['fieldPath'], record_type=referrer['recordType'], editor_id=referrer['editorId'])
        for referrer in _call('POST', f'/records/{_quoted(form_key)}/references-in-active-or-compiled-plugins', _in_build({}))]


_NO_VALUE = object()


def edit(plugin: Name, form_key: str, op: EditOp, path: str, value: object = _NO_VALUE) -> Edited:
    """Writes op to the plugin's copy of a record in its plugin source, at a field path spelled as referenced_by
    spells one, such as Conditions[0].ComparisonValue. A value of None clears a member."""
    hops = _hops(path)
    name, origin = _plugin(plugin)
    body: JsonRecord = {'plugin': name, 'origin': origin, 'op': op, 'path': hops}
    if value is not _NO_VALUE:
        body['value'] = value
    edited = _call('POST', f'/records/{_quoted(form_key)}/edit', body)
    return Edited(
        edited['newFormKey'],
        [SourceLeftBehind(_plugin_of(left['plugin']), left['reason']) for left in edited['leftBehind']],
        [CopyLeftBehind(_plugin_of(copy['plugin']), copy['formKey']) for copy in edited['copiesLeftBehind']],
        edited['copiesUnread'])


def copy(plugin: Name, form_key: str, destination: Name, mode: CopyMode = 'override', replace: bool = False) -> str:
    """Writes a copy of the plugin's record into the destination plugin's source and returns the FormKey the copy
    holds there. Replace lets an override copy over the record the destination holds."""
    name, origin = _plugin(plugin)
    into_name, into_origin = _plugin(destination)
    _mark_read_in_build()
    return _call('POST', '/records/copy', {
        'record': {'formKey': form_key, 'plugin': {'name': name, 'origin': origin}},
        'mode': mode, 'destination': {'name': into_name, 'origin': into_origin}, 'replace': replace})['formKey']


def create_plugin(name: str, origin: str, flags: list[str] | None = None) -> Plugin:
    """Writes an empty plugin into an enabled mod or Overwrite. It has plugin source only in a mod that is already a
    source mod; elsewhere a write is refused until its mod is decompiled and committed. flags: header flags."""
    _call('POST', '/plugins/create-in-mod', {'origin': origin, 'name': name, 'flags': flags})
    return Plugin(name, origin)


def make_patch_plugin(
        name: str, origin: str, records: Iterable[JsonRecord | NewRecord], flags: list[str] | None = None,
        replace: bool = False) -> Patch:
    """Writes a patch plugin of the records into a mod or Overwrite, with no plugin source. Refused as compile refuses,
    as a compiled plugin, and over a file unless replace trashes it. A build of the mod lands it."""
    given = [
        {'text': json.dumps(record.document), 'recordType': record.record_type} if isinstance(record, NewRecord)
        else {'text': json.dumps(record)}
        for record in records]
    request: JsonRecord = {'origin': origin, 'name': name, 'records': given, 'flags': flags, 'replace': replace}
    build_mod, build_folder = os.environ.get('MEDIT_BUILD_MOD'), os.environ.get('MEDIT_BUILD_FOLDER')
    if build_mod is not None and build_folder is not None:
        request['build'] = {'mod': build_mod, 'folder': build_folder}
    made = _call('POST', '/plugins/make-patch', request)
    return Patch(
        _plugin_of(made['plugin']),
        [Diagnostic(diagnostic['formKey'], diagnostic['message']) for diagnostic in made['diagnostics']])


def create_record(
        plugin: Name, record_type: str, container: str | None = None, position: tuple[int, int] | None = None) -> str:
    """Writes a new record of a record type, such as npc_, into the plugin's source, in a container such as a cell, at
    a grid position for a cell in a worldspace, and returns its FormKey."""
    name, origin = _plugin(plugin)
    body: JsonRecord = {'origin': origin, 'recordType': record_type, 'container': container}
    if position is not None:
        body['position'] = {'x': position[0], 'y': position[1]}
    return _call('POST', f'/plugins/{_quoted(name)}/create-record', body)['formKey']


def delete(plugin: Name, form_key: str) -> None:
    """Deletes the plugin's copy of a record from its plugin source."""
    name, origin = _plugin(plugin)
    _call('POST', '/records/delete', {'formKey': form_key, 'plugin': {'name': name, 'origin': origin}})


def _named(named: JsonRecord) -> Plugin | RecordName:
    plugin = named['plugin']
    if plugin is None:
        return RecordName(form_key=named['formKey'], editor_id=named['editorId'])
    return _plugin_of(plugin)


def _plugin_of(plugin: JsonRecord) -> Plugin:
    return Plugin(plugin['name'], plugin['origin'])


def _plugin(plugin: Name) -> Plugin:
    [named] = resolve(plugin)
    if not isinstance(named, Plugin):
        raise MEditError(f'{plugin} is not a plugin.')
    return named


_FIELD_PATH = re.compile(r'[^.\[\]]+(\[\d+\])*(\.[^.\[\]]+(\[\d+\])*)*')
_HOP = re.compile(r'([^.\[\]]+)|\[(\d+)\]')


def _hops(path: str) -> list[JsonRecord]:
    if not _FIELD_PATH.fullmatch(path):
        raise MEditError(f'{path} is not a field path.')
    return [
        {'kind': 'member', 'name': member} if member else {'kind': 'index', 'index': int(index)}
        for member, index in _HOP.findall(path)]


def _in_build(body: JsonRecord, marks: bool = True) -> JsonRecord:
    """body, with the build's active plugins where a build runs the script: it reads them as its active plugins
    (scripts.md, Reading, story 6). Marks that it read records unless marks is False."""
    listed = _mark_read_in_build() if marks else os.environ.get('MEDIT_BUILD_ACTIVE_PLUGINS')
    if listed is None:
        return body
    with open(listed, encoding='utf-8') as active:
        return {**body, 'active': json.load(active)}


def _mark_read_in_build() -> str | None:
    """Where a build runs the script, tells it the script read records by a file beside its active plugins' (source.md,
    Build, story 27), and answers that file of the active plugins."""
    listed = os.environ.get('MEDIT_BUILD_ACTIVE_PLUGINS')
    if listed is not None:
        pathlib.Path(f'{listed}.read').touch()
    return listed


def _quoted(segment: str) -> str:
    return urllib.parse.quote(segment, safe='')


def _call(method: str, path: str, body: JsonRecord | None = None) -> Any:
    with _open(method, path, body) as response:
        answer = response.read()
    return json.loads(answer) if answer else None


def _open(method: str, path: str, body: JsonRecord | None) -> http.client.HTTPResponse:
    port = os.environ.get('MEDIT_PORT')
    if port is None:
        raise MEditError('This script has no mEdit to reach: run it in a terminal, a notebook or a Run and Debug launch of a Modbench window.')
    request = urllib.request.Request(
        f'http://localhost:{port}{path}', method=method, data=None if body is None else json.dumps(body).encode(),
        headers={'Content-Type': 'application/json'})
    try:
        return urllib.request.urlopen(request)
    except urllib.error.HTTPError as refused:
        raise MEditError(_detail(refused) or f'mEdit answered {refused.code}.') from None
    except urllib.error.URLError as unreachable:
        raise MEditError(f'mEdit does not answer on port {port}: {unreachable.reason}') from None


def _detail(refused: urllib.error.HTTPError) -> str | None:
    try:
        problem = json.load(refused)
    except (json.JSONDecodeError, UnicodeDecodeError):
        return None
    return problem.get('detail') if isinstance(problem, dict) else None
