'use client'

import { useRouter } from 'next/navigation'
import { useTransition } from 'react'

interface Props {
  currentWeekStart: string
}

function shiftYMD(date: string, days: number): string {
  const [y, m, d] = date.split('-').map(Number)
  const dt = new Date(y, m - 1, d)
  dt.setDate(dt.getDate() + days)
  return `${dt.getFullYear()}-${String(dt.getMonth() + 1).padStart(2, '0')}-${String(dt.getDate()).padStart(2, '0')}`
}

/** Snap a date to the Monday of its week (local tz). */
function snapToMonday(date: string): string {
  const [y, m, d] = date.split('-').map(Number)
  const dt = new Date(y, m - 1, d)
  const dow = dt.getDay()
  const diff = dow === 0 ? 6 : dow - 1
  dt.setDate(dt.getDate() - diff)
  return `${dt.getFullYear()}-${String(dt.getMonth() + 1).padStart(2, '0')}-${String(dt.getDate()).padStart(2, '0')}`
}

export function WeekJumpControl({ currentWeekStart }: Props) {
  const router = useRouter()
  const [pending, startTransition] = useTransition()

  function go(weekStart: string) {
    startTransition(() => {
      router.push(`/reports/weekly?week_start=${encodeURIComponent(weekStart)}`)
    })
  }

  return (
    <div className="flex items-center gap-1.5">
      <button
        type="button"
        onClick={() => go(shiftYMD(currentWeekStart, -7))}
        disabled={pending}
        className="rounded border border-slate-700 bg-slate-900 px-2 py-1 text-xs font-semibold text-slate-300 hover:bg-slate-800 disabled:opacity-50"
        aria-label="Previous week"
      >
        &larr; week
      </button>
      <input
        type="date"
        value={currentWeekStart}
        onChange={(e) => {
          if (e.target.value) go(snapToMonday(e.target.value))
        }}
        disabled={pending}
        className="rounded border border-slate-700 bg-slate-900 px-2 py-1 text-xs font-semibold text-slate-200 disabled:opacity-50"
      />
      <button
        type="button"
        onClick={() => go(shiftYMD(currentWeekStart, 7))}
        disabled={pending}
        className="rounded border border-slate-700 bg-slate-900 px-2 py-1 text-xs font-semibold text-slate-300 hover:bg-slate-800 disabled:opacity-50"
        aria-label="Next week"
      >
        week &rarr;
      </button>
    </div>
  )
}
