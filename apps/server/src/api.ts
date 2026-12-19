import 'reflect-metadata'
import { BadRequestException, Body, ConflictException, Controller, Get, HttpException, Module, Post } from '@nestjs/common'
import { NestFactory } from '@nestjs/core'
import { ExpressAdapter, type NestExpressApplication } from '@nestjs/platform-express'
import { join } from 'node:path'
import type { IncomingMessage, ServerResponse } from 'node:http'
import type { DatabaseSync } from 'node:sqlite'
import type { Overview } from '../../shared'
import { DuplicateProject, schema, type ProjectStore } from './storage'
import { discovery, DiscoveryError } from './ado'
import { boundResource, projectSources, selection } from './bindings'
import { readConfig, savedConfig } from './sync-config'
import { workspace } from './workspace'
import { hook, processSync } from './sync'
import { setTimeout as wait } from 'node:timers/promises'

function nameOf(input: unknown) {
  if (!input || typeof input !== 'object' || !('name' in input) ||
      typeof input.name !== 'string' || !input.name.trim() || input.name.trim().length > 80)
    throw new BadRequestException('Enter a name of 1–80 characters.')
  return input.name.trim()
}

export async function serve(db: DatabaseSync, store: ProjectStore, port: number, key: string,
                            health: () => Pick<Overview, 'worker' | 'version'> & { lastBeat: number }, adoPat: string | undefined,
                            credentials: { reader: boolean; writer: boolean }) {
  const owner = () => db.prepare('SELECT owner FROM settings').get()?.owner
  const ado = discovery(adoPat)
  const startup = readConfig()
  const current = () => startup ?? (credentials.reader ? savedConfig(db) : undefined)
  const hookKey = process.env.DYNAMICWIKI_HOOK_KEY
  delete process.env.DYNAMICWIKI_HOOK_KEY
  const manualRuns = new Set<Promise<void>>()
  let stopping = false
  db.exec(`UPDATE syncJobs SET state='failed',error='Manual sync interrupted. Select Sync now to retry.',
    expires=NULL,lease=NULL WHERE approval='manual' AND state IN ('queued','running','retry')`)
  async function runOnce(id: string) {
    while (!stopping) {
      if (await processSync(db, { manual: { id, ado } })) continue
      const retry = db.prepare("SELECT due FROM syncJobs WHERE id=? AND state='retry'").get(id)
      if (!retry) break
      await wait(Math.min(1000, Math.max(1, Number(retry.due) - Date.now())))
    }
  }
  async function discover(action: 'test' | 'resources' | 'selection' | 'save' | 'bound' | 'refresh' | 'retry' | 'publish' | 'hook' | 'sources' | 'workspace', body: unknown) {
    if (!owner()) throw new ConflictException('Set up the local administrator first.')
    try {
      const config = current()
      if (action === 'workspace') return await workspace(db, ado, body, {
        config, locked: !!startup, ...credentials, portal: config?.portal ?? `http://127.0.0.1:${port}/`
      })
      if (action === 'bound') return await boundResource(db, ado, body)
      if (action === 'hook') return hook(db, body, config)
      if (action === 'sources') return await projectSources(db, ado, body, config)
      if (action === 'refresh' || action === 'publish' || action === 'retry') {
        const result = await selection(db, ado, body, false, config, action)
        if (result.sync && !result.sync.scheduled) {
          const id = result.sync.id
          const run = runOnce(id).catch(() => {
            console.error('Manual sync stopped unexpectedly', id)
            db.prepare("UPDATE syncJobs SET state='failed',error='Manual sync failed. Check local storage.' WHERE id=?").run(id)
          }).finally(() => manualRuns.delete(run))
          manualRuns.add(run)
        }
        return result
      }
      if (action === 'selection' || action === 'save') return await selection(db, ado, body, action === 'save', config)
      return await ado[action](body)
    } catch (error) {
      if (error instanceof DiscoveryError) throw new HttpException(error.message, error.status)
      throw error
    }
  }
  @Controller('api')
  class Api {
    async onModuleDestroy() {
      stopping = true
      await Promise.all(manualRuns)
    }

    @Post('ado/sources')
    sources(@Body() body: unknown) {
      return discover('sources', body)
    }

    @Post('ado/workspace')
    workspaceAction(@Body() body: unknown) {
      return discover('workspace', body)
    }

    @Post('ado/retry')
    retry(@Body() body: unknown) {
      return discover('retry', body)
    }

    @Post('ado/hook')
    receive(@Body() body: unknown) {
      return discover('hook', body)
    }

    @Post('ado/refresh')
    refresh(@Body() body: unknown) {
      return discover('refresh', body)
    }

    @Post('ado/publish')
    publish(@Body() body: unknown) {
      return discover('publish', body)
    }

    @Post('ado/bound')
    bound(@Body() body: unknown) {
      return discover('bound', body)
    }

    @Post('ado/selection')
    selection(@Body() body: unknown) {
      return discover('selection', body)
    }

    @Post('ado/selection/save')
    save(@Body() body: unknown) {
      return discover('save', body)
    }

    @Post('ado/test')
    test(@Body() body: unknown) {
      return discover('test', body)
    }

    @Post('ado/resources')
    resources(@Body() body: unknown) {
      return discover('resources', body)
    }

    @Get('overview')
    overview(): Overview {
      const user = owner()
      const { lastBeat, worker, version } = health()
      const jobs = db.prepare(`SELECT sum(state IN ('queued','running','retry')) pending, sum(state='failed') failed
        FROM (SELECT state FROM metadataJobs UNION ALL SELECT state FROM syncJobs)`).get()
      return { worker, version, owner: user ? String(user) : null, projects: store.list(),
        diagnostics: { port, uptime: Math.floor(process.uptime()), node: process.version, schema,
          bytes: Number(db.prepare('PRAGMA page_count').get()?.page_count) * Number(db.prepare('PRAGMA page_size').get()?.page_size),
          lastBeat, pending: Number(jobs?.pending), failed: Number(jobs?.failed), scheduled: !!current() } }
    }

    @Post('setup')
    setup(@Body() body: unknown) {
      if (owner()) throw new ConflictException('Administrator already configured.')
      db.prepare('INSERT INTO settings VALUES (1, ?)').run(nameOf(body))
      return this.overview()
    }

    @Post('projects')
    create(@Body() body: unknown) {
      if (!owner()) throw new ConflictException('Set up the local administrator first.')
      try {
        return store.create(nameOf(body))
      } catch (error) {
        if (error instanceof DuplicateProject) throw new ConflictException('Project name already in use.')
        throw error
      }
    }
  }
  @Module({ controllers: [Api] })
  class App {}
  const app = await NestFactory.create<NestExpressApplication>(App, new ExpressAdapter(),
    { logger: ['error'], abortOnError: false })
  app.use('/api', (req: IncomingMessage, res: ServerResponse, next: () => void) => {
    res.setHeader('Cache-Control', 'no-store')
    const expected = req.url === '/ado/hook' ? hookKey : key
    if (!expected || req.headers.authorization !== `Bearer ${expected}`) {
      res.writeHead(401, { 'Content-Type': 'application/json' })
      res.end(JSON.stringify({ message: 'Open the current access link from the local console.' }))
      return
    }
    next()
  })
  app.useStaticAssets(join(__dirname, 'web'))
  await app.listen(port, '127.0.0.1')
  return app
}
