//! Build declarative launcher panels. The only platform boundary is the host's
//! single-use WebAssembly instance. No WASI or access to host objects is needed.
#![forbid(unsafe_code)]

mod panel;
pub mod ui;
pub use panel::{Action, Level, Panel};

use serde::Deserialize;
use std::collections::BTreeMap;

pub type Values = BTreeMap<String, String>;
pub type Search = fn(&Context) -> Panel;
pub type Callback = fn(&str, &Context) -> Panel;

/// A fresh snapshot for a search or an explicitly submitted action.
/// File and network actions supply the resulting UTF-8 content in `data`.
#[derive(Clone, Debug, Default, Deserialize)]
#[serde(default)]
pub struct Context {
    pub query: String,
    pub action: String,
    pub fields: Values,
    pub state: Values,
    pub storage: Values,
    pub permissions: Vec<String>,
    pub data: Option<String>,
}

impl Context {
    pub fn has(&self, permission: &str) -> bool {
        self.permissions.iter().any(|p| p == permission)
    }

    pub fn field(&self, name: &str) -> Option<&str> {
        self.fields.get(name).map(String::as_str)
    }

    /// The launcher only allows saving preferences during an authorized callback.
    pub fn can_store(&self) -> bool {
        !self.action.is_empty() && self.has("storage.local")
    }
}

pub mod prelude {
    pub use crate::ui::*;
    pub use crate::{export_plugin, Action, Context, Level, Panel, Values};
}

#[doc(hidden)]
#[cfg(any(target_arch = "wasm32", test))]
pub mod bridge;

/// Export a search handler and, optionally, a separate action handler.
/// Without a second handler, inspect `ctx.action` inside the search handler.
#[macro_export]
macro_rules! export_plugin {
    ($search:path $(,)?) => {
        $crate::export_plugin!(@handler $search, None);
    };
    ($search:path, $callback:path $(,)?) => {
        $crate::export_plugin!(@handler $search, Some($callback));
    };
    (@handler $search:path, $callback:expr) => {
        // Typecheck handlers in the editor and native tests as well as in Wasm.
        #[cfg(not(target_arch = "wasm32"))]
        const _: ($crate::Search, Option<$crate::Callback>) = ($search, $callback);

        #[cfg(target_arch = "wasm32")]
        #[unsafe(no_mangle)]
        pub extern "C" fn alloc(len: u32) -> u32 {
            $crate::bridge::alloc(len)
        }
        #[cfg(target_arch = "wasm32")]
        #[unsafe(no_mangle)]
        pub extern "C" fn run(ptr: u32, len: u32) -> u64 {
            $crate::bridge::run(ptr, len, $search, $callback)
        }
    };
}
