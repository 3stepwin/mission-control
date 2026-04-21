'use client'

import { useRouter } from 'next/navigation'
import { useTransition } from 'react'

interface Props {
  currentDate: string
}

export function DateJumpControl({ currentDate }: Props) {
  const router = useRouter()
  const [pending, startTransition] = useTransition()

  function go(date: string) {
    startTransition(() => {
      router.push(`/reports/daily?date=${encodeURIComponent(date)}`)
    })
  }

  function shift(days: number) {
    const [y, m, d] = currentDate.split('-').map(Number)
    const dt = new Date(y, m - 1, d)
    dt.setDate(dt.getDate() + days)
    const out = `${dt.getFullYear()}-${String(dt.getMonth() + 1).padStart(2, '0')}-${String(dt.getDate()).padStart(2, '0')}`
    go(out)
  }

  return (
    <div className="flex items-center gap-1.5">
      <button
        type="button"
        onClick={() => shift(-1)}
        disabled={pending}
        className="rounded border border-slate-700 bg-slate-900 px-2 py-1 text-xs font-semibold text-slate-300 hover:bg-slate-800 disabled:opacity-50"
        aria-label="Previous day"
      >
        &larr;
      </button>
      <input
        type="date"
        value={currentDate}
        onChange={(e) => {
          if (e.target.value) go(e.target.value)
        }}
        disabled={pending}
        className="rounded border border-slate-700 bg-slate-900 px-2 py-1 text-xs font-semibold text-slate-200 disabled:opacity-50"
      />
      <button
        type="button"
        onClick={() => shift(1)}
        disabled={pending}
        className="rounded border border-slate-700 bg-slate-900 px-2 py-1 text-xs font-semibold text-slate-300 hover:bg-slate-800 disabled:opacity-50"
        aria-label="Next day"
      >
        &rarr;
      </button>
    </div>
  )
}
