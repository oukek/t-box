def format_tags(text, lines):
    tags = []
    for word in text.replace("，", " ").replace(",", " ").split():
        if word and word not in tags:
            tags.append(word)
    if not tags:
        return {"view": ark.text("输入标签，用空格或逗号分隔", "caption")}
    result = ("\n" if lines else "、").join(tags)
    preview = result if ark.utf8Length(result) <= 8192 else "结果较长，可复制完整标签"
    label = "合并为一行" if lines else "每行一个"
    return {
        "view": ark.column(
            ark.card(ark.text("已去重 · " + str(len(tags)) + " 个标签", "caption"), ark.text(preview)),
            ark.row(ark.button(label, "toggle")),
        ),
        "state": {"layout": "lines" if lines else "inline"},
        "actions": [
            {"id": "copy", "title": "复制标签", "type": "copy", "value": result},
            {"id": "toggle", "title": label, "type": "callback"},
        ],
    }


def search(query, context):
    return format_tags(query, False)


def on_action(action, context):
    return format_tags(context["query"], context["state"]["layout"] == "inline")
