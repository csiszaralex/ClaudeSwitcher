import { createServer } from 'node:http'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { logServerErrors } from './server-errors.js'

describe('logServerErrors', () => {
  afterEach(() => {
    vi.restoreAllMocks()
  })

  it('logs an HTTP server error instead of letting it escape as an uncaught exception', () => {
    const logged = vi.spyOn(console, 'error').mockImplementation(() => undefined)
    const server = createServer()
    logServerErrors(server)
    const failure = new Error('accept failed')
    expect(() => server.emit('error', failure)).not.toThrow()
    expect(logged).toHaveBeenCalledWith('[daemon] server error', failure)
  })
})
