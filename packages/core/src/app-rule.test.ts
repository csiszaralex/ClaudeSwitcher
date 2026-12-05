import { describe, expect, it } from 'vitest'
import {
  type AppRuleProblem,
  appRuleMatch,
  appRuleProblem,
  insideProject,
  isWildcardOnly,
  needsConfirmation,
  projectFolder,
  projectKey,
  type RuleCoverage,
  ruleCovers,
  settingsRuleTool,
  splitStrict,
} from './app-rule.js'

const KEY = 'p:\\proj\\alpha'

const bash = (command: string) => ({ toolName: 'Bash', toolInput: { command } })
const powershell = (command: string) => ({ toolName: 'PowerShell', toolInput: { command } })
const webFetch = (url: string) => ({ toolName: 'WebFetch', toolInput: { url, prompt: 'x' } })

const COMMIT = 'Bash(git commit *)'
const ADD = 'Bash(git add *)'

/** A commit message in the form Claude Code's agents write it. */
const heredoc = (open: string, body: string, close = 'EOF') => `git commit -m "$(cat ${open}\n${body}\n${close}\n)"`

describe('appRuleProblem', () => {
  const cases: [string, AppRuleProblem | undefined][] = [
    ['Bash(git commit *)', undefined],
    ['Bash(git commit:*)', undefined],
    ['Bash(git commit*)', undefined],
    ['Bash(git status)', undefined],
    ['PowerShell(git commit *)', undefined],
    ['WebFetch(domain:example.com)', undefined],
    ['WebFetch(domain:*.example.com)', undefined],
    ['mcp__ide__getDiagnostics', undefined],
    ['mcp__my-srv__a_tool', undefined],
    ['Bash(git commit *)\nBash(rm *)', 'line-break'],
    ['Bash(git\r\ncommit)', 'line-break'],
    [' Bash(git commit *)', 'malformed'],
    ['Bash()', 'malformed'],
    ['Bash(git', 'malformed'],
    ['', 'malformed'],
    ['Read(./x)', 'tool-not-allowed'],
    ['Edit', 'tool-not-allowed'],
    ['Write(*)', 'tool-not-allowed'],
    ['Agent', 'tool-not-allowed'],
    ['Bash', 'bare-tool'],
    ['PowerShell', 'bare-tool'],
    ['WebFetch', 'bare-tool'],
    ['Bash(*)', 'wildcard-only'],
    ['Bash(:*)', 'wildcard-only'],
    ['Bash( * )', 'wildcard-only'],
    ['PowerShell(**)', 'wildcard-only'],
    ['Bash(pnpm verify)', undefined],
    ['Bash(""*)', 'quote'],
    ["Bash(''*)", 'quote'],
    ['Bash("*)', 'quote'],
    ["Bash('*)", 'quote'],
    ['Bash(r""*)', 'quote'],
    ['Bash(git commit -m "x")', 'quote'],
    ["PowerShell(git commit -m 'x' *)", 'quote'],
    ['Bash(/*)', 'no-program'],
    ['Bash(.*)', 'no-program'],
    ['Bash(./gradlew *)', 'no-program'],
    ['Bash(-rf *)', 'no-program'],
    ['Bash( git commit *)', 'no-program'],
    ['PowerShell(.\\build.ps1)', 'no-program'],
    ['Bash(git * main)', 'inner-wildcard'],
    ['Bash(*commit)', 'no-program'],
    ['Bash(git*commit)', 'inner-wildcard'],
    ['Bash(git commit **)', 'inner-wildcard'],
    ['Bash(git *:*)', 'inner-wildcard'],
    ['WebFetch(domain:*)', 'webfetch-form'],
    ['WebFetch(example.com)', 'webfetch-form'],
    ['WebFetch(domain:)', 'webfetch-form'],
    ['WebFetch(domain:*.com)', 'webfetch-form'],
    ['WebFetch(domain:exa*mple.com)', 'webfetch-form'],
    ['WebFetch(domain:example.com.)', 'webfetch-form'],
    ['WebFetch(domain:https://example.com)', 'webfetch-form'],
    ['mcp__ide', 'mcp-form'],
    ['mcp__ide__*', 'mcp-form'],
    ['mcp__ide__', 'mcp-form'],
    ['mcp____tool', 'mcp-form'],
    ['mcp__ide__getDiagnostics(x)', 'mcp-form'],
  ]
  it.each(cases)('%j: %s', (rule, problem) => {
    expect(appRuleProblem(rule)).toBe(problem)
  })
})

describe('needsConfirmation', () => {
  it.each([
    ['Bash(git *)', true],
    ['Bash(npm:*)', true],
    ['Bash(git*)', true],
    ['PowerShell(git *)', true],
    ['Bash(git commit *)', false],
    ['Bash(git)', false],
    ['Bash(*)', false],
    ['WebFetch(domain:example.com)', false],
    ['WebFetch(domain:*.example.com)', true],
    ['WebFetch(domain:*.co.uk)', true],
    ['WebFetch(domain:*.github.io)', true],
    ['mcp__ide__getDiagnostics', false],
  ])('%j: %s', (rule, expected) => {
    expect(needsConfirmation(rule)).toBe(expected)
  })
})

describe('isWildcardOnly', () => {
  it.each([
    ['*', true],
    [':*', true],
    [' * ', true],
    ['::', true],
    ['git *', false],
    ['*x', false],
  ])('%j: %s', (content, expected) => {
    expect(isWildcardOnly(content)).toBe(expected)
  })
})

describe('splitStrict', () => {
  it.each<[string, string[]]>([
    ['git status', ['git status']],
    ['  git status  ', ['git status']],
    ['git add a && git commit -m "x"', ['git add a', 'git commit -m "x"']],
    ['a; b', ['a', 'b']],
    ['a || b', ['a', 'b']],
    ['a | b', ['a', 'b']],
    ['a\nb', ['a', 'b']],
    ['a&&b', ['a', 'b']],
    ["echo 'a && b; c | $(d) `e` * ? [ ] { } < > \\'", ["echo 'a && b; c | $(d) `e` * ? [ ] { } < > \\'"]],
    ['echo "a && b; c * ? <"', ['echo "a && b; c * ? <"']],
    ['echo "say \\"hi\\" \\\\"', ['echo "say \\"hi\\" \\\\"']],
    ['cd "P:\\proj\\alpha"', ['cd "P:\\proj\\alpha"']],
    ["echo 'line one\nline two'", ["echo 'line one\nline two'"]],
    ['git commit -q -m "x" 2>&1 | tail -1', ['git commit -q -m "x" 2>&1', 'tail -1']],
    ['git log 1>&2', ['git log 1>&2']],
    ['git log >&2', ['git log >&2']],
    ['echo a#b', ['echo a#b']],
    ['git commit -m "a=b"', ['git commit -m "a=b"']],
    ['"A=1" git commit', ['"A=1" git commit']],
    ['git log --format=%h ~/x', ['git log --format=%h ~/x']],
  ])('splits %j', (command, calls) => {
    expect(splitStrict(command)).toEqual(calls)
  })

  it.each([
    // empty calls
    ['', 'empty command'],
    ['a &&', 'dangling &&'],
    ['a ;; b', 'empty call between separators'],
    ['; a', 'leading separator'],
    ['a |', 'dangling pipe'],
    ['a\n\nb', 'blank line'],
    // background, |&, grouping
    ['a & b', 'lone &'],
    ['a &', 'trailing &'],
    ['a |& b', '|&'],
    ['(a)', 'subshell'],
    ['{ a; }', 'brace group'],
    ['echo {a,b}', 'brace expansion'],
    // substitutions and expansions
    ['git commit -m "$(rm -rf x)"', '$( ) other than the here-document'],
    ['git commit -m $(date)', 'unquoted $( )'],
    ['git commit -m `date`', 'backtick'],
    ['git commit -m "`date`"', 'backtick in double quotes'],
    ['echo $HOME', '$VAR'],
    ['echo "$HOME"', '$VAR in double quotes'],
    ['echo ${HOME}', '${'],
    ["echo $'x'", "ANSI-C quoting"],
    ['diff <(a) b', '<('],
    ['tee >(a)', '>('],
    ['echo "a\\$b"', '\\$ in double quotes'],
    ['echo "a\\`b"', 'escaped backtick in double quotes'],
    ['echo "a\\\nb"', 'line continuation in double quotes'],
    // redirections
    ['git log > out.txt', '>'],
    ['git log >> out.txt', '>>'],
    ['git apply < x.patch', '<'],
    ['git log &> out.txt', '&>'],
    ['git log 2> err.txt', '2>'],
    ['git log 2>&1>x', 'duplication glued to a redirection'],
    ['2>&1 git log', 'duplication as the first word'],
    ['cat <<EOF\nx\nEOF', 'here-document outside the substitution'],
    // globs, escapes, comments
    ['rm *.txt', 'unquoted *'],
    ['rm a?.txt', 'unquoted ?'],
    ['rm [ab].txt', 'unquoted ['],
    ['echo a\\ b', 'unquoted backslash'],
    ['git status\\\n', 'unquoted line continuation'],
    ['git status # note', '# starting a word'],
    ['#a', '# as the first word'],
    // assignment prefix
    ['GIT_DIR=x git commit', 'assignment prefix'],
    ['A="1" git commit', 'assignment prefix with quoted value'],
    ['git log && A=1 git commit', 'assignment prefix in a later call'],
    // quotes, control characters
    ["echo 'open", 'unterminated single quote'],
    ['echo "open', 'unterminated double quote'],
    ['git status\r\n', 'carriage return'],
    ['git\u0000status', 'NUL'],
  ])('refuses %j (%s)', (command) => {
    expect(splitStrict(command)).toBeUndefined()
  })

  it('accepts 10 000 characters and refuses 10 001', () => {
    const at = `echo ${'a'.repeat(10_000 - 5)}`
    expect(at).toHaveLength(10_000)
    expect(splitStrict(at)).toEqual([at])
    expect(splitStrict(`${at}a`)).toBeUndefined()
  })

  describe('the here-document commit message', () => {
    const body = 'feat: add $HOME and `x` && y; z | w\n\nmore ) lines (\n)"\nnot at the start: EOF'
    it.each([
      ["<<'EOF'", body],
      ['<<"EOF"', body],
      ["<<-'EOF'", body],
      ["<< 'EOF'", body],
      ["<<'MSG_1'", 'x'],
    ])('keeps %s with its body as part of the word', (open, text) => {
      const delimiter = /['"](\w+)['"]/.exec(open)?.[1] ?? ''
      const command = heredoc(open, text, delimiter)
      expect(splitStrict(command)).toEqual([command])
    })

    it('strips leading tabs from the delimiter line with <<-', () => {
      const command = heredoc("<<-'EOF'", '\tbody', '\t\tEOF')
      expect(splitStrict(command)).toEqual([command])
    })

    it('takes the call after the substitution as a call of its own', () => {
      const commit = heredoc("<<'EOF'", 'msg')
      expect(splitStrict(`git add a && ${commit} && git log --oneline -1`)).toEqual(['git add a', commit, 'git log --oneline -1'])
    })

    it.each([
      [heredoc('<<EOF', 'x'), 'unquoted delimiter'],
      [heredoc('<<-EOF', 'x'), 'unquoted delimiter with -'],
      [heredoc("<<'EOF'", 'x', '  EOF'), 'delimiter line indented with spaces'],
      [heredoc("<<'EOF'", 'x', '\tEOF'), 'delimiter line indented with a tab without -'],
      [heredoc("<<'EOF'", 'EOF)"; rm -rf x; echo "'), 'a body line that starts with the delimiter'],
      [heredoc("<<'EOF'", 'EOF '), 'the delimiter with a trailing blank'],
      [heredoc("<<'EOF'", '  EOF and more'), 'a body line that starts with the delimiter after blanks'],
      [heredoc("<<-'EOF'", '\tEOF)'), 'a body line that starts with the delimiter after tabs, with -'],
      [heredoc("<<'EOF' | sh", 'x'), 'more after the delimiter'],
      [heredoc("<<'EOF'", 'x', 'END'), 'no delimiter line'],
      ['git commit -m "$(cat <<\'EOF\'\nx\nEOF)"', 'close on the delimiter line'],
      ['git commit -m "$(cat <<\'EOF\'\nx\nEOF\n) "', 'something between ) and "'],
      ['git commit -m "$(cat <<\'EOF\'\nx\nEOF\n)"x"', 'unterminated quote after it'],
      ['git commit -m "$(cat <<\'EOF\'\nx\nEOF\n; rm x)"', 'a command after the here-document'],
      ['git commit -m "msg $(cat <<\'EOF\'\nx\nEOF\n)"', 'text before the substitution'],
      ['git commit -m $(cat <<\'EOF\'\nx\nEOF\n)', 'without the outer quotes'],
      ['git commit -m "$(tac <<\'EOF\'\nx\nEOF\n)"', 'a program other than cat'],
      ['git commit -m "$(cat <<\'EOF\'\nx\r\nEOF\n)"', 'a carriage return in the body'],
    ])('refuses %j (%s)', (command) => {
      expect(splitStrict(command)).toBeUndefined()
    })
  })
})

describe('appRuleMatch: Bash', () => {
  it('needs every call of a chain to match a rule', () => {
    const command = 'git add a && git commit -m "x"'
    expect(appRuleMatch([ADD, COMMIT], bash(command), KEY)).toBe(ADD)
    expect(appRuleMatch([COMMIT, ADD], bash(command), KEY)).toBe(ADD)
    expect(appRuleMatch([COMMIT], bash(command), KEY)).toBeUndefined()
  })

  it('returns the rule of the first call that needs one', () => {
    expect(appRuleMatch([ADD, COMMIT], bash('git commit -m "x" && git add a'), KEY)).toBe(COMMIT)
  })

  it('takes the first matching rule in list order for a call', () => {
    expect(appRuleMatch(['Bash(git commit -m *)', COMMIT], bash('git commit -m "x"'), KEY)).toBe('Bash(git commit -m *)')
  })

  it('matches a here-document commit message', () => {
    const command = heredoc("<<'EOF'", 'feat: x\n\nbody with $VAR and `y`')
    expect(appRuleMatch([COMMIT], bash(command), KEY)).toBe(COMMIT)
  })

  it('does not match what the splitter refuses', () => {
    expect(appRuleMatch([COMMIT], bash('git commit -m "$(rm -rf x)"'), KEY)).toBeUndefined()
    expect(appRuleMatch([COMMIT], bash('git commit -m x > ~/.bashrc'), KEY)).toBeUndefined()
    expect(appRuleMatch([COMMIT], bash('GIT_DIR=x git commit -m x'), KEY)).toBeUndefined()
    expect(appRuleMatch([COMMIT], bash('git commit -m x &'), KEY)).toBeUndefined()
  })

  it('matches nothing through wrappers or options before the subcommand', () => {
    expect(appRuleMatch([COMMIT], bash('timeout 5 git commit -m x'), KEY)).toBeUndefined()
    expect(appRuleMatch([COMMIT], bash('git -c core.hooksPath=x commit -m x'), KEY)).toBeUndefined()
    expect(appRuleMatch([COMMIT], bash('git -C ../other commit -m x'), KEY)).toBeUndefined()
  })

  it.each<[string, string, boolean]>([
    // `p *` and `p:*`: the bare command or the prefix and a space
    ['Bash(git commit *)', 'git commit', true],
    ['Bash(git commit *)', 'git commit --amend', true],
    ['Bash(git commit *)', 'git commit-tree x', false],
    ['Bash(git commit *)', 'git  commit -m x', false],
    ['Bash(git commit *)', 'Git commit -m x', false],
    ['Bash(git commit:*)', 'git commit', true],
    ['Bash(git commit:*)', 'git commit -m x', true],
    ['Bash(git commit:*)', 'git commit-tree x', false],
    ['Bash(git commit:*)', 'git commit:x', false],
    // `p*`: any continuation
    ['Bash(git commit*)', 'git commit-tree x', true],
    ['Bash(git commit*)', 'git commit', true],
    ['Bash(git commit*)', 'git comm', false],
    // exact
    ['Bash(git status)', 'git status', true],
    ['Bash(git status)', 'git status -s', false],
    ['Bash(git status)', 'git  status', false],
    // a rule of another tool or a refused rule never matches
    ['PowerShell(git commit *)', 'git commit -m x', false],
    ['Bash(git * x)', 'git commit x', false],
    ['Bash(*)', 'git commit', false],
    ['Bash(""*)', '""rm -rf x', false],
    ['Bash(r""*)', 'r""m -rf x', false],
    ['Bash(/*)', '/usr/bin/rm -rf x', false],
    ['Bash(.*)', './x', false],
    ['Bash', 'git commit', false],
  ])('%s against %j: %s', (rule, command, matches) => {
    expect(appRuleMatch([rule], bash(command), KEY)).toBe(matches ? rule : undefined)
  })

  it('needs a string command', () => {
    expect(appRuleMatch([COMMIT], { toolName: 'Bash', toolInput: { command: 1 } }, KEY)).toBeUndefined()
    expect(appRuleMatch([COMMIT], { toolName: 'Bash', toolInput: null }, KEY)).toBeUndefined()
  })

  describe('the cd exemption', () => {
    it.each([
      'cd /p/proj/alpha && git commit -m "x"',
      'cd "P:\\proj\\alpha"; git commit -m "x"',
      "cd 'p:\\proj\\alpha' && git commit -m x",
      'cd P:/proj/alpha && git commit -m x',
      'cd p:/Proj/ALPHA/ && git commit -m x',
      'cd /P/proj/alpha/ && git commit -m x',
      'cd /p/proj/alpha/sub/.. && git commit -m x',
      'cd "P:\\proj\\alpha\\\\" && git commit -m x',
    ])('exempts %j', (command) => {
      expect(appRuleMatch([COMMIT], bash(command), KEY)).toBe(COMMIT)
    })

    it.each([
      'cd sub && git commit -m x',
      'cd .. && git commit -m x',
      'cd "p:\\proj\\alpha\\sub" && git commit -m x',
      'cd "p:\\proj\\other" && git commit -m x',
      'cd p:/proj/alpha2 && git commit -m x',
      'cd /p/proj && git commit -m x',
      'cd && git commit -m x',
      'cd ~ && git commit -m x',
      'cd -P p:/proj/alpha && git commit -m x',
      'cd p:/proj/alpha p:/proj/alpha && git commit -m x',
      'cd p:/proj/"alpha" && git commit -m x',
      '"cd" p:/proj/alpha && git commit -m x',
      'pushd p:/proj/alpha && git commit -m x',
    ])('does not exempt %j', (command) => {
      expect(appRuleMatch([COMMIT], bash(command), KEY)).toBeUndefined()
    })

    it('gives no rule when the only calls are exempt cd calls', () => {
      expect(appRuleMatch([COMMIT], bash('cd /p/proj/alpha'), KEY)).toBeUndefined()
    })

    it('does not exempt cd for PowerShell', () => {
      expect(appRuleMatch(['PowerShell(git commit *)'], powershell('cd p:/proj/alpha'), KEY)).toBeUndefined()
    })
  })
})

describe('appRuleMatch: PowerShell', () => {
  const RULE = 'PowerShell(git commit *)'
  it('matches one plain call, case-sensitively', () => {
    expect(appRuleMatch([RULE], powershell('  git commit -m "x"  '), KEY)).toBe(RULE)
    expect(appRuleMatch([RULE], powershell('Git commit -m "x"'), KEY)).toBeUndefined()
    expect(appRuleMatch([COMMIT], powershell('git commit -m "x"'), KEY)).toBeUndefined()
  })

  it.each([';', '|', '&', '<', '>', '(', ')', '{', '}', '$', '`', '@', '\n', '\r'])('refuses a command with %j', (char) => {
    expect(appRuleMatch([RULE], powershell(`git commit -m x${char}y`), KEY)).toBeUndefined()
  })

  it('refuses more than 10 000 characters', () => {
    expect(appRuleMatch([RULE], powershell(`git commit -m ${'a'.repeat(10_000)}`), KEY)).toBeUndefined()
  })
})

describe('appRuleMatch: WebFetch', () => {
  const HOST = 'WebFetch(domain:example.com)'
  const SUB = 'WebFetch(domain:*.example.com)'
  it.each<[string, string, boolean]>([
    [HOST, 'https://example.com/a?b#c', true],
    [HOST, 'http://EXAMPLE.com:8080', true],
    ['WebFetch(domain:Example.COM)', 'https://example.com', true],
    [HOST, 'https://www.example.com', false],
    [HOST, 'https://example.com.evil.test', false],
    [HOST, 'https://notexample.com', false],
    [SUB, 'https://www.example.com', true],
    [SUB, 'https://a.b.example.com/x', true],
    [SUB, 'https://example.com', false],
    [SUB, 'https://wwwexample.com', false],
    [HOST, 'https://user@example.com', false],
    [HOST, 'https://user:pw@example.com', false],
    [HOST, 'https://@example.com', false],
    [HOST, 'https://evil.test#@example.com', false],
    [HOST, 'ftp://example.com', false],
    [HOST, 'file://example.com/x', false],
    [HOST, 'example.com', false],
    [HOST, 'https:example.com', false],
    [HOST, 'https:\\\\example.com', false],
    [HOST, 'https://example.com\\@evil.test', false],
    [HOST, ' https://example.com', false],
    [HOST, 'https://ex%61mple.com', false],
    [HOST, 'https://example.com./', false],
    [HOST, 'https://', false],
    [HOST, 'not a url', false],
  ])('%s against %j: %s', (rule, url, matches) => {
    expect(appRuleMatch([rule], webFetch(url), KEY)).toBe(matches ? rule : undefined)
  })

  it('needs a string url', () => {
    expect(appRuleMatch([HOST], { toolName: 'WebFetch', toolInput: {} }, KEY)).toBeUndefined()
  })
})

describe('appRuleMatch: MCP and other tools', () => {
  const MCP = 'mcp__ide__getDiagnostics'
  it('matches the exact tool name only', () => {
    expect(appRuleMatch([MCP], { toolName: MCP, toolInput: {} }, KEY)).toBe(MCP)
    expect(appRuleMatch([MCP], { toolName: 'mcp__ide__getDiagnosticsX', toolInput: {} }, KEY)).toBeUndefined()
    expect(appRuleMatch([MCP], { toolName: 'mcp__ide__executeCode', toolInput: {} }, KEY)).toBeUndefined()
  })

  it('never matches the refused server forms', () => {
    expect(appRuleMatch(['mcp__ide', 'mcp__ide__*'], { toolName: MCP, toolInput: {} }, KEY)).toBeUndefined()
  })

  it('never matches a tool an app rule may not name', () => {
    expect(appRuleMatch(['Read(./x)', 'Read'], { toolName: 'Read', toolInput: { file_path: 'p:\\proj\\alpha\\x' } }, KEY)).toBeUndefined()
  })
})

describe('projectFolder and projectKey', () => {
  it.each<[string, string | undefined]>([
    ['p:\\proj\\alpha', 'P:\\proj\\alpha'],
    ['P:/proj/alpha', 'P:\\proj\\alpha'],
    ['p:\\proj\\alpha\\', 'P:\\proj\\alpha'],
    ['p:\\\\proj//alpha\\\\', 'P:\\proj\\alpha'],
    ['p:\\proj\\.\\alpha\\sub\\..', 'P:\\proj\\alpha'],
    ['p:\\', 'P:\\'],
    ['p:/', 'P:\\'],
    ['p:\\proj\\..', 'P:\\'],
    ['p:\\..', undefined],
    ['\\\\server\\share\\proj\\alpha', '\\\\server\\share\\proj\\alpha'],
    ['//server/share/proj/', '\\\\server\\share\\proj'],
    ['\\\\server\\share', '\\\\server\\share'],
    ['\\\\server\\share\\..', undefined],
    ['\\\\server', undefined],
    ['\\\\?\\p:\\proj', undefined],
    ['\\\\.\\p:\\proj', undefined],
    ['proj\\alpha', undefined],
    ['.\\alpha', undefined],
    ['p:proj', undefined],
    ['p:', undefined],
    ['/p/proj/alpha', undefined],
    ['', undefined],
    ['p:\\proj\\alpha.', undefined],
    ['p:\\proj\\alpha \\x', undefined],
    ['p:\\proj\\alpha:stream', undefined],
    ['p:\\proj\\a*', undefined],
    ['p:\\proj\\a\nb', undefined],
    ['p:\\proj\\\u212Aelvin', 'P:\\proj\\\u212Aelvin'],
    ['p:\\proj\\\u00C1rv\u00EDz', 'P:\\proj\\\u00C1rv\u00EDz'],
  ])('%j gives %j', (path, folder) => {
    expect(projectFolder(path)).toBe(folder)
  })

  it.each<[string, string]>([
    ['P:\\Proj\\Alpha', KEY],
    ['\\\\Server\\Share\\X', '\\\\server\\share\\x'],
    ['p:\\proj\\\u00C1rv\u00EDz', 'p:\\proj\\\u00C1rv\u00EDz'],
    ['p:\\proj\\\u212Aelvin', 'p:\\proj\\\u212Aelvin'],
  ])('keys %j as %j: only ASCII letters are lower-cased', (path, key) => {
    expect(projectKey(path)).toBe(key)
  })

  it('gives undefined where projectFolder does', () => {
    expect(projectKey('proj\\alpha')).toBeUndefined()
  })

  // Pairs NTFS keeps as two folders (the security review measured them on P: and C:) that toLowerCase would join.
  it.each<[string, string]>([
    ['\u13A0', '\uAB70'],
    ['\u1C90', '\u10D0'],
    ['\uA7C0', '\uA7C1'],
  ])('keeps %j and %j two projects', (upper, lower) => {
    expect(upper.toLowerCase()).toBe(lower)
    const one = `p:/proj/${upper}x`
    const other = `p:/proj/${lower}x`
    const key = projectKey(one) ?? ''
    expect(key).not.toBe(projectKey(other))
    expect(insideProject(key, other)).toBe(false)
    expect(appRuleMatch([COMMIT], bash(`cd ${other} && git commit -m x`), key)).toBeUndefined()
    expect(appRuleMatch([COMMIT], bash(`cd ${one} && git commit -m x`), key)).toBe(COMMIT)
  })

  it('gives one key for case and separator variants', () => {
    expect(new Set(['P:\\proj\\alpha', 'p:/PROJ/Alpha/', 'p:\\proj\\alpha\\.']).size).toBe(3)
    expect(new Set(['P:\\proj\\alpha', 'p:/PROJ/Alpha/', 'p:\\proj\\alpha\\.'].map(projectKey))).toEqual(new Set([KEY]))
  })
})

describe('insideProject', () => {
  it.each<[string, string, boolean]>([
    [KEY, 'p:\\proj\\alpha', true],
    [KEY, 'P:\\Proj\\Alpha\\sub\\deep', true],
    [KEY, 'p:/proj/alpha/', true],
    [KEY, 'p:\\proj\\alpha2', false],
    [KEY, 'p:\\proj\\alpha2\\sub', false],
    [KEY, 'p:\\proj', false],
    [KEY, 'p:\\proj\\alpha\\..\\other', false],
    [KEY, 'sub', false],
    ['p:\\', 'p:\\proj', true],
    ['\\\\server\\share', '\\\\server\\share\\x', true],
    ['\\\\server\\share', '\\\\server\\share2', false],
    ['P:\\proj\\alpha', 'p:\\proj\\alpha', false],
    ['p:\\proj\\alpha\\', 'p:\\proj\\alpha', false],
  ])('%j holds %j: %s', (key, path, inside) => {
    expect(insideProject(key, path)).toBe(inside)
  })
})

describe('ruleCovers', () => {
  const cases: [string, string, string, RuleCoverage][] = [
    ['the owner case: same rule', 'Bash(git commit *)', 'Bash(git commit *)', 'all'],
    ['the owner case: narrower inner', 'Bash(git commit *)', 'Bash(git commit -m *)', 'all'],
    ['the owner case: broader inner', 'Bash(git commit *)', 'Bash(git *)', 'some'],
    ['the owner case: unrelated exact inner', 'Bash(git commit *)', 'Bash(git status)', 'none'],
    ['`:*` is the same as ` *`', 'Bash(git commit:*)', 'Bash(git commit *)', 'all'],
    ['`:*` inner against ` *` outer', 'Bash(git commit *)', 'Bash(git commit -m:*)', 'all'],
    ['`:*` both sides, broader inner', 'Bash(git commit:*)', 'Bash(git:*)', 'some'],
    ['the bare command is in `p *`', 'Bash(git commit *)', 'Bash(git commit)', 'all'],
    ['an exact outer inside a broader inner', 'Bash(git commit)', 'Bash(git commit *)', 'some'],
    ['an exact outer against another exact', 'Bash(git commit)', 'Bash(git status)', 'none'],
    ['the same exact rule', 'Bash(git status)', 'Bash(git status)', 'all'],
    ['an exact outer inside `p*`', 'Bash(lsof)', 'Bash(ls*)', 'some'],
    ['an exact outer outside `p*`', 'Bash(git status)', 'Bash(ls*)', 'none'],
    ['`p*` covers a longer program name', 'Bash(ls*)', 'Bash(lsof)', 'all'],
    ['`p *` does not cover a longer program name', 'Bash(ls *)', 'Bash(lsof)', 'none'],
    ['`p *` against `p*` overlaps', 'Bash(ls *)', 'Bash(ls*)', 'some'],
    ['`p*` covers `p *`', 'Bash(ls*)', 'Bash(ls *)', 'all'],
    ['`p*` covers a longer `p*`', 'Bash(ls*)', 'Bash(lso*)', 'all'],
    ['a longer `p*` inside `p*`', 'Bash(lso*)', 'Bash(ls*)', 'some'],
    ['disjoint `p*` rules', 'Bash(ls*)', 'Bash(cat*)', 'none'],
    ['`p*` against a word prefix inside it', 'Bash(git c*)', 'Bash(git *)', 'some'],
    ['a broad `p *` against a longer `p*`', 'Bash(git *)', 'Bash(git commit*)', 'all'],
    ['`p *` against a `p*` of the same program', 'Bash(git *)', 'Bash(git*)', 'some'],
    ['the bare tool covers a rule of that tool', 'Bash', 'Bash(git commit *)', 'all'],
    ['`Bash(*)` covers a rule of that tool', 'Bash(*)', 'Bash(git commit *)', 'all'],
    ['the bare tool covers the bare tool', 'Bash', 'Bash(*)', 'all'],
    ['a narrow outer against the bare tool', 'Bash(git commit *)', 'Bash', 'some'],
    ['a narrow outer against `Bash(*)`', 'Bash(git commit *)', 'Bash(*)', 'some'],
    ['a rule with an inner wildcard as outer', 'Bash(git * main)', 'Bash(git push main)', 'unknown'],
    ['a rule with an inner wildcard as inner', 'Bash(git *)', 'Bash(git * main)', 'unknown'],
    ['content of only wildcard characters', 'Bash(:*)', 'Bash(git *)', 'unknown'],
    ['quoted content is compared literally', 'Bash(git commit *)', 'Bash(git commit -m "fix")', 'all'],
    ['different tools', 'Bash(git commit *)', 'PowerShell(git commit *)', 'none'],
    ['a command tool against Read', 'Bash', 'Read(./src/**)', 'none'],
    ['PowerShell is case-insensitive', 'PowerShell(Get-ChildItem *)', 'PowerShell(get-childitem -Recurse *)', 'all'],
    ['PowerShell exact is case-insensitive', 'PowerShell(get-date)', 'PowerShell(Get-Date)', 'all'],
    ['PowerShell broader inner', 'PowerShell(Get-Item *)', 'PowerShell(get-*)', 'some'],
    ['Bash is case-sensitive', 'Bash(Git commit *)', 'Bash(git commit *)', 'none'],
    ['the whole server covers a tool', 'mcp__s', 'mcp__s__t', 'all'],
    ['`mcp__s__*` covers a tool', 'mcp__s__*', 'mcp__s__t', 'all'],
    ['the server form covers the other server form', 'mcp__s', 'mcp__s__*', 'all'],
    ['`mcp__s__*` covers the server form', 'mcp__s__*', 'mcp__s', 'all'],
    ['a tool covers the same tool', 'mcp__s__t', 'mcp__s__t', 'all'],
    ['a tool inside the server form', 'mcp__s__t', 'mcp__s', 'some'],
    ['a tool inside `mcp__s__*`', 'mcp__s__t', 'mcp__s__*', 'some'],
    ['another tool of the server', 'mcp__s__t', 'mcp__s__u', 'none'],
    ['another server', 'mcp__s', 'mcp__z__t', 'none'],
    ['a parenthesised MCP rule matches nothing: as outer', 'mcp__s(x)', 'mcp__s__t', 'none'],
    ['a parenthesised MCP rule matches nothing: as inner', 'mcp__s', 'mcp__s__t(x)', 'none'],
    ['an MCP rule against a command rule', 'mcp__s', 'Bash(ls)', 'none'],
    ['an MCP rule with a bad tool part', 'mcp__s', 'mcp__s__t*', 'unknown'],
    ['`domain:*` covers a host', 'WebFetch(domain:*)', 'WebFetch(domain:example.test)', 'all'],
    ['`domain:*` covers a subdomain rule', 'WebFetch(domain:*)', 'WebFetch(domain:*.example.test)', 'all'],
    ['the bare tool covers a host', 'WebFetch', 'WebFetch(domain:example.test)', 'all'],
    ['a host against `domain:*`', 'WebFetch(domain:example.test)', 'WebFetch(domain:*)', 'some'],
    ['a host against the bare tool', 'WebFetch(domain:example.test)', 'WebFetch', 'some'],
    ['`*.h` covers `x.h`', 'WebFetch(domain:*.example.test)', 'WebFetch(domain:docs.example.test)', 'all'],
    ['`*.h` covers `*.x.h`', 'WebFetch(domain:*.example.test)', 'WebFetch(domain:*.docs.example.test)', 'all'],
    ['`*.h` covers itself', 'WebFetch(domain:*.example.test)', 'WebFetch(domain:*.example.test)', 'all'],
    ['`*.h` does not cover `h`', 'WebFetch(domain:*.example.test)', 'WebFetch(domain:example.test)', 'none'],
    ['`*.h` against an unrelated host', 'WebFetch(domain:*.example.test)', 'WebFetch(domain:other.test)', 'none'],
    ['`x.h` against `*.h`', 'WebFetch(domain:docs.example.test)', 'WebFetch(domain:*.example.test)', 'some'],
    ['`*.x.h` against `*.h`', 'WebFetch(domain:*.docs.example.test)', 'WebFetch(domain:*.example.test)', 'some'],
    ['`h` against `*.h`', 'WebFetch(domain:example.test)', 'WebFetch(domain:*.example.test)', 'none'],
    ['a host against another host', 'WebFetch(domain:example.test)', 'WebFetch(domain:other.test)', 'none'],
    ['a host against itself in other case', 'WebFetch(domain:Example.TEST)', 'WebFetch(domain:example.test)', 'all'],
    ['`*.h` in other case', 'WebFetch(domain:*.EXAMPLE.test)', 'WebFetch(domain:Docs.example.test)', 'all'],
    ['a sibling label is no subdomain', 'WebFetch(domain:*.ample.test)', 'WebFetch(domain:example.test)', 'none'],
    ['WebFetch content without the domain form', 'WebFetch(domain:example.test)', 'WebFetch(https://example.test)', 'unknown'],
    ['an inner wildcard in a host', 'WebFetch(domain:a*.test)', 'WebFetch(domain:example.test)', 'unknown'],
    ['other tools: identical text', 'Read(./src/**)', 'Read(./src/**)', 'all'],
    ['other tools: different content', 'Read(./src/**)', 'Read(./src/a.ts)', 'unknown'],
    ['other tools: the bare tool covers', 'Edit', 'Edit(./src/**)', 'all'],
    ['other tools: a narrow outer against the bare tool', 'Edit(./src/**)', 'Edit', 'unknown'],
    ['other tools: different tools', 'Read(./src/**)', 'Edit(./src/**)', 'none'],
    ['an empty rule', '', 'Bash', 'unknown'],
    ['an unparsable outer', 'Bash(', 'Bash', 'unknown'],
    ['an unparsable inner', 'Bash', 'Bash()', 'unknown'],
    ['two rules in one text', 'Bash\nRead', 'Bash', 'unknown'],
    ['blanks around a rule', ' Bash', 'Bash', 'unknown'],
    ['unparsable beats different tools', 'Read', 'Bash(', 'unknown'],
  ]
  it.each(cases)('%s: %s over %s is %s', (_name, outer, inner, coverage) => {
    expect(ruleCovers(outer, inner)).toBe(coverage)
  })
})

describe('settingsRuleTool', () => {
  it('gives the tool of a rule in formatRule form', () => {
    expect(settingsRuleTool('Read')).toBe('Read')
    expect(settingsRuleTool('Bash(curl -u demo:invented https://example.test *)')).toBe('Bash')
    expect(settingsRuleTool('Bash(*)')).toBe('Bash')
    expect(settingsRuleTool('WebFetch(domain:example.test)')).toBe('WebFetch')
  })

  it('reads every MCP form and names it by its whole text', () => {
    for (const rule of ['mcp__demo', 'mcp__demo__*', 'mcp__demo__run', 'mcp__demo-x__run_it']) {
      expect(settingsRuleTool(rule)).toBe(rule)
    }
  })

  it('refuses an MCP rule with parentheses, which Claude Code skips', () => {
    expect(settingsRuleTool('mcp__demo(x)')).toBeUndefined()
    expect(settingsRuleTool('mcp__demo__run(x)')).toBeUndefined()
  })

  it('refuses a text that is not one rule as written', () => {
    for (const text of ['', 'Bash()', 'Bash(a) ', ' Read', 'Bash(ls', 'two words', 'Read\nWrite', 'Bash(a\rb)', 'mcp__', 'mcp__demo__', 'mcp__demo__run*', 'mcp__demo ']) {
      expect(settingsRuleTool(text)).toBeUndefined()
    }
  })
})
