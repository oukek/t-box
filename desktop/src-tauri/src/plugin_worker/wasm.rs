use super::{MEMORY_LIMIT, RESULT_LIMIT};
use wasmi::{Config, Engine, Linker, Module, Store, StoreLimitsBuilder};

pub(super) fn invoke(code: &[u8], input: &str) -> Result<Vec<u8>, &'static str> {
    let mut config = Config::default();
    config.consume_fuel(true);
    let engine = Engine::new(&config);
    let module = Module::new(&engine, code).map_err(|_| "wasm")?;
    if module.imports().next().is_some() {
        return Err("imports");
    }
    let limits = StoreLimitsBuilder::new()
        .memory_size(MEMORY_LIMIT)
        .memories(1)
        .instances(1)
        .tables(2)
        .table_elements(8192)
        .trap_on_grow_failure(true)
        .build();
    let mut store = Store::new(&engine, limits);
    store.limiter(|limits| limits);
    store.set_fuel(8_000_000).map_err(|_| "runtime")?;
    let instance = Linker::new(&engine)
        .instantiate_and_start(&mut store, &module)
        .map_err(|_| "wasm")?;
    let memory = instance.get_memory(&store, "memory").ok_or("abi")?;
    let alloc = instance
        .get_typed_func::<i32, i32>(&store, "alloc")
        .map_err(|_| "abi")?;
    let run = instance
        .get_typed_func::<(i32, i32), i64>(&store, "run")
        .map_err(|_| "abi")?;
    let n = input.len() as i32;
    let ptr = alloc.call(&mut store, n).map_err(|_| "wasm")?;
    memory
        .write(&mut store, ptr as u32 as usize, input.as_bytes())
        .map_err(|_| "abi")?;
    let packed = run.call(&mut store, (ptr, n)).map_err(|_| "wasm")? as u64;
    let output = (packed >> 32) as usize;
    let len = packed as u32 as usize;
    if len > RESULT_LIMIT {
        return Err("size");
    }
    let mut result = vec![0; len];
    memory
        .read(&store, output, &mut result)
        .map_err(|_| "abi")?;
    Ok(result)
}
