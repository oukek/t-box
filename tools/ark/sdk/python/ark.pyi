"""IDE declarations for the ark helpers supplied by the QuickJS runtime."""

from typing import List, Literal, TypedDict, Union

Permission = Literal["clipboard.write", "storage.local", "application.open", "file.read", "network.get"]
Style = Literal["body", "caption", "title", "accent"]
ButtonStyle = Literal["primary", "accent", "quiet", "key"]
ClockStyle = Literal["body", "title"]
Strings = dict[str, str]

class _OptionalInput(TypedDict, total=False):
    data: str

class Context(_OptionalInput):
    query: str
    action: str
    fields: Strings
    state: Strings
    storage: Strings
    permissions: List[Permission]

class _Group(TypedDict):
    kind: Literal["column", "row", "split", "card", "list"]
    children: List["Node"]

class _Text(TypedDict):
    kind: Literal["text"]
    text: str
    style: Style

class _ButtonOptions(TypedDict, total=False):
    style: ButtonStyle
    detail: str
    marked: bool

class _Button(_ButtonOptions):
    kind: Literal["button"]
    text: str
    action: str

class _Grid(TypedDict):
    kind: Literal["grid"]
    columns: int
    children: List[Union[_Text, _Button]]

class _Clock(TypedDict):
    kind: Literal["clock"]
    text: str
    zone: str
    style: ClockStyle

class _Field(TypedDict):
    kind: Literal["field"]
    id: str
    text: str
    value: str

class _OptionalAction(TypedDict, total=False):
    action: str

class _Value(_OptionalAction):
    text: str
    value: str

class _Result(_Value):
    kind: Literal["result"]

class _Check(TypedDict, total=False):
    checked: bool

class _Item(_Value, _Check):
    kind: Literal["item"]

class _Html(TypedDict):
    kind: Literal["html"]
    text: str

Node = Union[_Group, _Grid, _Clock, _Text, _Button, _Field, _Result, _Item]
Child = Union[Node, List[Node], Literal[False], None]

class _SimpleAction(TypedDict):
    id: str
    title: str
    type: Literal["callback", "close", "file"]

class _ValueAction(TypedDict):
    id: str
    title: str
    type: Literal["copy", "fill", "open", "get"]
    value: str

Action = Union[_SimpleAction, _ValueAction]

class _OptionalOutput(TypedDict, total=False):
    actions: List[Action]
    primary: str
    alternate: str
    state: Strings
    storage: Strings

class Panel(_OptionalOutput):
    view: Union[Node, _Html]

def column(*children: Child) -> _Group: ...
def row(*children: Child) -> _Group: ...
def card(*children: Child) -> _Group: ...
def split(left: Node, right: Node, /) -> _Group: ...
def list(*children: Child) -> _Group: ...
def grid(columns: int, /, *cells: Union[_Text, _Button, List[Union[_Text, _Button]]]) -> _Grid: ...
def clock(text: str, zone: str, style: ClockStyle = "body", /) -> _Clock: ...
def text(text: Union[str, int, float], style: Style = "body", /) -> _Text: ...
def button(title: str, action: str, style: ButtonStyle = ..., detail: str = ..., marked: bool = ..., /) -> _Button: ...
def field(id: str, label: str, value: str = "", /) -> _Field: ...
def result(text: str, value: Union[str, int, float], action: str = ..., /) -> _Result: ...
def item(text: str, value: Union[str, int, float], action: str = ..., checked: bool = ..., /) -> _Item: ...
def html(source: str, /) -> _Html: ...
def utf8Length(value: str, /) -> int: ...
def log(*values: object) -> None: ...
