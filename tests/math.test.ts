import { normalizeConfig } from '../src/appearance'
import { DEFAULT_ACCENT, displayAccent } from '../src/accent'
import test from 'node:test'
import assert from 'node:assert/strict'
import { CompletionContext } from '@codemirror/autocomplete'
import { EditorState } from '@codemirror/state'
import { mathCompletions, mathOptions, expandTemplate } from '../src/math-complete'
import { collectMathErrors } from '../src/markdown/math-errors'
import { Queue } from '../src/files'
function choices(doc: string) {
  const at = doc.indexOf('@')
  return (
    mathCompletions(
      new CompletionContext(EditorState.create({ doc: doc.replace('@', '') }), at, false)
    )?.options.map((o) => o.label) ?? []
  )
}
test('real command coverage and math contexts', () => {
  assert.ok(mathOptions.length >= 880)
  for (const name of [
    'frac',
    'lVert',
    'rVert',
    'lvert',
    'rvert',
    'mid',
    'norm',
    'inner',
    'pdv',
    'begin{aligned}',
    'begin{pmatrix}'
  ]) {
    assert.ok(choices('$\\@' + '$').includes('\\' + name), name)
  }
  for (const code of ['$\\fra@$', '$$\n\\fra@\n$$', '\\(\\fra@\\)', '\\[\n\\fra@\n\\]']) {
    assert.equal(choices(code)[0], '\\frac', code)
  }
  for (const s of [
    'code \\fra@',
    '\u0060$\\fra@$\u0060',
    '~~~tex\n$\\fra@$\n~~~',
    '$x$ \\fra@',
    '$a\\\\@b$',
    '\\$\\fra@'
  ])
    assert.deepEqual(choices(s), [], s)
  assert.equal(choices('$\\lVert@$')[0], '\\lVert')
})
test('template slots are positions, not literal text', () => {
  assert.deepEqual(expandTemplate('\\frac{◊}{◊}', 1), {
    text: '\\frac{}{}',
    fields: [
      { from: 7, to: 7 },
      { from: 9, to: 9 },
      { from: 10, to: 10 }
    ]
  })
})
test('math diagnostics keep source line and skip code', () => {
  const doc = [
    '# Note',
    '',
    '| $x$ | $|u|$ |',
    '|---|---|',
    '| $\\|x\\|$ | $P(A | B)$ |',
    '',
    '~~~',
    ' $\\wrong$',
    '~~~',
    '\\[x+y\\]',
    '$\\badcommand{x}$'
  ].join('\n')
  assert.deepEqual(
    collectMathErrors(doc).map((x) => x.line),
    [11]
  )
})
test('queued snapshot cannot overtake save or discard, errors do not poison queue', async () => {
  const q = new Queue(),
    trace: string[] = []
  const first = q.run(async () => {
    await new Promise((r) => setTimeout(r, 25))
    trace.push('write')
  })
  const fail = q.run(async () => {
    throw new Error('simulated')
  })
  const clear = q.run(async () => {
    trace.push('clear')
  })
  await Promise.all([first, assert.rejects(fail), clear])
  assert.deepEqual(trace, ['write', 'clear'])
})

test('previous preferences acquire the new blue accent and keep user choices', () => {
  assert.equal(normalizeConfig({}).showOutline, false)
  const legacy = normalizeConfig({ theme: 'dark', showOutline: false, editorFontSize: 18 })
  assert.equal(legacy.accentColor, DEFAULT_ACCENT)
  assert.equal(legacy.theme, 'dark')
  assert.equal(legacy.showOutline, false)
  assert.equal(legacy.editorFontSize, 18)
  assert.equal(normalizeConfig({ accentColor: 'invalid' }).accentColor, DEFAULT_ACCENT)
  assert.equal(normalizeConfig({ accentColor: 'AC182F' }).accentColor, '#ac182f')
  assert.notEqual(displayAccent('#ffffff', 'light'), '#ffffff')
  assert.notEqual(displayAccent('#000000', 'dark'), '#000000')
})
