export const DEFAULT_ACCENT = '#255ed7'
export const SWATCHES = [
  [DEFAULT_ACCENT, '经典蓝'],
  ['#4f46e5', '靛蓝'],
  ['#873bc8', '紫罗兰'],
  ['#be185d', '玫红'],
  ['#b45309', '琥珀'],
  ['#475569', '石板灰']
] as const

export function parseAccent(input: unknown): string | null {
  if (typeof input !== 'string') return null
  const value = input.trim().toLowerCase()
  return /^#?[a-f0-9]{6}$/.test(value) ? '#' + value.replace(/^#/, '') : null
}

// Preserve the chosen hex in preferences. Only adjust how it appears against
// the current surface so near-white and near-black custom colors stay visible.
export function displayAccent(value: string, theme: 'light' | 'dark') {
  const hex = parseAccent(value) ?? DEFAULT_ACCENT
  const rgb = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16))
  const dark = theme === 'dark'
  for (let step = 0; step <= 100; step++) {
    const channels = rgb.map((c) => Math.round(c + ((Number(dark) * 255 - c) * step) / 100))
    const [r, g, b] = channels.map((c) => {
      const s = c / 255
      return s <= 0.04045 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4)
    })
    const l = 0.2126 * r + 0.7152 * g + 0.0722 * b
    if (dark ? l >= 0.34 : l <= 0.145)
      return '#' + channels.map((n) => n.toString(16).padStart(2, '0')).join('')
  }
  return hex
}

export function applyAccent(value: string, theme: 'light' | 'dark') {
  const style = document.documentElement.style
  style.setProperty('--accent', displayAccent(value, theme))
  style.setProperty('--brand-color', displayAccent(value, 'light'))
}
