from __future__ import annotations

import re
from dataclasses import dataclass, field

_HEADER = re.compile(
    r"^[ \t]*(?:function[ \t]+(?P<keyword>[A-Za-z_][\w:.-]*)[ \t]*(?:\(\))?"
    r"|(?P<plain>[A-Za-z_][\w:.-]*)[ \t]*\(\))[ \t]*(?P<brace>\{.*)?$"
)
_OPEN_BRACE = re.compile(r"^[ \t]*\{")
_PLACEHOLDER_TEXT = re.compile(
    r"\b(?:todo|tbd|not (?:yet )?implemented|unimplemented|implement me)\b", re.IGNORECASE
)
_PRINT = re.compile(r"^(?:echo|printf)[ \t]")
_FAILING_EXIT = re.compile(r"^(?:exit|return)[ \t]+[1-9][0-9]*$")
_NO_OP = frozenset({":", "true"})


@dataclass(frozen=True)
class PlaceholderFunction:
    name: str
    start: int
    end: int


@dataclass
class _Function:
    name: str
    start: int
    depth: int = 1
    quote: str = ""
    body: list[str] = field(default_factory=list)


def is_placeholder_body(body: str) -> bool:
    statements = [part.strip() for part in re.split(r"[;\n]", body) if part.strip()]
    if len(statements) == 1 and statements[0] in _NO_OP:
        return True
    if not 1 <= len(statements) <= 2:
        return False
    first = statements[0]
    if not _PRINT.match(first) or not _PLACEHOLDER_TEXT.search(first):
        return False
    return len(statements) == 1 or bool(_FAILING_EXIT.match(statements[1]))


def _consume(function: _Function, text: str) -> bool:
    previous = " "
    position = 0
    while position < len(text):
        character = text[position]
        if function.quote == '"' and character == "\\":
            function.body.append(text[position : position + 2])
            position += 2
            continue
        if function.quote:
            function.quote = "" if character == function.quote else function.quote
        elif character in "\"'":
            function.quote = character
        elif character == "#" and previous in " \t;":
            break
        elif character in "{}":
            function.depth += 1 if character == "{" else -1
            if function.depth == 0:
                return True
        function.body.append(character)
        previous = character
        position += 1
    function.body.append("\n")
    return False


def _header(line: str) -> tuple[str, str | None] | None:
    match = _HEADER.match(line)
    if match is None:
        return None
    brace = match.group("brace")
    return match.group("keyword") or match.group("plain"), None if brace is None else brace[1:]


class _Scanner:
    def __init__(self) -> None:
        self.current: _Function | None = None
        self.pending: _Function | None = None
        self.found: list[PlaceholderFunction] = []

    def line(self, number: int, text: str) -> None:
        if self.current is not None:
            self._feed(number, text)
            return
        if self.pending is not None and not text.strip():
            return
        if self.pending is not None and _OPEN_BRACE.match(text):
            self.current, self.pending = self.pending, None
            self._feed(number, _OPEN_BRACE.sub("", text, count=1))
            return
        self.pending = None
        header = _header(text)
        if header is None:
            return
        function = _Function(header[0], number)
        if header[1] is None:
            self.pending = function
            return
        self.current = function
        self._feed(number, header[1])

    def _feed(self, number: int, text: str) -> None:
        function = self.current
        if function is None or not _consume(function, text):
            return
        self.current = None
        if is_placeholder_body("".join(function.body)):
            self.found.append(PlaceholderFunction(function.name, function.start, number))


def placeholder_functions(text: str) -> list[PlaceholderFunction]:
    scanner = _Scanner()
    for number, line in enumerate(text.splitlines(), 1):
        scanner.line(number, line)
    return scanner.found
