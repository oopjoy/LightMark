// Build the completion vocabulary from this project's installed KaTeX, never from another editor.
import { createRequire } from 'node:module'
import { readFileSync, writeFileSync } from 'node:fs'
import katex from 'katex'

const require = createRequire(import.meta.url)
const dist = readFileSync(require.resolve('katex'), 'utf8')
const names = new Set([...dist.matchAll(/["']\\\\([a-zA-Z]+)["']/g)].map((m) => m[1]))
const blocked =
  /^(?:html|href|url|include|def|gdef|edef|xdef|let|futurelet|providecommand|newcommand|renewcommand|global|show|message|errmessage|verb|catcode|relax|expandafter|noexpand|color$|tag|raisebox|rule|hskip|kern|mkern|mskip|char|textcolor|enclose|begin|end|left$|right$|middle|limits|nolimits|label|require|displaylimits|lower$|raise$|unicode|cr$|newline$)/
const entries = {}
for (const name of [...names].sort()) {
  if (blocked.test(name) || ['origof', 'imageof'].includes(name)) continue
  for (const n of [0, 1, 2, 3]) {
    try {
      const tex = '\\' + name + '{x}'.repeat(n)
      const rendered = katex.renderToString(tex, {
        strict: 'ignore',
        throwOnError: true,
        trust: false,
        displayMode: true,
        output: 'html'
      })
      if (!rendered.includes('color:#cc0000') && !rendered.includes('katex-error')) entries[name] = n
      break
    } catch {
      /* Try the next arity. */
    }
  }
}
writeFileSync(
  new URL('../src/katex-commands.json', import.meta.url),
  JSON.stringify(entries, null, 2) + '\n'
)
console.log('KaTeX', katex.version, 'validated commands', Object.keys(entries).length)
