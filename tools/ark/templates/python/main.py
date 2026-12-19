# QuickJS provides the module at runtime. The IDE only needs sdk/ark.pyi.
from sdk import ark  # pyright: ignore[reportMissingModuleSource]


def search(query: str, context: ark.Context) -> ark.Panel:
    source = context["fields"].get("text", query)
    value = source.upper() if context["action"] == "upper" else source
    ark.log("文本长度", len(value))
    editor = (ark.field("text", "原文", source) if ark.utf8Length(source) <= 8192
              else ark.text("原文较长，可在搜索框编辑", "caption"))
    result = (ark.result("处理结果", value, "copy") if ark.utf8Length(value) <= 8192
              else ark.text("结果超过 8 KiB，可复制完整内容", "caption"))
    actions: list[ark.Action] = []
    if value:
        actions.append({"id": "copy", "title": "复制结果", "type": "copy", "value": value})
    actions.append({"id": "upper", "title": "转大写", "type": "callback"})
    return {
        "view": ark.column(editor, result if value else ark.text("请输入文本", "caption")),
        "actions": actions,
        "primary": "copy" if value else "upper",
        "alternate": "upper",
    }
