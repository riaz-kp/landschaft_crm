/** Distinct slice colours, in order; they repeat past the last. */
export const SLICE_COLOURS = ['#3f7a4f', '#2563eb', '#d97706', '#7c3aed', '#b4673f', '#0d9488', '#db2777', '#57534e', '#65a30d', '#0891b2']

export interface Slice {
  label: string
  value: number
  colour?: string
}

/**
 * A donut chart with its legend: each slice's share of the whole, drawn in
 * plain SVG. Slices of zero are left out; with nothing to show it says so.
 */
export function PieChart({
  slices, centre, centreSub, empty = 'Nothing in this period.', size = 160, format = (v) => String(v),
}: {
  slices: Slice[]
  /** The figure in the hole, e.g. the total. */
  centre?: string
  centreSub?: string
  empty?: string
  size?: number
  format?: (value: number) => string
}) {
  const shown = slices.filter((s) => s.value > 0).map((s, i) => ({ ...s, colour: s.colour ?? SLICE_COLOURS[i % SLICE_COLOURS.length] }))
  const total = shown.reduce((sum, s) => sum + s.value, 0)
  if (total === 0) {
    return <p className="flex h-40 items-center justify-center rounded-xl border border-dashed border-stone-200 text-center text-xs text-stone-400">{empty}</p>
  }

  const r = 42
  const c = 2 * Math.PI * r
  let offset = 0
  return (
    <div className="flex flex-col items-center gap-4 sm:flex-row sm:items-start">
      <div className="relative shrink-0" style={{ width: size, height: size }}>
        <svg viewBox="0 0 100 100" className="h-full w-full -rotate-90" role="img" aria-label={shown.map((s) => `${s.label} ${Math.round((s.value / total) * 100)}%`).join(', ')}>
          <circle cx="50" cy="50" r={r} fill="none" stroke="#f5f5f4" strokeWidth="14" />
          {shown.map((s) => {
            const length = (s.value / total) * c
            const dash = (
              <circle
                key={s.label} cx="50" cy="50" r={r} fill="none" stroke={s.colour} strokeWidth="14"
                strokeDasharray={`${Math.max(0, length - (shown.length > 1 ? 0.6 : 0))} ${c}`} strokeDashoffset={-offset}
              >
                <title>{`${s.label}: ${format(s.value)} (${Math.round((s.value / total) * 100)}%)`}</title>
              </circle>
            )
            offset += length
            return dash
          })}
        </svg>
        {centre && (
          <div className="pointer-events-none absolute inset-0 flex flex-col items-center justify-center">
            <span className="text-xl font-bold tabular-nums text-stone-900">{centre}</span>
            {centreSub && <span className="text-[11px] text-stone-500">{centreSub}</span>}
          </div>
        )}
      </div>
      <ul className="min-w-0 flex-1 space-y-1.5 text-sm">
        {shown.map((s) => (
          <li key={s.label} className="flex items-center gap-2">
            <span className="h-2.5 w-2.5 shrink-0 rounded-sm" style={{ background: s.colour }} />
            <span className="min-w-0 flex-1 truncate text-stone-700">{s.label}</span>
            <span className="shrink-0 tabular-nums text-stone-500">{format(s.value)}</span>
            <span className="w-10 shrink-0 text-right text-xs tabular-nums text-stone-400">{Math.round((s.value / total) * 100)}%</span>
          </li>
        ))}
      </ul>
    </div>
  )
}
