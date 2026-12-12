import katex from 'katex'
import { preprocessMath } from './math-preprocess'

function alphabet(from: string, to: string) {
  return new Map(Array.from(from, (c, i) => [c, Array.from(to)[i]]))
}
const upper = alphabet(
  '0123456789+-=()abcdefghijklmnopqrstuvwxyz',
  '⁰¹²³⁴⁵⁶⁷⁸⁹⁺⁻⁼⁽⁾ᵃᵇᶜᵈᵉᶠᵍʰⁱʲᵏˡᵐⁿᵒᵖ𐞥ʳˢᵗᵘᵛʷˣʸᶻ'
)
const lower = alphabet('0123456789+-=()aehijklmnoprstuvxβγρφχ', '₀₁₂₃₄₅₆₇₈₉₊₋₌₍₎ₐₑₕᵢⱼₖₗₘₙₒₚᵣₛₜᵤᵥₓᵦᵧᵨᵩᵪ')
const blackboard = alphabet('CNHPQRZ', 'ℂℕℍℙℚℝℤ')
function script(s: string, sup: boolean) {
  if (!s) return ''
  const lookup = sup ? upper : lower
  const result = Array.from(s.replaceAll('−', '-'), (c) => lookup.get(c))
  if (result.every(Boolean)) return result.join('')
  return (sup ? '^' : '_') + (Array.from(s).length === 1 ? s : '(' + s + ')')
}
const accents: Record<string, string> = {
  '^': '\u0302',
  '~': '\u0303',
  '→': '\u20d7',
  '¯': '\u0305',
  '‾': '\u0305',
  '˙': '\u0307',
  '¨': '\u0308'
}
function group(s: string) {
  return '(' + s + ')'
}

// Read the semantic order of KaTeX's MathML, never its visual stacking boxes.
export function unicodeMath(node: Element): string {
  const children = Array.from(node.children)
  const tag = node.localName
  if (['annotation', 'annotation-xml', 'mphantom'].includes(tag)) return ''
  if (tag === 'mspace') return ' '
  if (!children.length) {
    const text = (node.textContent || '')
      .replace(/[\u200b\u2061\u2062\u2063\ufeff]/g, '')
      .replace(/\u00a0/g, ' ')
    if (node.getAttribute('mathvariant') === 'double-struck') return blackboard.get(text) ?? text
    return text
  }
  const pieces = children.map(unicodeMath)
  const [a = '', b = '', c = ''] = pieces
  switch (tag) {
    case 'semantics':
      return a
    case 'msup':
    case 'mover':
      if (tag === 'mover' && accents[b])
        return Array.from(a).length === 1 ? (a + accents[b]).normalize('NFC') : group(a) + accents[b]
      return a + script(b, true)
    case 'msub':
    case 'munder':
      return a + script(b, false)
    case 'msubsup':
    case 'munderover':
      return a + script(b, false) + script(c, true)
    case 'mfrac': {
      const num = /[+=−/±-]/.test(a.slice(1)) ? group(a) : a
      const den = /^[\p{L}\p{N}][⁰¹²³⁴⁵⁶⁷⁸⁹₀-₉]*$/u.test(b) || /^\d+(\.\d+)?$/.test(b) ? b : group(b)
      return num + '/' + den
    }
    case 'msqrt': {
      const s = pieces.join('')
      return '√' + (Array.from(s).length > 1 ? group(s) : s)
    }
    case 'mroot':
      return script(b, true) + '√' + group(a)
    case 'mtable':
      return pieces.join('\n')
    case 'mtr':
      return pieces.join(node.parentElement?.getAttribute('columnspacing') === '0em' ? '' : '\t')
    default:
      return pieces.join('')
  }
}

export function formulaContent(raw: string, display: boolean): Element | null {
  const width = display || raw.startsWith('\\(') ? 2 : 1
  const tex = raw.slice(width, -width)
  try {
    const template = document.createElement('template')
    template.innerHTML = katex.renderToString(preprocessMath(tex, display), {
      output: 'mathml',
      displayMode: display,
      throwOnError: true,
      strict: 'ignore',
      trust: false
    })
    const math = template.content.querySelector('math')
    // Don't include a duplicate TeX annotation in rich-text applications.
    math?.querySelectorAll('annotation').forEach((el) => el.remove())
    return math
  } catch {
    return null
  }
}
