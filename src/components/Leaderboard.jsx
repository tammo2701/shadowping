import { useCallback, useEffect, useState } from 'react'
import { supabase } from '../lib/supabase'
import { useTranslation } from '../lib/i18n'

const METRICS = ['allround', 'wins', 'catches', 'games']

export default function Leaderboard({ onBack }) {
  const { t } = useTranslation()
  const [metric, setMetric] = useState('wins')
  const [rows, setRows] = useState([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState(false)

  const load = useCallback(async () => {
    setLoading(true)
    setError(false)
    const { data, error: requestError } = await supabase.rpc('get_public_leaderboard', {
      p_metric: metric,
      p_limit: 50,
    })
    if (requestError) {
      setError(true)
      setRows([])
    } else {
      setRows(data || [])
    }
    setLoading(false)
  }, [metric])

  useEffect(() => { load() }, [load])

  return (
    <div className="min-h-screen anim-view" style={{ background: 'var(--md-background)' }}>
      <div className="m3-top-bar">
        <button onClick={onBack} aria-label={t('dash.leaderboard.back')}
          className="w-10 h-10 flex items-center justify-center rounded-full hover-tint transition-colors">
          <svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="var(--md-on-surface)" strokeWidth="2">
            <path strokeLinecap="round" strokeLinejoin="round" d="M15 19l-7-7 7-7" />
          </svg>
        </button>
        <h1 className="flex-1 text-center m3-title-large" style={{ color: 'var(--md-on-surface)' }}>
          {t('dash.leaderboard.title')}
        </h1>
        <div className="w-10" />
      </div>

      <div className="px-4 py-5 space-y-4 max-w-lg mx-auto">
        <p className="m3-body-medium" style={{ color: 'var(--md-on-surface-variant)' }}>
          {t('dash.leaderboard.subtitle')}
        </p>

        <div role="group" aria-label={t('dash.leaderboard.sort')} className="grid grid-cols-2 sm:grid-cols-4 gap-2 rounded-2xl p-1"
          style={{ background: 'var(--md-surface-container)' }}>
          {METRICS.map(option => <button key={option} type="button" aria-pressed={metric === option}
            onClick={() => setMetric(option)}
            className="min-h-11 rounded-xl px-2 text-sm font-semibold transition-colors"
            style={{ background: metric === option ? 'var(--md-primary)' : 'transparent', color: metric === option ? 'var(--md-on-primary)' : 'var(--md-on-surface-variant)' }}>
            {t(`dash.leaderboard.${option}`)}
          </button>)}
        </div>

        <div className="rounded-2xl px-4 py-3 text-sm" role="note"
          style={{ background: 'var(--md-secondary-container)', color: 'var(--md-on-secondary-container)' }}>
          {t('dash.leaderboard.estimate')}
        </div>
        {metric === 'allround' && <p className="px-1 text-xs" style={{ color: 'var(--md-on-surface-variant)' }}>
          {t('dash.leaderboard.allround.note')}
        </p>}

        {loading ? <p role="status" className="py-8 text-center m3-body-medium" style={{ color: 'var(--md-on-surface-variant)' }}>
          {t('dash.leaderboard.loading')}
        </p> : error ? <div className="rounded-[24px] p-5 text-center space-y-3"
          style={{ background: 'var(--md-surface-container-low)' }}>
          <p className="m3-body-medium" style={{ color: 'var(--md-on-surface-variant)' }}>{t('dash.leaderboard.error')}</p>
          <button type="button" onClick={load} className="m3-btn m3-btn-tonal min-h-11 px-4 text-sm">
            {t('dash.leaderboard.retry')}
          </button>
        </div> : rows.length === 0 ? <p className="rounded-[24px] border border-dashed px-4 py-6 text-center m3-body-medium"
          style={{ borderColor: 'var(--md-outline-variant)', color: 'var(--md-on-surface-variant)' }}>
          {t('dash.leaderboard.empty')}
        </p> : <ol className="space-y-2" aria-label={t('dash.leaderboard.title')}>
          {rows.map(row => <li key={`${row.rank}-${row.username}`} className="flex items-center gap-3 rounded-[24px] p-3"
            style={{ background: row.rank <= 3 ? 'var(--md-primary-container)' : 'var(--md-surface-container-low)' }}>
            <span className="flex h-11 w-11 flex-shrink-0 items-center justify-center rounded-full text-sm font-bold tabular-nums"
              style={{ background: row.rank <= 3 ? 'var(--md-primary)' : 'var(--md-surface-container)', color: row.rank <= 3 ? 'var(--md-on-primary)' : 'var(--md-on-surface-variant)' }}>
              {row.rank}
            </span>
            <div className="min-w-0 flex-1">
              <p className="truncate text-sm font-semibold" style={{ color: 'var(--md-on-surface)' }}>
                {row.display_name || row.username || t('dash.default.name')}
              </p>
              {row.username && <p className="truncate text-xs" style={{ color: 'var(--md-on-surface-variant)' }}>@{row.username}</p>}
              <p className="mt-1 text-xs" style={{ color: 'var(--md-on-surface-variant)' }}>
                {t('dash.stats.games')}: {row.games} · {t('dash.stats.wins')}: {row.wins} · {t('dash.stats.catches')}: {row.catches}
              </p>
            </div>
            <strong className="m3-title-medium flex-shrink-0 tabular-nums" style={{ color: 'var(--md-on-surface)' }}>
              {metric === 'allround' ? row.allround_score : row[metric]}
            </strong>
          </li>)}
        </ol>}
      </div>
    </div>
  )
}
