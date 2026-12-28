import { describe, expect, it } from 'vitest'
import { openableLink, parseElicitation } from './elicitation.js'
import { elicitationPayload, formPayload } from './testing.js'

describe('openableLink', () => {
  it('takes https anywhere, and http only on this machine, with any port', () => {
    expect(openableLink('https://approve.example.com:8443/a?token=x')).toEqual({
      url: 'https://approve.example.com:8443/a?token=x',
      host: 'approve.example.com:8443',
    })
    for (const url of ['http://localhost:3000/a', 'http://127.0.0.1/a', 'http://[::1]:8080/a', 'HTTP://LOCALHOST/a']) {
      expect(openableLink(url), url).toBeDefined()
    }
  })

  it('refuses every other scheme, and http on another host', () => {
    for (const url of [
      'http://approve.example.com/a',
      'http://localhost.example.com/a',
      'http://127.0.0.2/a',
      'file:///c:/windows/system32/calc.exe',
      'vscode://file/c:/a',
      'javascript:alert(1)',
      'ms-settings:privacy',
      '//approve.example.com/a',
      'not a url',
      '',
      undefined,
      7,
    ]) {
      expect(openableLink(url), String(url)).toBeUndefined()
    }
  })

  it('refuses a user name or a password, which would make the link read as another host', () => {
    expect(openableLink('https://bank.example@evil.example/a')).toBeUndefined()
    expect(openableLink('https://:secret@evil.example/a')).toBeUndefined()
  })

  it('shows a look-alike host in its ASCII form', () => {
    expect(openableLink('https://ex\u0430mple.com/')?.host).toMatch(/^xn--/)
  })

  it('refuses a link too long for the browser call', () => {
    const base = 'https://a.example/'
    expect(openableLink(base + 'x'.repeat(2_000 - base.length))).toBeDefined()
    expect(openableLink(base + 'x'.repeat(2_001 - base.length))).toBeUndefined()
  })
})

describe('parseElicitation', () => {
  it('reads a link as a readable request of the kind link, named after its server', () => {
    expect(parseElicitation(elicitationPayload({ agent_id: 'agent-1' }))).toMatchObject({
      sessionId: '3d5b8f20-6a17-4c9e-b2d4-8e0f1a2b3c4d',
      cwd: 'p:\\proj\\alpha',
      kind: 'link',
      toolName: 'ads',
      summary: 'Approve the change with your code.',
      link: { url: 'https://approve.example.com/a/1?token=invented', host: 'approve.example.com' },
      agentId: 'agent-1',
      readable: true,
    })
  })

  it('names the host when the server sends no message', () => {
    expect(parseElicitation(elicitationPayload({ message: undefined }))?.summary).toBe('approve.example.com')
  })

  it('reads a form, also one without a mode, as a request of the kind form with its fields', () => {
    for (const mode of ['form', undefined]) {
      const form = parseElicitation(formPayload({ mode }))
      expect(form).toMatchObject({ kind: 'form', toolName: 'ads', summary: 'Fill in the campaign.', toolInput: {}, readable: true })
      expect(form?.fields?.map(({ key }) => key)).toEqual(['name', 'email', 'budget', 'start', 'platform', 'days', 'live'])
      expect(form?.link).toBeUndefined()
    }
    expect(parseElicitation(formPayload({ message: undefined }))?.summary).toBe('ads')
  })

  it("leaves to Claude Code's own card a form it cannot show, a link it may not open, and an unusable body", () => {
    expect(parseElicitation(elicitationPayload({ mode: 'form' }))).toBeUndefined()
    expect(parseElicitation(elicitationPayload({ mode: undefined }))).toBeUndefined()
    expect(parseElicitation(formPayload({ mode: 'voice' }))).toBeUndefined()
    expect(parseElicitation(elicitationPayload({ url: 'http://approve.example.com/' }))).toBeUndefined()
    expect(parseElicitation(elicitationPayload({ session_id: '' }))).toBeUndefined()
    expect(parseElicitation(elicitationPayload({ mcp_server_name: 3 }))).toBeUndefined()
    expect(parseElicitation(null)).toBeUndefined()
  })
})
