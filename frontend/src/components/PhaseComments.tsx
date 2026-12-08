import { useState } from 'react'
import { api } from '../api/client'
import { useDb } from '../state/useDb'
import { useSession } from '../state/session'
import { formatDate, formatTime, today } from '../domain/format'
import type { Comment } from '../domain/types'
import { Avatar } from './ui'
import { Icon } from './Icon'

/** "Today, 05:40 PM", "08/12/2026, 11:20 AM". */
function when(at: string): string {
  const [date, time] = at.split('T')
  return `${date === today() ? 'Today' : formatDate(date)}${time ? `, ${formatTime(time.slice(0, 5))}` : ''}`
}

/**
 * Comments on a lead or a task, filed under the stage each was written in: a
 * lead's status (New, Contacted, Site Visit…) or a task's (To Do, In
 * Progress…). Opens on the current stage, where a new comment goes; the other
 * stages' comments are a click away, or all of them together. On a task they
 * are the daily updates.
 */
export function PhaseComments({
  subject, subjectId, phases, current, label, canWrite = true, placeholder,
}: {
  subject: Comment['subject']
  subjectId: string
  /** Every stage, in order. */
  phases: readonly string[]
  /** The stage it is at now: shown first, and where a new comment is filed. */
  current: string
  /** How a stage reads, e.g. a task status's label. */
  label?: (phase: string) => string
  canWrite?: boolean
  placeholder?: string
}) {
  const db = useDb()
  const { user } = useSession()
  const [shown, setShown] = useState<string>(current)
  // Follows the record when its stage moves on, unless another stage was picked.
  const [following, setFollowing] = useState(current)
  if (following !== current) {
    setFollowing(current)
    if (shown === following) setShown(current)
  }
  const [text, setText] = useState('')
  const [editing, setEditing] = useState<{ id: string; text: string } | null>(null)
  const name = (phase: string) => label?.(phase) ?? phase

  const all = db.comments
    .filter((c) => c.subject === subject && c.subjectId === subjectId)
    .sort((a, b) => a.at.localeCompare(b.at))
  const list = shown === 'all' ? all : all.filter((c) => c.phase === shown)
  const count = (phase: string) => all.filter((c) => c.phase === phase).length
  // A new comment goes under the stage being looked at, or the current one from "All".
  const filing = shown === 'all' ? current : shown

  const post = () => {
    if (!text.trim()) return
    api.comments.add({ subject, subjectId, phase: filing, text }, user.id)
    setText('')
  }

  return (
    <div>
      <div className="mb-3 flex flex-wrap gap-1.5" role="tablist" aria-label="Stage">
        {[...phases, 'all'].map((phase) => {
          const n = phase === 'all' ? all.length : count(phase)
          const active = shown === phase
          return (
            <button
              key={phase} type="button" role="tab" aria-selected={active} onClick={() => setShown(phase)}
              className={`flex items-center gap-1 rounded-full px-2.5 py-1 text-xs font-semibold transition ${
                active ? 'bg-stone-900 text-white' : 'bg-stone-100 text-stone-600 hover:bg-stone-200'
              }`}
            >
              {phase === 'all' ? 'All' : name(phase)}
              {phase === current && <span className={`h-1.5 w-1.5 rounded-full ${active ? 'bg-brand-300' : 'bg-brand-500'}`} title="Current stage" />}
              {n > 0 && <span className={`tabular-nums ${active ? 'text-stone-300' : 'text-stone-400'}`}>{n}</span>}
            </button>
          )
        })}
      </div>

      {list.length === 0 ? (
        <p className="rounded-xl border border-dashed border-stone-200 px-3 py-4 text-center text-xs text-stone-400">
          {shown === 'all' ? 'No comments yet.' : `No comments at ${name(shown)} yet.`}
        </p>
      ) : (
        <ul className="space-y-3">
          {list.map((c) => {
            const author = db.employees.find((e) => e.id === c.authorId)
            const mine = c.authorId === user.id
            return (
              <li key={c.id} className="flex gap-2.5">
                <Avatar name={author?.name ?? '?'} size="sm" src={author?.photo} />
                <div className="min-w-0 flex-1">
                  <p className="flex flex-wrap items-baseline gap-x-2 text-xs text-stone-500">
                    <span className="font-semibold text-stone-800">{author?.name ?? 'Someone'}</span>
                    <span>{when(c.at)}</span>
                    {shown === 'all' && <span className="rounded bg-stone-100 px-1.5 py-px text-[11px] font-medium text-stone-600">{name(c.phase)}</span>}
                    {c.editedAt && <span className="text-stone-400">edited</span>}
                  </p>
                  {editing?.id === c.id ? (
                    <div className="mt-1 space-y-1.5">
                      <textarea
                        rows={2} className="input text-sm" value={editing.text} autoFocus
                        onChange={(e) => setEditing({ id: c.id, text: e.target.value })}
                      />
                      <div className="flex justify-end gap-1.5">
                        <button type="button" onClick={() => setEditing(null)} className="btn-secondary py-1 text-xs">Cancel</button>
                        <button
                          type="button" disabled={!editing.text.trim()}
                          onClick={() => { api.comments.edit(c.id, editing.text); setEditing(null) }}
                          className="btn-primary py-1 text-xs"
                        >
                          Save
                        </button>
                      </div>
                    </div>
                  ) : (
                    <p className="mt-0.5 whitespace-pre-line rounded-xl rounded-tl-sm bg-stone-50 px-3 py-2 text-sm text-stone-800">{c.text}</p>
                  )}
                  {mine && editing?.id !== c.id && (
                    <div className="mt-1 flex gap-3 text-[11px] font-semibold text-stone-400">
                      <button type="button" onClick={() => setEditing({ id: c.id, text: c.text })} className="hover:text-brand-700">Edit</button>
                      <button type="button" onClick={() => api.comments.remove(c.id)} className="hover:text-red-600">Delete</button>
                    </div>
                  )}
                </div>
              </li>
            )
          })}
        </ul>
      )}

      {canWrite && (
        <div className="mt-3">
          <div className="flex items-end gap-2">
            <textarea
              rows={2} className="input min-w-0 flex-1 text-sm" value={text}
              placeholder={placeholder ?? `Add a comment at ${name(filing)}…`}
              onChange={(e) => setText(e.target.value)}
              onKeyDown={(e) => { if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) post() }}
              aria-label="New comment"
            />
            <button type="button" onClick={post} disabled={!text.trim()} className="btn-primary shrink-0 px-3" aria-label="Post comment" title="Post (Ctrl+Enter)">
              <Icon name="send" className="h-4 w-4" />
            </button>
          </div>
          <p className="mt-1 text-[11px] text-stone-400">Goes under <strong className="font-semibold text-stone-500">{name(filing)}</strong>.</p>
        </div>
      )}
    </div>
  )
}
