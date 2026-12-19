use crate::{ui::Node, Values};
use serde::Serialize;

#[derive(Clone, Copy, Debug, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum Level {
    Debug,
    Info,
    Warn,
    Error,
}

#[derive(Clone, Debug, Serialize)]
struct Log {
    level: Level,
    message: String,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "lowercase")]
enum Kind {
    Callback,
    Close,
    Copy,
    File,
    Fill,
    Get,
    Open,
}

/// Declaring an action does not grant permission or cause it to run.
#[derive(Clone, Debug, Serialize)]
pub struct Action {
    id: String,
    title: String,
    #[serde(rename = "type")]
    kind: Kind,
    #[serde(skip_serializing_if = "Option::is_none")]
    value: Option<String>,
}

impl Action {
    fn new(id: &str, title: &str, kind: Kind, value: Option<String>) -> Self {
        Self {
            id: id.into(),
            title: title.into(),
            kind,
            value,
        }
    }

    pub fn callback(id: &str, title: &str) -> Self {
        Self::new(id, title, Kind::Callback, None)
    }
    pub fn close(id: &str, title: &str) -> Self {
        Self::new(id, title, Kind::Close, None)
    }
    pub fn copy(id: &str, title: &str, value: impl ToString) -> Self {
        Self::new(id, title, Kind::Copy, Some(value.to_string()))
    }
    pub fn file(id: &str, title: &str) -> Self {
        Self::new(id, title, Kind::File, None)
    }
    pub fn fill(id: &str, title: &str, value: impl Into<String>) -> Self {
        Self::new(id, title, Kind::Fill, Some(value.into()))
    }
    pub fn get(id: &str, title: &str, url: impl Into<String>) -> Self {
        Self::new(id, title, Kind::Get, Some(url.into()))
    }
    pub fn open(id: &str, title: &str, app_id: impl Into<String>) -> Self {
        Self::new(id, title, Kind::Open, Some(app_id.into()))
    }
}

/// A complete replacement of the current panel. Omitted storage leaves the
/// user's saved preferences alone. An explicit empty map clears them.
#[derive(Clone, Debug, Serialize)]
pub struct Panel {
    pub view: Node,
    #[serde(skip_serializing_if = "Vec::is_empty")]
    actions: Vec<Action>,
    #[serde(skip_serializing_if = "Option::is_none")]
    primary: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    alternate: Option<String>,
    #[serde(skip_serializing_if = "Values::is_empty")]
    pub state: Values,
    #[serde(skip_serializing_if = "Option::is_none")]
    storage: Option<Values>,
    #[serde(skip_serializing_if = "Vec::is_empty")]
    logs: Vec<Log>,
}

impl Panel {
    pub fn new(view: Node) -> Self {
        Self {
            view,
            actions: Vec::new(),
            primary: None,
            alternate: None,
            state: Values::new(),
            storage: None,
            logs: Vec::new(),
        }
    }

    pub fn action(mut self, action: Action) -> Self {
        self.actions.push(action);
        self
    }
    /// Read the value that an action would submit, without executing it.
    pub fn action_value(&self, id: &str) -> Option<&str> {
        self.actions
            .iter()
            .find(|action| action.id == id)?
            .value
            .as_deref()
    }
    pub fn primary(mut self, id: impl Into<String>) -> Self {
        self.primary = Some(id.into());
        self
    }
    pub fn alternate(mut self, id: impl Into<String>) -> Self {
        self.alternate = Some(id.into());
        self
    }
    pub fn state(mut self, key: impl Into<String>, value: impl Into<String>) -> Self {
        self.state.insert(key.into(), value.into());
        self
    }
    /// Supply the complete preference map only when `ctx.can_store()` is true.
    pub fn storage(mut self, preferences: Values) -> Self {
        self.storage = Some(preferences);
        self
    }
    pub fn log(mut self, level: Level, message: impl AsRef<str>) -> Self {
        if self.logs.len() < 32 {
            let message = message.as_ref();
            let mut len = message.len().min(2048);
            while !message.is_char_boundary(len) {
                len -= 1;
            }
            self.logs.push(Log {
                level,
                message: message[..len].to_owned(),
            });
        }
        self
    }

    #[cfg(any(target_arch = "wasm32", test))]
    pub(crate) fn encode(mut self) -> Vec<u8> {
        let bytes = serde_json::to_vec(&self).expect("serializable plugin panel");
        // Large, escaped diagnostics must not push a valid view over the wire limit.
        if bytes.len() <= 128 * 1024 || self.logs.is_empty() {
            return bytes;
        }
        self.logs.clear();
        serde_json::to_vec(&self).expect("serializable plugin panel")
    }
}
