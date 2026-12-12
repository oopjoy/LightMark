import {
  autocompletion,
  acceptCompletion,
  closeCompletion,
  completionStatus,
  pickedCompletion,
  startCompletion,
  type Completion,
  CompletionContext,
  type CompletionResult
} from '@codemirror/autocomplete'
import { Prec, StateEffect, StateField, Transaction, type Extension } from '@codemirror/state'
import { keymap, type EditorView } from '@codemirror/view'
import { isInsideMath } from './markdown/math-context'
import { isMathEscaped } from './markdown/math-delimiters'
import commands from './katex-commands.json'

type Field = { from: number; to: number }
type Steps = { fields: Field[]; index: number }
const setSteps = StateEffect.define<Steps | null>()
// Positions live in CodeMirror state, never in the Markdown string.
const steps = StateField.define<Steps | null>({
  create: () => null,
  update(prev, tr) {
    for (const e of tr.effects) if (e.is(setSteps)) return e.value
    if (!prev || tr.isUserEvent('undo') || tr.isUserEvent('redo')) return null
    const fields = tr.docChanged
      ? prev.fields.map((f) => ({
          from: tr.changes.mapPos(f.from, -1),
          to: tr.changes.mapPos(f.to, 1)
        }))
      : prev.fields
    const sel = tr.newSelection.main,
      current = fields[prev.index]
    if (sel.from < current.from || sel.to > current.to) return null
    return { fields, index: prev.index }
  }
})

function move(view: EditorView, by: number): boolean {
  const current = view.state.field(steps)
  if (!current) return false
  const index = current.index + by
  const target = current.fields[index]
  if (!target) return false
  view.dispatch({
    selection: { anchor: target.from, head: target.to },
    scrollIntoView: true,
    effects: setSteps.of(index === current.fields.length - 1 ? null : { fields: current.fields, index })
  })
  return true
}

export function expandTemplate(input: string, offset = 0) {
  const fields: Field[] = []
  let text = ''
  for (const [i, part] of input.split('◊').entries()) {
    if (i) fields.push({ from: text.length + offset, to: text.length + offset })
    text += part
  }
  if (fields.length && fields.at(-1)!.to !== text.length + offset)
    fields.push({ from: text.length + offset, to: text.length + offset })
  return { text, fields }
}

export function insertTemplate(
  view: EditorView,
  template: string,
  from: number,
  to: number,
  completion?: Completion
) {
  const { text, fields } = expandTemplate(template, from)
  const changes = view.state.changes({ from, to, insert: text })
  const outer = view.state.field(steps)
  const target = fields[0]?.from ?? from + text.length
  if (outer && fields.length) {
    // Nested commands finish at the previous command's next argument.
    const rest = outer.fields.slice(outer.index + 1).map((f) => ({
      from: changes.mapPos(f.from, 1),
      to: changes.mapPos(f.to, 1)
    }))
    fields.push(...rest)
  }
  view.dispatch({
    changes,
    selection: { anchor: target },
    scrollIntoView: true,
    annotations: [
      Transaction.userEvent.of('input.complete'),
      ...(completion ? [pickedCompletion.of(completion)] : [])
    ],
    effects: fields.length > 1 ? setSteps.of({ fields, index: 0 }) : []
  })
}

const formulas: Record<string, string> = {
  frac: '分数',
  dfrac: '展示分数',
  tfrac: '行内分数',
  sqrt: '平方根',
  sum: '求和',
  int: '积分',
  prod: '连乘',
  lim: '极限',
  infty: '无穷',
  nabla: '梯度',
  partial: '偏导',
  cdot: '点乘',
  times: '叉乘',
  alpha: 'α',
  beta: 'β',
  gamma: 'γ',
  psi: 'ψ',
  phi: 'ϕ',
  lambda: 'λ',
  epsilon: 'ϵ',
  Omega: 'Ω',
  omega: 'ω',
  kappa: 'κ',
  mathbb: '黑板粗体',
  mathbf: '粗体',
  boldsymbol: '粗体符号',
  mathcal: '花体',
  operatorname: '算子',
  text: '文本',
  lVert: '左范数',
  rVert: '右范数',
  lvert: '左绝对值',
  rvert: '右绝对值',
  mid: '分隔符',
  leq: '≤',
  geq: '≥',
  in: '∈',
  rightarrow: '→',
  subseteq: '⊆',
  approx: '≈',
  forall: '∀',
  exists: '∃',
  min: '最小值',
  max: '最大值'
}
const templates: Record<string, [string, string]> = {
  norm: ['\\lVert ◊ \\rVert', '范数'],
  abs: ['\\lvert ◊ \\rvert', '绝对值'],
  inner: ['\\langle ◊, ◊ \\rangle', '内积'],
  pair: ['\\left(◊\\right)', '自适应括号'],
  argmin: ['\\operatorname*{arg\\,min}_{◊} ◊', '极小点'],
  argmax: ['\\operatorname*{arg\\,max}_{◊} ◊', '极大点'],
  pdv: ['\\frac{\\partial ◊}{\\partial ◊}', '偏导分式'],
  sum: ['\\sum_{◊}^{◊} ◊', '求和'],
  prod: ['\\prod_{◊}^{◊} ◊', '连乘'],
  int: ['\\int_{◊}^{◊} ◊\\,\\mathrm{d}◊', '定积分'],
  lim: ['\\lim_{◊\\to ◊} ◊', '极限'],
  left: ['\\left(◊\\right)', '成对括号'],
  right: ['\\right', '右定界符'],
  tag: ['\\tag{◊}', '公式编号'],
  color: ['\\color{◊}{◊}', '颜色'],
  textcolor: ['\\textcolor{◊}{◊}', '文字颜色']
}
const environments = [
  'aligned',
  'cases',
  'pmatrix',
  'bmatrix',
  'matrix',
  'vmatrix',
  'Vmatrix',
  'Bmatrix',
  'smallmatrix',
  'array',
  'gathered',
  'split',
  'align',
  'gather'
]
for (const env of environments) {
  const row =
    env.includes('matrix') || env === 'array' || env === 'cases'
      ? '◊ & ◊ \\\\\n◊ & ◊'
      : env.startsWith('gather')
        ? '◊ \\\\\n◊'
        : '◊ &= ◊ \\\\\n◊ &= ◊'
  const template =
    '\\begin{' + env + '}' + (env === 'array' ? '{cc}' : '') + '\n' + row + '\n\\end{' + env + '}'
  templates['begin{' + env + '}'] = [template, '配对环境']
  templates[env] = [template, '环境简写']
}
const popular = [
  'frac',
  'sqrt',
  'sum',
  'int',
  'norm',
  'abs',
  'inner',
  'pdv',
  'nabla',
  'partial',
  'alpha',
  'beta',
  'psi',
  'Omega',
  'kappa',
  'mathbb',
  'mathbf',
  'mathcal',
  'text',
  'lim',
  'infty',
  'cdot',
  'times',
  'lVert',
  'rVert',
  'lvert',
  'rvert',
  'mid',
  'begin{aligned}',
  'begin{cases}',
  'begin{pmatrix}',
  'begin{bmatrix}',
  'begin{matrix}'
]
const vocabulary: Record<string, number> = { ...commands }
const names = [...new Set([...popular, ...Object.keys(templates), ...Object.keys(vocabulary)])]
export const mathOptions: Completion[] = names.map((name) => {
  const label = '\\' + name
  const template = templates[name]?.[0] ?? label + '{◊}'.repeat(vocabulary[name] ?? 0)
  const detail =
    templates[name]?.[1] ?? formulas[name] ?? (vocabulary[name] ? vocabulary[name] + ' 个参数' : '')
  return { label, detail, apply: (view, c, from, to) => insertTemplate(view, template, from, to, c) }
})

export function mathCompletions(context: CompletionContext): CompletionResult | null {
  const match = context.matchBefore(/\\(?:begin\{[a-zA-Z]*|[a-zA-Z]*)$/)
  if (!context.explicit && !match) return null
  const doc = context.state.doc.toString()
  const from = match?.from ?? context.pos
  if ((match && isMathEscaped(doc, from)) || !isInsideMath(doc, context.pos)) return null
  const raw = match?.text ?? ''
  const prefix = raw.toLowerCase()
  const rank = (s: string) => (s === raw ? 0 : s.startsWith(raw) ? 1 : 2)
  const options = mathOptions
    .filter((c) => c.label.toLowerCase().startsWith(prefix))
    .sort((a, b) => rank(a.label) - rank(b.label))
  return options.length ? { from, options, filter: false } : null
}

// The popup appears asynchronously. Fast Tab immediately after typing a prefix
// must not turn into an indent while the first suggestions are being computed.
function tab(view: EditorView): boolean {
  if (completionStatus(view.state) === 'active' && acceptCompletion(view)) return true
  const head = view.state.selection.main.head
  const typed = view.state.sliceDoc(Math.max(0, head - 36), head)
  if (/\\(?:[a-zA-Z]+|begin\{[a-zA-Z]*)$/.test(typed) && view.state.selection.main.empty) {
    const list = mathCompletions(new CompletionContext(view.state, head, false))
    const best = list?.options[0]
    // A completed symbol such as \\alpha has no arguments. Do not reinsert it on every Tab.
    if (
      list &&
      best &&
      best.label === view.state.sliceDoc(list.from, head) &&
      !templates[best.label.slice(1)] &&
      !vocabulary[best.label.slice(1)]
    )
      return move(view, 1)
    if (list && best && typeof best.apply === 'function') {
      closeCompletion(view)
      best.apply(view, best, list.from, head)
      return true
    }
  }
  return move(view, 1)
}

export function mathAutocompleteExtension(): Extension {
  return [
    steps,
    autocompletion({
      override: [mathCompletions],
      activateOnTyping: true,
      activateOnTypingDelay: 40,
      maxRenderedOptions: 35,
      icons: false,
      interactionDelay: 0
    }),
    Prec.highest(
      keymap.of([
        { key: 'Tab', run: tab, shift: (v) => move(v, -1) },
        {
          key: 'Escape',
          run: (v) => {
            if (completionStatus(v.state)) return closeCompletion(v)
            if (!v.state.field(steps)) return false
            v.dispatch({ effects: setSteps.of(null) })
            return true
          }
        },
        { key: 'Ctrl-Space', run: startCompletion }
      ])
    )
  ]
}
