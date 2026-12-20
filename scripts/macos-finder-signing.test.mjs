import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { test } from 'node:test'

const signer = resolve('scripts/macos-tools/sign-finder.sh')
const identity = 'Developer ID Application: Demo & Co. (TESTTEAM01)'
const fingerprint = '0123456789ABCDEF'.repeat(2) + '01234567'

// Exercise the production Bash script with an isolated, stateful keychain CLI.
// A name lookup cannot sign. The imported key must be visible and addressed by hash.
function sign(mode = 'ok') {
  const dir = mkdtempSync(join(tmpdir(), 'finder signing '))
  const command = (name, body) => writeFileSync(join(dir, name), '#!/bin/bash\nset -eu\n' + body, { mode: 0o755 })
  try {
    command('base64', '[[ "$1" == -D ]] && cat')
    command('security', String.raw`
case "$1" in
  list-keychains)
    [[ "$2" == -d && "$3" == user ]]
    if [[ $# == 3 ]]; then
      printf '    "%s"\n' "$LOGIN" "$OTHER"
    else
      [[ "$4" == -s && "$5" == "$LOGIN" && "$6" == "$OTHER" ]]
      if [[ $# == 7 ]]; then
        [[ "$7" == "$(cat chain)" ]]
        echo added >> events
      else
        [[ $# == 6 ]]
        echo restored >> events
      fi
    fi ;;
  create-keychain) echo "$4" > chain; echo created >> events ;;
  unlock-keychain|set-keychain-settings|set-key-partition-list) ;;
  import)
    [[ "$4" == "$(cat chain)" && "$(cat "$2")" == fixture ]]
    if [[ "$MODE" == import-failure ]]; then exit 9; fi ;;
  find-identity)
    [[ "$2" == -v && "$3" == -p && "$4" == codesigning && "$5" == "$(cat chain)" ]]
    [[ "$(tail -1 events)" == added ]]
    if [[ "$MODE" == invalid ]]; then echo "     0 valid identities found"; exit; fi
    echo '  1) AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA "Apple Development: Demo (TESTTEAM01)"'
    if [[ "$MODE" == mismatch ]]; then exit; fi
    printf '  2) %s "%s"\n' "$HASH" "$APPLE_SIGNING_IDENTITY"
    if [[ "$MODE" == duplicate ]]; then printf '  3) %s "%s"\n' BBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBB "$APPLE_SIGNING_IDENTITY"; fi ;;
  delete-keychain)
    [[ "$2" == "$(cat chain)" && "$(tail -1 events)" == restored ]]
    echo deleted >> events ;;
  *) exit 10 ;;
esac
`)
    command('codesign', String.raw`
case "$1" in
  --force)
    [[ "$2" == --options && "$3" == runtime && "$4" == --timestamp ]]
    [[ "$5" == --keychain && "$6" == "$(cat chain)" && "$(tail -1 events)" == added ]]
    [[ "$7" == --sign && "$8" == "$HASH" && "$9" == --entitlements ]]
    shift 9
    [[ "$1" == "Finder permissions" && "$2" == "Test Finder.appex" ]]
    echo signed >> events
    if [[ "$MODE" == sign-failure ]]; then exit 17; fi ;;
  -dv)
    if [[ "$MODE" == wrong-authority ]]; then echo 'Authority=Apple Development: Demo (TESTTEAM01)' >&2; else echo "Authority=$APPLE_SIGNING_IDENTITY" >&2; fi
    if [[ "$MODE" == wrong-team ]]; then echo 'TeamIdentifier=OTHERTEAM1' >&2; else echo "TeamIdentifier=$APPLE_TEAM_ID" >&2; fi ;;
  --verify) [[ "$2" == --strict && "$3" == "Test Finder.appex" ]]; echo verified >> events ;;
  *) exit 11 ;;
esac
`)
    const result = spawnSync('/bin/bash', [signer, 'Test Finder.appex', 'Finder permissions'], {
      cwd: dir,
      encoding: 'utf8',
      env: {
        HOME: dir,
        TMPDIR: dir,
        PATH: dir + ':/usr/bin:/bin',
        MODE: mode,
        LOGIN: join(dir, 'login.keychain-db'),
        OTHER: join(dir, 'Other Keys.keychain-db'),
        APPLE_SIGNING_IDENTITY: identity,
        APPLE_TEAM_ID: 'TESTTEAM01',
        HASH: fingerprint,
        APPLE_CERTIFICATE: 'fixture',
        APPLE_CERTIFICATE_PASSWORD: 'example-password',
      },
    })
    assert.doesNotMatch(result.stdout + result.stderr, /example-password/)
    assert.ok(!readdirSync(dir, { withFileTypes: true }).some((item) => item.isDirectory()), 'temporary certificate files left behind')
    const events = readFileSync(join(dir, 'events'), 'utf8').trim().split('\n')
    assert.deepEqual(events.slice(-2), ['restored', 'deleted'])
    return { ...result, events: events.slice(0, -2) }
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}

test('Finder signs with the scoped Developer ID fingerprint and restores the original search list', () => {
  const result = sign()
  assert.equal(result.status, 0, result.stderr)
  assert.deepEqual(result.events, ['created', 'added', 'signed', 'verified'])
})

test('Finder rejects missing, unrelated and ambiguous signing identities before codesign', () => {
  for (const [mode, message] of [['invalid', /没有有效/], ['mismatch', /不匹配/], ['duplicate', /多张同名/]]) {
    const result = sign(mode)
    assert.notEqual(result.status, 0)
    assert.match(result.stderr, message)
    assert.deepEqual(result.events, ['created', 'added'])
  }
})

test('Finder cleans up on import, signing or signed team verification failure', () => {
  for (const [mode, status] of [['import-failure', 9], ['sign-failure', 17], ['wrong-team', 1], ['wrong-authority', 1]]) {
    const result = sign(mode)
    assert.equal(result.status, status, result.stderr)
    if (mode.startsWith('wrong-')) {
      assert.match(result.stderr, /签名后的团队或证书名称/)
    }
    assert.deepEqual(result.events, mode === 'import-failure' ? ['created'] : ['created', 'added', 'signed'])
  }
})
