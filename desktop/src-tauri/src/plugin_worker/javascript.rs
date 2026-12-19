use super::{bounded_text, Diagnostics, MEMORY_LIMIT};
use rquickjs::{CaughtError, Context, Function, Module, Promise, Runtime, Value};
use std::time::{Duration, Instant};
use std::{cell::RefCell, rc::Rc};

pub(super) fn invoke(
    source: &[u8],
    input: &str,
    debug: Option<&mut Diagnostics>,
) -> Result<Vec<u8>, &'static str> {
    let code = std::str::from_utf8(source).map_err(|_| "code")?;
    let deadline = Instant::now() + Duration::from_millis(350);
    let rt = Runtime::new().map_err(|_| "runtime")?;
    rt.set_max_stack_size(512 * 1024);
    rt.set_memory_limit(MEMORY_LIMIT);
    rt.set_interrupt_handler(Some(Box::new(move || Instant::now() > deadline)));
    let ctx = Context::full(&rt).map_err(|_| "runtime")?;
    let result = ctx.with(|ctx| {
        // A debug invocation gets only a bounded in-memory log sink. Host I/O
        // (including stdout, which carries the envelope) remains inaccessible.
        let sink = debug
            .as_ref()
            .map(|_| Rc::new(RefCell::new(Diagnostics::default())));
        let execute = || -> rquickjs::Result<Vec<u8>> {
            let capture = sink
                .clone()
                .map(|target| {
                    Function::new(ctx.clone(), move |level: String, message: String| {
                        target.borrow_mut().log(&level, &message);
                    })
                })
                .transpose()?;
            let setup: Function = ctx.eval(include_str!("sdk.js"))?;
            let invoke: Function = setup.call((capture,))?;
            let (module, ready) = Module::declare(ctx.clone(), "main.js", code)?.eval()?;
            ready.finish::<()>()?;
            let args = ctx.json_parse(input)?;
            let result: Promise = invoke.call((module.namespace()?, args))?;
            let value: Value = result.finish()?;
            let encoded = ctx.json_stringify(value)?.ok_or(rquickjs::Error::Unknown)?;
            Ok(encoded.to_string()?.into_bytes())
        };
        let outcome = execute();
        if let (Some(debug), Some(sink)) = (debug, sink) {
            debug.logs = std::mem::take(&mut sink.borrow_mut().logs);
            if let Err(error) = outcome {
                if Instant::now() < deadline {
                    let caught = CaughtError::from_error(&ctx, error);
                    debug.detail = Some(bounded_text(&caught.to_string(), 8192));
                }
                return Err(());
            }
        }
        outcome.map_err(|_| ())
    });
    result.map_err(|_| {
        if Instant::now() >= deadline {
            "timeout"
        } else {
            "javascript"
        }
    })
}
