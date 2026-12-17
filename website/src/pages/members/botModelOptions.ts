type Row = { model_name: string; display_name?: string }

export function botModelOptions(rows: Row[], backend: string) {
  const labels = new Map<string, string>()
  const groups = new Map<string, Map<string, string>>()
  const split = (id: string) => {
    const match = backend === 'codex' && /^([^\[\]]+)\[([^\[\]]+)\]$/.exec(id)
    return match && !/^\d+[mk]?$/i.test(match[2]) ? { base: match[1], level: match[2] } : { base: id, level: '' }
  }
  for (const { model_name: id, display_name: display } of rows) {
    if (!id || id === 'auto') continue
    const { base, level } = split(id)
    const options = groups.get(base) ?? new Map<string, string>()
    options.set(level, id)
    groups.set(base, options)
    const suffix = ' (' + level + ')'
    const label = display && display !== id ? display : base
    const title = level && label.endsWith(suffix) ? label.slice(0, -suffix.length) : label
    labels.set(id, title)
    if (!labels.has(base)) labels.set(base, title)
  }
  const choices = (pin: string, effort: string) => {
    const { base, level } = split(pin)
    const ids = Array.from(groups, ([name, options]) =>
      name === base ? pin : options.get(effort || level) ?? options.get('') ?? options.get('medium') ?? [...options.values()][0])
    const variants = groups.get(base)
    const levels = variants && [...variants.keys()].some(Boolean) ? variants : undefined
    return { ids, levels, level }
  }
  return { choices, isPair: (id: string) => !!split(id).level, label: (id: string) => labels.get(id) || id }
}
