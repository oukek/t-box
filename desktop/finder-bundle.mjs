import { execFileSync } from 'node:child_process'
import { X509Certificate } from 'node:crypto'
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import process from 'node:process'
import { fileURLToPath } from 'node:url'

const desktop = fileURLToPath(new URL('./', import.meta.url))
const src = path.join(desktop, 'src-tauri')
const finder = path.join(src, 'finder')
const script = path.join(desktop, '../scripts/macos-tools/sign-finder.sh')
const run = (exe, args) => execFileSync(exe, args, { stdio: 'inherit', cwd: desktop })

// An ad-hoc signature cannot open an App Group from the sandbox. Use a
// matching Apple Development certificate only, never a distribution identity.
function developmentSigner() {
  const read = (...args) => execFileSync('/usr/bin/security', args, { encoding: 'utf8' })
  const identities = [...read('find-identity', '-v', '-p', 'codesigning')
    .matchAll(/([A-F0-9]{40}) "(Apple Development: [^"]+)"/gi)]
    .filter(([, hash]) => !process.env.ARK_DEVELOPMENT_SHA1 || hash === process.env.ARK_DEVELOPMENT_SHA1)
  if (identities.length !== 1) {
    return null
  }
  const [, hash, name] = identities[0]
  const pem = read('find-certificate', '-a', '-p', '-c', name)
  for (const [block] of pem.matchAll(/-----BEGIN CERTIFICATE-----[\s\S]+?-----END CERTIFICATE-----/g)) {
    const cert = new X509Certificate(block)
    const team = cert.subject.match(/^OU=([A-Z0-9]{10})$/m)?.[1]
    if (team && cert.fingerprint.replaceAll(':', '') === hash) {
      return { team, identity: name, hash }
    }
  }
  return null
}

// Tauri's macOS.files is relative to Contents. Embed the signed appex before
// the outer signature, notarization, updater archive and DMG are generated.
export function withFinder({ output, identifier, version, arch, macOS = {}, release = false }) {
  macOS = { ...macOS, files: { ...macOS.files, 'Resources/FinderNotices.txt': path.join(finder, 'ThirdPartyNotices.txt') } }
  const signer = release ? null : developmentSigner()
  if (!release && !signer) {
    console.warn('找不到唯一的 Apple Development 签名，开发包仅支持 Mac 工具页手动操作。可通过 ARK_DEVELOPMENT_SHA1 指定开发证书。')
    return macOS
  }
  const team = release ? process.env.APPLE_TEAM_ID : signer.team
  if (!['arm64', 'x86_64'].includes(arch) || !/^\d+(?:\.\d+){0,3}$/.test(version) ||
    (release && !/^[A-Z0-9]{10}$/.test(team || '')) ||
    identifier !== (release ? 'cn.tboxos.desktop' : 'cn.tboxos.desktop.dev')) {
    throw new Error('访达扩展的架构、应用标识、团队或版本无效')
  }
  const group = `${team}.${identifier}.finder`
  const entitlements = path.join(output, 'host.entitlements')
  const extensionEntitlements = path.join(output, 'finder.entitlements')
  const bundle = path.join(output, 'ArkFinder.appex')
  const contents = path.join(bundle, 'Contents')
  rmSync(bundle, { recursive: true, force: true })
  mkdirSync(path.join(contents, 'MacOS'), { recursive: true })
  const host = readFileSync(macOS.entitlements || path.join(src, 'Entitlements.plist'), 'utf8')
  const groups = `<key>com.apple.security.application-groups</key><array><string>${group}</string></array>`
  writeFileSync(entitlements, host.replace(/<\/dict>\s*<\/plist>\s*$/, groups + '\n</dict>\n</plist>\n'))
  writeFileSync(extensionEntitlements, `<?xml version="1.0" encoding="UTF-8"?>
<plist version="1.0"><dict><key>com.apple.security.app-sandbox</key><true/>${groups}</dict></plist>`)
  const info = readFileSync(path.join(finder, 'Info.plist'), 'utf8')
  writeFileSync(path.join(contents, 'Info.plist'), info.replaceAll('$(HOST_ID)', identifier).replaceAll('$(VERSION)', version))
  run('xcrun', ['swiftc', '-O', '-parse-as-library', '-application-extension', '-target', arch + '-apple-macos12.0', '-module-name', 'ArkFinder', path.join(finder, 'ArkFinder.swift'), path.join(finder, 'FinderMenu.swift'), path.join(src, 'src/macTools/Finder/FinderContract.swift'), '-Xlinker', '-e', '-Xlinker', '_NSExtensionMain', '-o', path.join(contents, 'MacOS/ArkFinder')])
  if (release) {
    run('bash', [script, bundle, extensionEntitlements])
  } else {
    run('codesign', ['--force', '--sign', signer.hash, '--timestamp=none', '--entitlements', extensionEntitlements, bundle])
    run('codesign', ['--verify', '--strict', bundle])
    macOS = { ...macOS, signingIdentity: signer.identity }
  }
  return { ...macOS, entitlements, files: { ...macOS.files, 'PlugIns/ArkFinder.appex': bundle } }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const args = ['build', '--bundles', 'app', ...process.argv.slice(2)]
  if (process.platform === 'darwin') {
    const { identifier } = JSON.parse(readFileSync(path.join(src, 'tauri.conf.json'), 'utf8'))
    const version = readFileSync(path.join(src, 'Cargo.toml'), 'utf8').match(/^version = "([^"]+)"/m)[1]
    const output = path.join(src, 'target/finder-dev')
    const arch = process.arch === 'x64' ? 'x86_64' : process.arch
    mkdirSync(output, { recursive: true })
    const macOS = withFinder({ output, identifier, version, arch })
    const config = path.join(output, 'tauri.json')
    writeFileSync(config, JSON.stringify({ bundle: { macOS } }))
    args.push('--config', config)
  }
  run('tauri', args)
}
