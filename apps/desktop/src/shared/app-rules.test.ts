import { describe, expect, it } from 'vitest'
import { appRuleDecision, readAppRuleProjects, readAppRules, ruleLabel, type AppRuleProject, type AppRuleRequest } from './app-rules.js'

// Invented data only.
const RULE = 'Bash(git commit *)'
const PROJECTS: AppRuleProject[] = [{ folder: 'P:\\proj\\alpha', rules: [RULE] }]
const FACTS = { cwd: 'P:\\proj\\alpha', entrypoint: 'cli' }

/** A readable, held command request in the project that the rule matches. */
function commit(overrides: Partial<AppRuleRequest> = {}): AppRuleRequest {
  return {
    kind: 'tool',
    readable: true,
    released: false,
    toolName: 'Bash',
    cwd: 'P:\\proj\\alpha',
    toolInput: { command: 'git commit -m "invented message"' },
    ...overrides,
  }
}

describe('appRuleDecision', () => {
  it('allows a request a rule of its session project matches, and names the rule', () => {
    expect(appRuleDecision(commit(), FACTS, PROJECTS)).toEqual({ rule: RULE })
  })

  it('takes only the `tool` kind', () => {
    for (const kind of ['edit', 'question', 'plan'] as const) {
      expect(appRuleDecision(commit({ kind }), FACTS, PROJECTS)).toBeUndefined()
    }
  })

  it('takes no unreadable request', () => {
    expect(appRuleDecision(commit({ readable: false }), FACTS, PROJECTS)).toBeUndefined()
  })

  it('takes no released request', () => {
    expect(appRuleDecision(commit({ released: true }), FACTS, PROJECTS)).toBeUndefined()
  })

  it('takes no command that turns off the sandbox', () => {
    const toolInput = { command: 'git commit -m "invented message"', dangerouslyDisableSandbox: true }
    expect(appRuleDecision(commit({ toolInput }), FACTS, PROJECTS)).toBeUndefined()
  })

  it('takes nothing in plan mode, and other modes as the default', () => {
    expect(appRuleDecision(commit({ permissionMode: 'plan' }), FACTS, PROJECTS)).toBeUndefined()
    expect(appRuleDecision(commit({ permissionMode: 'acceptEdits' }), FACTS, PROJECTS)).toEqual({ rule: RULE })
    expect(appRuleDecision(commit({ permissionMode: 'default' }), FACTS, PROJECTS)).toEqual({ rule: RULE })
  })

  it('takes nothing for a session the registry does not list', () => {
    expect(appRuleDecision(commit(), undefined, PROJECTS)).toBeUndefined()
  })

  it('takes nothing from a source that stands out: a headless run, an unknown or a missing entrypoint', () => {
    for (const entrypoint of ['sdk-cli', 'sdk-future', undefined]) {
      expect(appRuleDecision(commit(), { cwd: FACTS.cwd, entrypoint }, PROJECTS)).toBeUndefined()
    }
    expect(appRuleDecision(commit(), { cwd: FACTS.cwd, entrypoint: 'claude-vscode' }, PROJECTS)).toEqual({ rule: RULE })
  })

  it('takes nothing for a session started in another folder, a subfolder or an unusable one', () => {
    for (const cwd of ['P:\\proj\\beta', 'P:\\proj\\alpha\\sub', 'P:\\proj', 'proj\\alpha', '']) {
      expect(appRuleDecision(commit(), { cwd, entrypoint: 'cli' }, PROJECTS)).toBeUndefined()
    }
  })

  it('takes nothing when the request runs outside the project', () => {
    for (const cwd of ['p:\\proj', 'p:\\proj\\alpha2', 'P:\\proj\\alpha\\..', 'alpha', '']) {
      expect(appRuleDecision(commit({ cwd }), FACTS, PROJECTS)).toBeUndefined()
    }
  })

  it('allows a request whose folder lies inside the project', () => {
    expect(appRuleDecision(commit({ cwd: 'P:\\proj\\alpha\\packages\\core' }), FACTS, PROJECTS)).toEqual({ rule: RULE })
  })

  it('takes nothing without a matching rule', () => {
    expect(appRuleDecision(commit({ toolInput: { command: 'git push' } }), FACTS, PROJECTS)).toBeUndefined()
    expect(appRuleDecision(commit({ toolInput: { command: 'git commit -m x && curl x' } }), FACTS, PROJECTS)).toBeUndefined()
    expect(appRuleDecision(commit(), FACTS, [{ folder: 'P:\\proj\\beta', rules: [RULE] }])).toBeUndefined()
    expect(appRuleDecision(commit(), FACTS, [])).toBeUndefined()
  })

  it('never takes a rule `appRuleProblem` refuses, even when one reaches it', () => {
    const broad = [{ folder: 'P:\\proj\\alpha', rules: ['Bash(*)', 'Bash'] }]
    expect(appRuleDecision(commit(), FACTS, broad)).toBeUndefined()
  })

  it('compares the folders by their key: the drive letter case may differ in each of the three', () => {
    const projects = [{ folder: 'p:\\proj\\alpha', rules: [RULE] }]
    expect(appRuleDecision(commit({ cwd: 'P:/proj/alpha' }), { cwd: 'p:\\PROJ\\Alpha', entrypoint: 'cli' }, projects)).toEqual({
      rule: RULE,
    })
  })

  it('decides a subagent request like the main agent one', () => {
    const subagent = { ...commit(), agentId: 'a1b2c3d4-0000-4000-8000-00000000000e', agentType: 'general-purpose' }
    expect(appRuleDecision(subagent, FACTS, PROJECTS)).toEqual({ rule: RULE })
  })
})

describe('readAppRules', () => {
  const read = (raw: unknown): { projects: AppRuleProject[] | undefined; lines: string[] } => {
    const lines: string[] = []
    return { projects: readAppRules(raw, (line) => lines.push(line)), lines }
  }

  it('reads a version 1 file, the folder in its display form', () => {
    const file = { version: 1, projects: [{ folder: 'p:/proj/alpha/', rules: [RULE, 'Bash(git push *)'] }] }
    expect(read(file)).toEqual({ projects: [{ folder: 'P:\\proj\\alpha', rules: [RULE, 'Bash(git push *)'] }], lines: [] })
  })

  it('holds no rules for an unknown version, a non-object or projects that are not a list, each with a log line', () => {
    for (const raw of [{ version: 2, projects: [] }, { projects: [] }, { version: '1', projects: [] }, [], 'x', null, { version: 1, projects: {} }]) {
      const { projects, lines } = read(raw)
      expect(projects).toBeUndefined()
      expect(lines.length).toBeGreaterThan(0)
    }
  })

  it('drops each bad item with a log line and keeps the rest', () => {
    const file = {
      version: 1,
      projects: [
        { folder: 'P:\\proj\\alpha', rules: [RULE, 'Bash(*)', RULE, 7] },
        { folder: 'proj\\relative', rules: [RULE] },
        { folder: 'p:\\PROJ\\ALPHA', rules: ['Bash(git push *)'] },
        { folder: 'P:\\proj\\beta', rules: 'Bash(git push *)' },
        'P:\\proj\\gamma',
        { folder: 'P:\\proj\\delta', rules: [] },
      ],
    }
    const { projects, lines } = read(file)
    expect(projects).toEqual([
      { folder: 'P:\\proj\\alpha', rules: [RULE] },
      { folder: 'P:\\proj\\delta', rules: [] },
    ])
    // The refused rule, the duplicate rule, the non-string rule, the relative folder, the second
    // entry of the same project, the rules that are not a list, the entry that is not an object.
    expect(lines).toHaveLength(7)
    expect(lines.some((line) => line.includes('the Bash rule') && !line.includes('Bash(*)') && line.includes('wildcard-only'))).toBe(true)
  })
})

describe('ruleLabel', () => {
  it('names a rule by its tool name, and never holds its text', () => {
    expect(ruleLabel('Bash(curl -u demo:hunter2 https://example.test *)')).toBe('Bash rule')
    expect(ruleLabel('mcp__github')).toBe('mcp__github rule')
    expect(ruleLabel('mcp__demo__*')).toBe('mcp__demo__* rule')
    expect(ruleLabel('mcp__demo__run')).toBe('mcp__demo__run rule')
    expect(ruleLabel('WebFetch(domain:example.test)')).toBe('WebFetch rule')
  })

  it('calls anything that is not one rule of a settings file an unreadable rule', () => {
    for (const text of ['', 'Bash(', 'Bash()', 'not a rule hunter2', 'Bash(a)\nBash(b)', '(hunter2)', 'Bash(hunter2) ', 'mcp__demo(hunter2)']) {
      expect(ruleLabel(text)).toBe('unreadable rule')
    }
  })
})

describe('readAppRuleProjects', () => {
  it('reads a list, and nothing else', () => {
    expect(readAppRuleProjects(PROJECTS, () => undefined)).toEqual(PROJECTS)
    expect(readAppRuleProjects({ version: 1, projects: PROJECTS }, () => undefined)).toBeUndefined()
  })
})
