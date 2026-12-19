import { Buffer } from 'node:buffer'
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { compiler, execute, python, read, utf8 } from './io.mjs'
import { ensure } from './manifest.mjs'

const MAX_CODE = 4 * 1024 * 1024
const jsFile = 'main.js'

export function languageOf(folder, manifest) {
  const has = (file) => existsSync(join(folder, file))
  if (manifest.runtime === 'wasm') {
    return has('Cargo.toml') ? 'rust' : 'wasm'
  }
  const sources = ['main.py', 'main.ts', manifest.entry].filter(has)
  ensure(sources.length === 1, '需要且只能有一个入口源码文件 main.py、main.ts 或 ' + manifest.entry)
  return sources[0] === 'main.py' ? 'python' : sources[0] === 'main.ts' ? 'typescript' : 'javascript'
}

async function script(path, typed, sdk) {
  const { default: ts } = await import('typescript')
  const code = utf8(read(path, MAX_CODE))
  const source = ts.createSourceFile(path, code, ts.ScriptTarget.ES2022, true)
  const allowed = (node) => {
    if (ts.isImportDeclaration(node) || ts.isImportEqualsDeclaration(node) ||
      (ts.isExportDeclaration(node) && node.moduleSpecifier) || node.kind === ts.SyntaxKind.ImportKeyword) {
      throw new Error('插件运行时不提供模块加载器，请移除 import 和外部依赖')
    }
    ts.forEachChild(node, allowed)
  }
  allowed(source)
  const options = {
    module: ts.ModuleKind.ESNext,
    target: ts.ScriptTarget.ES2022,
    strict: true,
    allowJs: true,
    checkJs: true,
    lib: ['lib.es2022.d.ts'],
    types: [],
    noEmit: true,
    skipLibCheck: true,
    noResolve: true,
  }
  const checkTypes = typed || existsSync(sdk)
  const program = ts.createProgram([path, ...(checkTypes ? [sdk] : [])], options)
  const diagnostics = checkTypes ? ts.getPreEmitDiagnostics(program) : program.getSyntacticDiagnostics()
  if (diagnostics.length) {
    throw new Error(ts.formatDiagnostics(diagnostics, {
      getCurrentDirectory: () => '',
      getNewLine: () => '\n',
      getCanonicalFileName: (name) => name,
    }).trim())
  }
  const checker = program.getTypeChecker()
  const file = program.getSourceFile(path)
  const symbol = checker.getSymbolAtLocation(file)
  const exports = symbol ? checker.getExportsOfModule(symbol) : []
  for (const name of ['search', 'onAction']) {
    const entry = exports.find((entry) => entry.name === name)
    if (!entry && name === 'onAction') {
      continue
    }
    const target = entry && (entry.flags & ts.SymbolFlags.Alias ? checker.getAliasedSymbol(entry) : entry)
    ensure(target?.valueDeclaration && !(target.valueDeclaration.flags & ts.NodeFlags.Ambient) && !checker.getTypeOnlyAliasDeclaration(entry) &&
      checker.getTypeOfSymbolAtLocation(target, file).getCallSignatures().length, '入口文件必须导出可调用的 ' + name + ' 函数')
  }
  if (!typed) {
    return { code: Buffer.from(code) }
  }
  const output = ts.transpileModule(code, { fileName: 'main.ts', compilerOptions: { ...options, noEmit: false, sourceMap: true } })
  // The source map stays in the CLI process and is never shipped with the plugin.
  return { code: Buffer.from(output.outputText.replace(/\/\/# sourceMappingURL=main\.js\.map\s*$/, '')), map: JSON.parse(output.sourceMapText) }
}

function wasm(code) {
  const module = new WebAssembly.Module(code)
  ensure(!WebAssembly.Module.imports(module).length, '插件必须是无导入的 Wasm 模块，不能依赖 WASI')
  const exports = WebAssembly.Module.exports(module)
  for (const name of ['memory', 'alloc', 'run']) {
    ensure(exports.some((item) => item.name === name && item.kind === (name === 'memory' ? 'memory' : 'function')), '模块缺少 ' + name + ' 导出')
  }
  return { code }
}

export async function compile(folder, m, stage) {
  const language = languageOf(folder, m)
  if (language === 'rust') {
    // Only build a developer-selected source tree. A packaged wasm module needs no Cargo.
    const target = join(folder, 'target/ark-cargo')
    const result = execute('cargo', ['build', '--lib', '--target', 'wasm32-unknown-unknown', '--locked', '--release', '--message-format=json-render-diagnostics', '--target-dir', target], { cwd: folder, timeout: 300000 })
    const files = result.trim().split('\n').filter(Boolean).map((line) => JSON.parse(line)).filter((event) => event.reason === 'compiler-artifact' && event.target?.crate_types?.includes('cdylib')).flatMap((event) => event.filenames).filter((path) => path.endsWith('.wasm'))
    ensure(files.length === 1, 'Cargo 工程需输出一个 cdylib 类型的 Wasm 模块')
    return wasm(read(files[0], MAX_CODE))
  }
  if (language === 'wasm') {
    return wasm(read(join(folder, m.entry), MAX_CODE))
  }
  if (language === 'python') {
    ensure(m.entry === jsFile, 'Python 的 entry 必须是 main.js')
    execute(python(), ['-I', compiler, folder, '--output', stage])
    return { code: read(join(stage, jsFile), MAX_CODE) }
  }
  const input = join(folder, language === 'typescript' ? 'main.ts' : m.entry)
  if (language === 'typescript') {
    ensure(m.entry === jsFile, 'TypeScript 的 entry 必须是 main.js')
  }
  return script(input, language === 'typescript', join(folder, 'sdk/ark.d.ts'))
}
