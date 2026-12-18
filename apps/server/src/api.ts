import 'reflect-metadata'
import { BadRequestException, Body, ConflictException, Controller, Get, HttpException, Module, Post } from '@nestjs/common'
import { NestFactory } from '@nestjs/core'
import { ExpressAdapter, type NestExpressApplication } from '@nestjs/platform-express'
import { join } from 'node:path'
import type { IncomingMessage, ServerResponse } from 'node:http'
import type { DatabaseSync } from 'node:sqlite'
import type { Overview } from '../../shared'
import { DuplicateProject, type ProjectStore } from './storage'
import { discovery, DiscoveryError } from './ado'
import { boundResource, selection } from './bindings'
import { readConfig } from './sync-config'
import { hook } from './sync'

function nameOf(input: unknown) {
  if (!input || typeof input !== 'object' || !('name' in input) ||
      typeof input.name !== 'string' || !input.name.trim() || input.name.trim().length > 80)
    throw new BadRequestException('Enter a name of 1–80 characters.')
  return input.name.trim()
}

export async function serve(db: DatabaseSync, store: ProjectStore, port: number, key: string,
                            health: () => Pick<Overview, 'worker' | 'version'>, adoPat: string | undefined) {
  const owner = () => db.prepare('SELECT owner FROM settings').get()?.owner
  const ado = discovery(adoPat)
  const config = readConfig()
  const hookKey = process.env.DYNAMICWIKI_HOOK_KEY
  delete process.env.DYNAMICWIKI_HOOK_KEY
  async function discover(action: 'test' | 'resources' | 'selection' | 'save' | 'bound' | 'refresh' | 'publish' | 'hook', body: unknown) {
    if (!owner()) throw new ConflictException('Set up the local administrator first.')
    try {
      if (action === 'bound') return await boundResource(db, ado, body)
      if (action === 'hook') return hook(db, body, config)
      if (action === 'refresh' || action === 'publish') return await selection(db, ado, body, false, config, action)
      if (action === 'selection' || action === 'save') return await selection(db, ado, body, action === 'save', config)
      return await ado[action](body)
    } catch (error) {
      if (error instanceof DiscoveryError) throw new HttpException(error.message, error.status)
      throw error
    }
  }
  @Controller('api')
  class Api {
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
      return { ...health(), owner: user ? String(user) : null, projects: store.list() }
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
