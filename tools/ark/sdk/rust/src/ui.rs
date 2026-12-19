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

/// Only valid as the root view. Pass "" to load the manifest's HTML template.
pub fn html(source: impl Into<String>) -> Node {
    Node::Html {
        text: source.into(),
    }
}
