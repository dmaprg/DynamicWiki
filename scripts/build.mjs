import { build } from 'esbuild'
import { readFileSync } from 'node:fs'

const { version } = JSON.parse(readFileSync('package.json', 'utf8'))
await build({
  entryPoints: ['apps/server/src/cli.ts', 'apps/server/src/worker.ts'],
  platform: 'node',
  target: 'node24',
  bundle: true,
  outdir: 'dist',
  outExtension: { '.js': '.cjs' },
  define: {
    DW_VERSION: JSON.stringify(version),
    DW_OUTLINES: JSON.stringify(['MVP', 'FULL'].map(name => readFileSync(`docs/STATIC-WIKI-${name}.md`, 'utf8')))
  },
  // Optional transports and pipes are not part of the HTTP-only distribution.
  external: ['@nestjs/microservices*', '@nestjs/websockets*', 'class-validator',
    'class-transformer', 'class-transformer/*'],
  legalComments: 'eof'
})
