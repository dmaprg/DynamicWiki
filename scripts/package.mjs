import { createHash } from 'node:crypto'
import { execFileSync } from 'node:child_process'
import { mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs'
import { join, sep } from 'node:path'
import { zipSync } from 'fflate'

const { version } = JSON.parse(readFileSync('package.json', 'utf8'))
const runtime = 'packaging/node_modules'
function notices() {
  const report = JSON.parse(execFileSync(process.execPath,
    [process.env.npm_execpath, 'licenses', 'list', '--prod', '--json'], { encoding: 'utf8' }))
  return Object.values(report).flat().map(pkg => {
    const dir = pkg.paths[0]
    const files = readdirSync(dir).filter(name => /^(licen[sc]e|notice|copying)(\..*)?$/i.test(name))
    const terms = files.map(name => readFileSync(join(dir, name), 'utf8')).join('\n')
    return `${pkg.name} ${pkg.versions.join(', ')} (${pkg.license})\n${terms || pkg.homepage || ''}`
  }).join('\n\n')
}
const shared = {
  'THIRD-PARTY-NOTICES.txt': Buffer.from(notices()),
  'NODE-LICENSE.txt': readFileSync(`${runtime}/node-linux-x64/LICENSE`),
  'app/cli.cjs': readFileSync('dist/cli.cjs'),
  'app/worker.cjs': readFileSync('dist/worker.cjs')
}
for (const entry of readdirSync('dist/web', { recursive: true, withFileTypes: true })) {
  if (!entry.isFile()) continue
  const path = `${entry.parentPath}/${entry.name}`.replaceAll(sep, '/')
  shared[path.replace(/^dist\//, 'app/')] = readFileSync(path)
}
const windows = `@echo off
setlocal
if not defined DYNAMICWIKI_HOME set "DYNAMICWIKI_HOME=%~dp0data"
"%~dp0app\\node.exe" "%~dp0app\\cli.cjs" %*
exit /b %errorlevel%
`
const linux = `#!/bin/sh
set -eu
base=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)
export DYNAMICWIKI_HOME="\${DYNAMICWIKI_HOME:-$base/data}"
exec "$base/app/node" "$base/app/cli.cjs" "$@"
`
const executable = { os: 3, attrs: 0o100755 << 16 }
mkdirSync('release', { recursive: true })
for (const platform of ['windows', 'linux']) {
  const files = platform === 'windows' ? {
    'dynamicwiki.cmd': Buffer.from(windows.replaceAll('\n', '\r\n')),
    'app/node.exe': readFileSync(`${runtime}/node-win-x64/bin/node.exe`)
  } : {
    dynamicwiki: [Buffer.from(linux), executable],
    'app/node': [readFileSync(`${runtime}/node-linux-x64/bin/node`), executable]
  }
  const filename = `dynamicwiki-${version}-${platform}-x64.zip`
  const zip = zipSync({ ...shared, ...files }, { level: 6 })
  writeFileSync(`release/${filename}`, zip)
  const hash = createHash('sha256').update(zip).digest('hex')
  writeFileSync(`release/${filename}.sha256`, `${hash}  ${filename}\n`)
  console.log(filename, hash)
}
