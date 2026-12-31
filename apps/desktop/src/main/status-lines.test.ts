import { describe, expect, it } from 'vitest'
import { createDiagnostics } from './diagnostics.js'
import { ageText, statusLines, type StatusInput } from './status-lines.js'

// Invented values.
const NOW = 1_800_000_000_000

function input(over: Partial<StatusInput> = {}): StatusInput {
  return {
    connection: 'up',
    pid: 4321,
    restarts: 0,
    probe: 'native',
    integration: { kind: 'current' },
    lastHookAt: NOW - 30_000,
    lastScanAt: NOW - 2_000,
    versions: ['2.1.330'],
    counts: createDiagnostics(() => undefined).totals(),
    now: NOW,
    ...over,
  }
}

describe('statusLines', () => {
  it('shows a running daemon with every line', () => {
    expect(statusLines(input())).toEqual([
      'Daemon: fut (pid 4321), újraindítások eddig: 0',
      'Folyamatfigyelés: natív',
      'Integráció: telepítve, a token egyezik',
      'Utolsó hook: egy percen belül',
      'Utolsó beolvasás: egy percen belül',
      'Claude Code: 2.1.330',
      'Indítás óta: eldobott rekord 0, ismeretlen értesítés 0, új verzió 0, nyugtázatlan döntés 0, lezárt kérés 0, itt lejárt vagy átadott 0',
    ])
  })

  it('tells a daemon that restarts from one that stopped for good', () => {
    expect(statusLines(input({ connection: 'down', pid: undefined, restarts: 1 }))[0]).toBe(
      'Daemon: nem fut, újraindítás következik (eddig 1)',
    )
    expect(statusLines(input({ connection: 'stopped', pid: undefined, restarts: 3 }))[0]).toBe(
      'Daemon: leállt 3 újraindítás után, indítsd újra az appot',
    )
  })

  it('names the PowerShell fallback probe', () => {
    expect(statusLines(input({ probe: 'powershell' }))[1]).toBe('Folyamatfigyelés: PowerShell (tartalék)')
  })

  it('has a line for every integration state, the token mismatch before the missing hooks', () => {
    const line = (integration: StatusInput['integration']): string | undefined => statusLines(input({ integration }))[2]
    expect(line(undefined)).toBe('Integráció: ellenőrzés…')
    expect(line({ kind: 'not-installed' })).toBe('Integráció: nincs telepítve')
    expect(line({ kind: 'unknown' })).toBe('Integráció: a settings.json nem olvasható')
    expect(line({ kind: 'stale', missing: ['Stop'], tokenMismatch: true, envMalformed: false })).toBe(
      'Integráció: telepítve, de a token nem egyezik',
    )
    expect(line({ kind: 'stale', missing: ['Stop'], tokenMismatch: false, envMalformed: false })).toBe(
      'Integráció: elavult, telepítsd újra a beállításokban',
    )
  })

  it('says when no hook, no scan and no version came yet, and lists several versions', () => {
    const lines = statusLines(input({ lastHookAt: undefined, lastScanAt: undefined, versions: [] }))
    expect(lines.slice(3, 6)).toEqual(['Utolsó hook: még nem jött', 'Utolsó beolvasás: még nem volt', 'Claude Code: még nem látott verzió'])
    expect(statusLines(input({ versions: ['2.1.330', '2.1.331'] }))[5]).toBe('Claude Code: 2.1.330, 2.1.331')
  })

  it('shows the counters since the start, the releases apart from the closed requests', () => {
    const diagnostics = createDiagnostics(() => undefined)
    diagnostics.record({ kind: 'dropped-record' })
    diagnostics.record({ kind: 'closed', reason: 'released' })
    diagnostics.record({ kind: 'closed', reason: 'tool-ran' })
    diagnostics.record({ kind: 'closed', reason: 'host-lost' })
    expect(statusLines(input({ counts: diagnostics.totals() }))[6]).toBe(
      'Indítás óta: eldobott rekord 1, ismeretlen értesítés 0, új verzió 0, nyugtázatlan döntés 0, lezárt kérés 2, itt lejárt vagy átadott 1',
    )
  })
})

describe('ageText', () => {
  it('is one text under a minute, then whole minutes, then whole hours', () => {
    expect(ageText(0)).toBe('egy percen belül')
    expect(ageText(59_999)).toBe('egy percen belül')
    expect(ageText(60_000)).toBe('1 perce')
    expect(ageText(59 * 60_000 + 59_999)).toBe('59 perce')
    expect(ageText(60 * 60_000)).toBe('1 órája')
    expect(ageText(-5_000)).toBe('egy percen belül')
  })
})
