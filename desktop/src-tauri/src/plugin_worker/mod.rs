//! One invocation per process. The worker starts before Tauri, never opens a
//! workspace, and gets only a bounded request over stdin. Neither engine links
//! native modules, WASI, a module loader, or host objects.
use base64::{engine::general_purpose::STANDARD, Engine as _};
use serde::Deserialize;
use serde_json::{json, Value};
use std::io::{self, Read, Write};

mod javascript;
mod wasm;

const INPUT_LIMIT: usize = 128 * 1024;
const CODE_LIMIT: usize = 4 * 1024 * 1024;
const WIRE_LIMIT: usize = CODE_LIMIT * 4 / 3 + INPUT_LIMIT + 4096;
const RESULT_LIMIT: usize = 128 * 1024;
const MEMORY_LIMIT: usize = 24 * 1024 * 1024;

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Request {
    runtime: String,
    code: String,
    input: Value,
    #[serde(default)]
    debug: bool,
}

const LOG_LIMIT: usize = 32;

/// Developer metadata travels outside the panel. A plugin cannot opt itself
/// into debug output by returning a field or setting a flag in its input.
#[derive(Default)]
struct Diagnostics {
    logs: Vec<Value>,
    detail: Option<String>,
}

fn bounded_text(input: &str, limit: usize) -> String {
    let mut text = String::new();
    for c in input.chars() {
        let c = match c {
            '\n' | '\t' => c,
            '\u{202a}'..='\u{202e}' | '\u{2066}'..='\u{2069}' => continue,
            c if c.is_control() => continue,
            _ => c,
        };
        if text.len() + c.len_utf8() > limit {
            break;
        }
        text.push(c);
    }
    text
}

impl Diagnostics {
    fn log(&mut self, level: &str, message: &str) {
        if self.logs.len() < LOG_LIMIT && matches!(level, "debug" | "info" | "warn" | "error") {
            self.logs
                .push(json!({ "level": level, "message": bounded_text(message, 2048) }));
        }
    }
}

fn run(request: Request, diagnostics: Option<&mut Diagnostics>) -> Result<Value, &'static str> {
    let code = STANDARD.decode(&request.code).map_err(|_| "code")?;
    let input = serde_json::to_string(&request.input).map_err(|_| "input")?;
    if code.is_empty()
        || code.len() > CODE_LIMIT
        || input.len() > INPUT_LIMIT
        || !request.input.is_object()
    {
        return Err("size");
    }
    let raw = match request.runtime.as_str() {
        "javascript" => javascript::invoke(&code, &input, diagnostics)?,
        "wasm" => wasm::invoke(&code, &input)?,
        _ => return Err("runtime"),
    };
    if raw.len() > RESULT_LIMIT {
        return Err("size");
    }
    let value: Value = serde_json::from_slice(&raw).map_err(|_| "result")?;
    if !value.is_object() {
        return Err("result");
    }
    Ok(value)
}

fn respond(request: Request) -> Value {
    let mut diagnostics = request.debug.then(Diagnostics::default);
    let mut envelope = match run(request, diagnostics.as_mut()) {
        Ok(mut value) => {
            // Wasm guests have no imports. Their SDK bundles logs with the
            // result. Strip them unconditionally before passing the UI along.
            let logs = value.as_object_mut().and_then(|panel| panel.remove("logs"));
            if let (Some(debug), Some(Value::Array(entries))) = (&mut diagnostics, logs) {
                for entry in entries.into_iter().take(LOG_LIMIT) {
                    if let (Some(level), Some(message)) =
                        (entry["level"].as_str(), entry["message"].as_str())
                    {
                        debug.log(level, message);
                    }
                }
            }
            json!({"result": value})
        }
        Err(reason) => json!({"error": reason}),
    };
    if let Some(debug) = diagnostics {
        envelope["logs"] = Value::Array(debug.logs);
        if let Some(detail) = debug.detail {
            envelope["detail"] = Value::String(detail);
        }
    }
    envelope
}

pub fn main() {
    // A wall-clock watchdog in the parent also covers native compilation/startup.
    let limit = libc::rlimit {
        rlim_cur: 2,
        rlim_max: 2,
    };
    unsafe {
        if libc::setrlimit(libc::RLIMIT_CPU, &limit) != 0 {
            std::process::exit(70);
        }
        libc::alarm(4);
    }
    let mut data = Vec::new();
    let envelope = match io::stdin()
        .lock()
        .take(WIRE_LIMIT as u64 + 1)
        .read_to_end(&mut data)
    {
        Ok(n) if n <= WIRE_LIMIT => serde_json::from_slice(&data)
            .map(respond)
            .unwrap_or_else(|_| json!({"error": "input"})),
        _ => json!({"error": "size"}),
    };
    let _ = io::stdout()
        .lock()
        .write_all(envelope.to_string().as_bytes());
}

#[cfg(test)]
mod tests {
    use super::*;
    fn script(code: &str, debug: bool) -> Request {
        Request {
            runtime: "javascript".into(),
            code: STANDARD.encode(code),
            input: json!({"query":"方舟","fields":{},"action":""}),
            debug,
        }
    }
    fn js(code: &str) -> Result<Value, &'static str> {
        run(script(code, false), None)
    }

    #[test]
    fn sdk_measures_utf8_bytes_for_multilingual_panel_fields() {
        let output = js(r#"export function search() {
              return {sizes: ["", "aé方舟", "🍎", "文".repeat(4096)].map(ark.utf8Length)}
            }"#)
        .unwrap();
        assert_eq!(output["sizes"], json!([0, 9, 4, 12288]));
    }

    #[test]
    fn debug_is_opt_in_and_preserves_logs_on_failure() {
        let source = r#"export async function search(query) {
          ark.log("query", query);
          console.debug({n: 42});
          console.warn("check");
          console.error("failed");
          throw new Error("example failure");
        }"#;
        let failure = respond(script(source, true));
        assert_eq!(failure["error"], "javascript");
        assert_eq!(
            failure["logs"],
            json!([
                {"level":"info", "message":"query 方舟"},
                {"level":"debug", "message":"{\"n\":42}"},
                {"level":"warn", "message":"check"},
                {"level":"error", "message":"failed"}
            ])
        );
        let trace = failure["detail"].as_str().unwrap();
        assert!(trace.contains("example failure") && trace.contains("main.js:6:"));
        let syntax = respond(script("export function search() { return ; # }", true));
        assert!(syntax["detail"].as_str().unwrap().contains("main.js:1:"));
        let mut normal = script(source, false);
        normal.input["debug"] = json!(true);
        assert_eq!(respond(normal), json!({"error":"javascript"}));
    }

    #[test]
    fn diagnostic_output_is_bounded_and_cannot_change_the_panel() {
        let source = r#"export function search() {
          const circular = {};
          circular.self = circular;
          console.log(circular);
          for (let i = 0; i < 40; i++) console.info("\u001b\u202e" + "方舟😀".repeat(400));
          return {view:ark.text("rendered")}
        }"#;
        let debug = respond(script(source, true));
        let logs = debug["logs"].as_array().unwrap();
        assert_eq!(logs.len(), LOG_LIMIT);
        assert!(logs[0]["message"]
            .as_str()
            .unwrap()
            .contains("unserializable"));
        for log in logs.iter().skip(1) {
            let text = log["message"].as_str().unwrap();
            assert!((2045..=2048).contains(&text.len()));
            assert!(text.starts_with("方舟😀"));
        }
        assert_eq!(debug["result"]["view"]["text"], "rendered");
        assert_eq!(
            respond(script(source, false)),
            json!({"result":debug["result"]})
        );
        let quiet = respond(script(
            "export function search() { let n=0; ark.log({toJSON(){ n++; }}); return {n} }",
            false,
        ));
        assert_eq!(quiet, json!({"result":{"n":0}}));
        let error = respond(script(
            "export function search() { throw new Error('方舟'.repeat(2000)) }",
            true,
        ));
        assert!(error["detail"].as_str().unwrap().len() <= 8192);
    }

    #[test]
    fn wasm_logs_are_removed_from_the_panel_and_only_visible_in_debug() {
        let payload = json!({
            "view":{"kind":"text","text":"ready"},
            "logs":[{"level":"debug","message":"ok"},{"level":"bogus","message":"ignore"},{}]
        })
        .to_string();
        let packed = (8u64 << 32) | payload.len() as u64;
        let module = wat::parse_str(format!(
            r#"(module
            (memory (export "memory") 1)
            (func (export "alloc") (param i32) (result i32) i32.const 1024)
            (data (i32.const 8) {payload:?})
            (func (export "run") (param i32 i32) (result i64) i64.const {packed}))"#
        ))
        .unwrap();
        let request = |debug| Request {
            runtime: "wasm".into(),
            code: STANDARD.encode(&module),
            input: json!({}),
            debug,
        };
        let response = respond(request(true));
        assert_eq!(response["logs"], json!([{"level":"debug","message":"ok"}]));
        assert!(response["result"].get("logs").is_none());
        assert_eq!(
            respond(request(false)),
            json!({"result":{"view":{"kind":"text","text":"ready"}}})
        );
    }

    #[test]
    fn javascript_is_pure_and_can_render_custom_layouts() {
        let value = js(r#"export async function search(query) {
          return {view:ark.column(ark.text(query),ark.text([typeof fetch, typeof process, typeof require, typeof window, typeof Deno].join(' ')))}
        }"#).unwrap();
        assert_eq!(value["view"]["children"][0]["text"], "方舟");
        assert_eq!(
            value["view"]["children"][1]["text"],
            "undefined undefined undefined undefined undefined"
        );
        assert!(js("import * as os from 'os'; export const search=()=>({})").is_err());
        assert!(js("export function search(){throw new Error('local')}").is_err());
    }

    #[test]
    fn javascript_interrupts_runaway_code_and_caps_results() {
        assert_eq!(js("export function search(){for(;;){}}"), Err("timeout"));
        assert_eq!(
            js("export function search(){return {a:'a'.repeat(140000)}}"),
            Err("size")
        );
        assert!(js("export function search(){return {a:new ArrayBuffer(40000000)}}").is_err());
        assert!(js("export function search(){return []}").is_err());
    }
    #[test]
    fn wasm_runs_no_imports_and_checks_limits() {
        let module = |body: &str| {
            wat::parse_str(format!(
                r#"(module
          (memory (export "memory") 1)
          (func (export "alloc") (param i32) (result i32) i32.const 1024)
          (data (i32.const 8) "{{}}")
          (func (export "run") (param i32 i32) (result i64) {body}))"#
            ))
            .unwrap()
        };
        assert_eq!(
            wasm::invoke(&module("i64.const 34359738370"), "{}").unwrap(),
            b"{}"
        );
        assert!(wasm::invoke(&module("i64.const -1"), "{}").is_err());
        assert!(wasm::invoke(&module("i64.const 429496729600002"), "{}").is_err());
        assert!(wasm::invoke(&module("(loop br 0) unreachable"), "{}").is_err());
        assert!(
            wasm::invoke(&module("i32.const 9999 memory.grow drop i64.const 0"), "{}").is_err()
        );
        let imported =
            wat::parse_str(r#"(module (import "wasi_snapshot_preview1" "fd_write" (func)))"#)
                .unwrap();
        assert_eq!(wasm::invoke(&imported, "{}"), Err("imports"));
    }
}
