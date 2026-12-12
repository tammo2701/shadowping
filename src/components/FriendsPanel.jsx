import { useState } from 'react'
import { useTranslation } from '../lib/i18n'
import { useInbox } from '../context/InboxContext'

export function OnlineDot({ online, showLabel = false }) {
  const { t } = useTranslation()
  return (
    <span className="inline-flex items-center gap-1.5 flex-shrink-0">
      <span className="h-2.5 w-2.5 rounded-full"
        style={{ background: online ? '#2e9b61' : 'var(--md-outline-variant)' }} />
      {showLabel && <span className="text-xs" style={{ color: 'var(--md-on-surface-variant)' }}>
        {online ? t('lobby.online') : t('lobby.offline')}
      </span>}
    </span>
  )
}

function Avatar({ name, tone = 'primary' }) {
  const initial = (name || '?').trim().charAt(0).toLocaleUpperCase()
  return <span aria-hidden="true" className="flex h-11 w-11 flex-shrink-0 items-center justify-center rounded-full text-sm font-semibold"
    style={{ background: tone === 'secondary' ? 'var(--md-secondary-container)' : 'var(--md-primary-container)', color: tone === 'secondary' ? 'var(--md-on-secondary-container)' : 'var(--md-on-primary-container)' }}>
    {initial}
  </span>
}

export default function FriendsPanel({ onInvite, pick = false }) {
  const { t } = useTranslation()
  const f = useInbox()
  const [inviteBusy, setInviteBusy] = useState('')
  const [invited, setInvited] = useState(() => new Set())
  const searchResults = pick ? [] : f.results.filter(result => !f.knownUids.has(result.id))

  async function handleInvite(friend) {
    if (inviteBusy || invited.has(friend.id)) return
    setInviteBusy(friend.id)
    try {
      const result = await onInvite(friend)
      if (result?.ok) setInvited(previous => new Set(previous).add(friend.id))
      if (result?.text) f.flash(result.text, !result.ok)
    } catch (error) {
      f.flash(error.message, true)
    } finally {
      setInviteBusy('')
    }
  }

  return (
    <div className="space-y-5">
      {!pick && <>
        <div>
          <label className="sr-only">
            {t('dash.friends.add.placeholder')}
          </label>
          <div className="relative">
            <input value={f.query} onChange={event => f.search(event.target.value)}
              placeholder={t('dash.friends.add.placeholder')}
              className="w-full rounded-2xl border px-4 py-3 pr-12 text-base outline-none focus:ring-2"
              style={{ background: 'var(--md-surface)', borderColor: 'var(--md-outline-variant)', color: 'var(--md-on-surface)', '--tw-ring-color': 'var(--md-primary)' }} />
            {f.query && <button type="button" onClick={() => f.search('')} aria-label={t('dash.friends.cancel')}
              className="absolute right-2 top-1/2 -translate-y-1/2 rounded-lg px-3 py-2 text-sm"
              style={{ color: 'var(--md-on-surface-variant)' }}>{t('dash.friends.cancel')}</button>}
          </div>
        </div>

        {f.query.trim().length >= 2 && <section aria-live="polite" className="space-y-2">
          <h2 className="text-sm font-semibold" style={{ color: 'var(--md-on-surface-variant)' }}>{t('dash.friends.add')}</h2>
          {f.searching ? <p className="py-2 text-sm" style={{ color: 'var(--md-on-surface-variant)' }}>{t('dash.friends.add.searching')}</p>
            : searchResults.length === 0 ? <p className="py-2 text-sm" style={{ color: 'var(--md-on-surface-variant)' }}>{t('dash.friends.add.none')}</p>
              : searchResults.map(result => <div key={result.id} className="flex items-center gap-3 rounded-[24px] p-3" style={{ background: 'var(--md-surface-container-low)' }}>
                <Avatar name={result.display_name || result.username} />
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-sm font-medium" style={{ color: 'var(--md-on-surface)' }}>{result.display_name || result.username}</span>
                  <span className="block truncate text-xs" style={{ color: 'var(--md-on-surface-variant)' }}>@{result.username}</span>
                </span>
                <button type="button" onClick={() => f.sendRequest(result.id)} disabled={!!f.busy}
                  className="m3-btn m3-btn-tonal px-4 py-2 text-sm disabled:opacity-50"
                  style={{ background: 'var(--md-primary)', color: 'var(--md-on-primary)' }}>{t('dash.friends.add')}</button>
              </div>)}
        </section>}

        {f.friends.incoming.length > 0 && <section aria-label={t('dash.friends.request')} className="space-y-2">
          <div className="flex items-center justify-between">
            <h2 className="text-sm font-semibold" style={{ color: 'var(--md-on-surface)' }}>{t('dash.friends.request')}</h2>
            <span className="rounded-full px-2.5 py-1 text-xs font-semibold tabular-nums" style={{ background: 'var(--md-primary-container)', color: 'var(--md-on-primary-container)' }}>{f.friends.incoming.length}</span>
          </div>
          {f.friends.incoming.map(request => <article key={request.id} className="rounded-[24px] p-4" style={{ background: 'var(--md-primary-container)' }}>
            <div className="flex items-center gap-3">
              <Avatar name={request.name} tone="secondary" />
              <div className="min-w-0 flex-1">
                <p className="truncate text-sm font-semibold" style={{ color: 'var(--md-on-surface)' }}>{request.name}</p>
                {request.username && <p className="text-xs" style={{ color: 'var(--md-on-primary-container)' }}>@{request.username}</p>}
                <p className="text-xs" style={{ color: 'var(--md-on-primary-container)' }}>{t('friend.request.note')}</p>
              </div>
            </div>
            <div className="mt-3 grid grid-cols-2 gap-2">
              <button type="button" onClick={() => f.respond(request, true)} disabled={!!f.busy}
                className="m3-btn m3-btn-filled min-h-11 px-4 text-sm disabled:opacity-50"
                style={{ background: 'var(--md-primary)', color: 'var(--md-on-primary)' }}>{t('dash.friends.accept')}</button>
              <button type="button" onClick={() => f.respond(request, false)} disabled={!!f.busy}
                className="m3-btn m3-btn-outlined min-h-11 px-4 text-sm disabled:opacity-50"
                style={{ borderColor: 'var(--md-outline-variant)', color: 'var(--md-on-surface)' }}>{t('dash.friends.decline')}</button>
            </div>
          </article>)}
        </section>}
      </>}

      {pick && <div className="rounded-[20px] px-4 py-3 text-sm" style={{ background: 'var(--md-secondary-container)', color: 'var(--md-on-secondary-container)' }}>
        {t('lobby.invite.pick.hint')}
      </div>}

      <section className="space-y-2">
        <h2 className="text-sm font-semibold" style={{ color: 'var(--md-on-surface)' }}>{t('dash.friends.title')}</h2>
        {f.friends.accepted.length > 0 ? f.friends.accepted.map(friend => <div key={friend.id}
          className="flex items-center gap-3 rounded-[24px] p-3" style={{ background: 'var(--md-surface-container-low)' }}>
          <Avatar name={friend.name} />
          <div className="min-w-0 flex-1">
            <p className="truncate text-sm font-semibold" style={{ color: 'var(--md-on-surface)' }}>{friend.name}</p>
            {friend.username && <p className="truncate text-xs" style={{ color: 'var(--md-on-surface-variant)' }}>@{friend.username}</p>}
            <OnlineDot online={friend.online} showLabel />
          </div>
          {onInvite && <button type="button" onClick={() => handleInvite(friend)} disabled={!!f.busy || !!inviteBusy || invited.has(friend.id)}
            className="m3-btn m3-btn-tonal min-h-11 px-4 text-xs font-semibold disabled:opacity-60">
            {invited.has(friend.id) ? t('lobby.invite.done') : inviteBusy === friend.id ? '…' : t('dash.friends.invite')}
          </button>}
          {!pick && <button type="button" onClick={() => f.remove(friend)} disabled={!!f.busy}
            className="m3-btn m3-btn-text min-h-11 px-2 text-xs disabled:opacity-50"
            style={{ color: 'var(--md-on-surface-variant)' }}>{t('dash.friends.remove')}</button>}
        </div>) : <p className="rounded-[24px] border border-dashed px-4 py-4 text-sm" style={{ borderColor: 'var(--md-outline-variant)', color: 'var(--md-on-surface-variant)' }}>
          {t(pick ? 'lobby.invite.empty' : 'dash.friends.empty')}
        </p>}
      </section>

      {!pick && f.friends.outgoing.length > 0 && <section className="space-y-2">
        <h2 className="text-sm font-semibold" style={{ color: 'var(--md-on-surface-variant)' }}>{t('dash.friends.outgoing')}</h2>
        {f.friends.outgoing.map(outgoing => <div key={outgoing.id} className="flex items-center gap-3 rounded-[24px] p-3"
          style={{ background: 'var(--md-surface-container-low)' }}>
          <Avatar name={outgoing.name} tone="secondary" />
          <span className="min-w-0 flex-1">
            <span className="block truncate text-sm" style={{ color: 'var(--md-on-surface)' }}>{outgoing.name}</span>
            {outgoing.username && <span className="block truncate text-xs" style={{ color: 'var(--md-on-surface-variant)' }}>@{outgoing.username}</span>}
          </span>
          <span className="text-xs" style={{ color: 'var(--md-on-surface-variant)' }}>{t('dash.friends.pending')}</span>
        </div>)}
      </section>}

      {f.msg && <p role="status" className="rounded-lg px-3 py-2 text-sm" style={{ background: f.msgError ? 'var(--md-error-container)' : 'var(--md-primary-container)', color: f.msgError ? 'var(--md-on-error-container)' : 'var(--md-on-primary-container)' }}>{f.msg}</p>}
    </div>
  )
}
