//! Layout primitives for the native launcher. IDs refer to actions on the panel.
use serde::Serialize;

#[derive(Clone, Copy, Debug, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum Style {
    Body,
    Caption,
    Title,
    Accent,
}

#[derive(Clone, Copy, Debug, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum ButtonStyle {
    Quiet,
    Accent,
    Primary,
    Key,
}

#[derive(Clone, Copy, Debug, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum ClockStyle {
    Body,
    Title,
}

#[derive(Clone, Debug, Serialize)]
#[serde(tag = "kind", rename_all = "lowercase")]
pub enum Node {
    Column {
        children: Vec<Node>,
    },
    Row {
        children: Vec<Node>,
    },
    Card {
        children: Vec<Node>,
    },
    List {
        children: Vec<Node>,
    },
    Grid {
        columns: u8,
        children: Vec<Node>,
    },
    Clock {
        text: String,
        zone: String,
        style: ClockStyle,
    },
    Split {
        children: Box<[Node; 2]>,
    },
    Text {
        text: String,
        style: Style,
    },
    Field {
        id: String,
        text: String,
        value: String,
    },
    Button {
        text: String,
        action: String,
    },
    #[serde(rename = "button")]
    StyledButton {
        text: String,
        action: String,
        style: ButtonStyle,
        #[serde(skip_serializing_if = "Option::is_none")]
        detail: Option<String>,
        marked: bool,
    },
    Result {
        text: String,
        value: String,
        #[serde(skip_serializing_if = "Option::is_none")]
        action: Option<String>,
    },
    Item {
        text: String,
        value: String,
        #[serde(skip_serializing_if = "Option::is_none")]
        action: Option<String>,
    },
    #[serde(rename = "item")]
    CheckedItem {
        text: String,
        value: String,
        #[serde(skip_serializing_if = "Option::is_none")]
        action: Option<String>,
        checked: bool,
    },
    Html {
        text: String,
    },
}

pub fn column(children: impl IntoIterator<Item = Node>) -> Node {
    Node::Column {
        children: children.into_iter().collect(),
    }
}

pub fn row(children: impl IntoIterator<Item = Node>) -> Node {
    Node::Row {
        children: children.into_iter().collect(),
    }
}

pub fn list(children: impl IntoIterator<Item = Node>) -> Node {
    Node::List {
        children: children.into_iter().collect(),
    }
}

/// 1–8 columns, with up to 56 text and button cells.
pub fn grid(columns: u8, children: impl IntoIterator<Item = Node>) -> Node {
    Node::Grid {
        columns,
        children: children.into_iter().collect(),
    }
}

/// Display an IANA time zone, updated by the host without calling the plugin again.
pub fn clock(label: impl Into<String>, zone: impl Into<String>, style: ClockStyle) -> Node {
    Node::Clock {
        text: label.into(),
        zone: zone.into(),
        style,
    }
}

pub fn card(children: impl IntoIterator<Item = Node>) -> Node {
    Node::Card {
        children: children.into_iter().collect(),
    }
}

pub fn split(left: Node, right: Node) -> Node {
    Node::Split {
        children: Box::new([left, right]),
    }
}

pub fn text(value: impl ToString) -> Node {
    styled(value, Style::Body)
}

pub fn styled(value: impl ToString, style: Style) -> Node {
    Node::Text {
        text: value.to_string(),
        style,
    }
}

pub fn field(id: impl Into<String>, label: impl Into<String>, value: impl Into<String>) -> Node {
    Node::Field {
        id: id.into(),
        text: label.into(),
        value: value.into(),
    }
}

pub fn button(label: impl Into<String>, action: impl Into<String>) -> Node {
    Node::Button {
        text: label.into(),
        action: action.into(),
    }
}

pub fn styled_button(
    label: impl Into<String>,
    action: impl Into<String>,
    style: ButtonStyle,
    detail: Option<&str>,
    marked: bool,
) -> Node {
    Node::StyledButton {
        text: label.into(),
        action: action.into(),
        style,
        detail: detail.map(str::to_owned),
        marked,
    }
}

pub fn result(label: impl Into<String>, value: impl ToString, action: Option<&str>) -> Node {
    Node::Result {
        text: label.into(),
        value: value.to_string(),
        action: action.map(str::to_owned),
    }
}

pub fn item(label: impl Into<String>, value: impl ToString, action: Option<&str>) -> Node {
    Node::Item {
        text: label.into(),
        value: value.to_string(),
        action: action.map(str::to_owned),
    }
}

pub fn checked_item(
    label: impl Into<String>,
    value: impl ToString,
    action: Option<&str>,
    checked: bool,
) -> Node {
    Node::CheckedItem {
        text: label.into(),
        value: value.to_string(),
        action: action.map(str::to_owned),
        checked,
    }
}

/// Only valid as the root view. Pass "" to load the manifest's HTML template.
pub fn html(source: impl Into<String>) -> Node {
    Node::Html {
        text: source.into(),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn compact_widgets_use_the_existing_wire_vocabulary() {
        let panel = column([
            clock("上海", "Asia/Shanghai", ClockStyle::Title),
            grid(
                2,
                [
                    text("周五"),
                    styled_button("1", "day", ButtonStyle::Accent, Some("元旦"), true),
                ],
            ),
            checked_item("完成", "今天", Some("toggle"), false),
        ]);
        let wire = serde_json::to_value(panel).unwrap();
        let nodes = &wire["children"];
        assert_eq!(nodes[0]["style"], "title");
        assert_eq!(nodes[1]["columns"], 2);
        assert_eq!(nodes[1]["children"][1]["kind"], "button");
        assert_eq!(nodes[1]["children"][1]["marked"], true);
        assert_eq!(nodes[2]["kind"], "item");
        assert_eq!(nodes[2]["checked"], false);
    }
}
