'use client'

import { useEffect, useState } from 'react'
import Icon from './ui/Icon'
import { createPortal } from 'react-dom'
import { useI18n } from '../../lib/i18n/I18nProvider'

// Chiave dell'integrazione su Nango (lib/tenant/nango.js → NANGO_INTEGRATIONS.tiktok).
const INTEGRAZIONE = 'tiktok-ads'

// TikTok Ads: «Collega» (OAuth via Nango) → al termine si apre il pop-up per
// scegliere l'account pubblicitario. A differenza di Meta se ne sceglie UNO:
// i report TikTok si leggono un account alla volta, ognuno con la sua valuta.
export default function TikTokConnectButton() {
  const { t } = useI18n()
  const [connecting, setConnecting] = useState(false)
  const [modal, setModal] = useState(false)
  const [mounted, setMounted] = useState(false)
  const [connected, setConnected] = useState(false)
  const [err, setErr] = useState(null)

  useEffect(() => { setMounted(true) }, [])

  const refreshStatus = () => {
    fetch('/api/integrations/status')
      .then(r => r.json())
      .then(j => setConnected(Array.isArray(j.connected) && j.connected.includes(INTEGRAZIONE)))
      .catch(() => {})
  }
  useEffect(() => { refreshStatus() }, [])

  const openConnect = async () => {
    setConnecting(true); setErr(null)
    try {
      const r = await fetch('/api/integrations/connect-session', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ allowedIntegrations: [INTEGRAZIONE] }),
      })
      const j = await r.json()
      if (!r.ok || !j.sessionToken) throw new Error(j.error || t('metaConnect.sessionError', null, 'Sessione non creata'))

      const mod = await import('@nangohq/frontend')
      const Nango = mod.default || mod.Nango
      const nango = new Nango()
      let settled = false
      const onEvent = async (e) => {
        const tipo = e?.type
        if ((tipo === 'connect' || tipo === 'connection') && !settled) {
          settled = true
          const p = e?.payload || {}
          const connectionId = p.connectionId || p.connection_id
          const provider = p.providerConfigKey || p.provider_config_key || INTEGRAZIONE
          // Il salvataggio va ATTESO e controllato: se fallisce, il pop-up
          // direbbe «non collegato» a chi ha appena finito il consenso.
          let salvato = false
          if (connectionId) {
            try {
              const s = await fetch('/api/integrations/save-connection', {
                method: 'POST', headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ integrationId: provider, connectionId }),
              })
              salvato = s.ok
            } catch {}
          }
          setConnecting(false)
          if (!salvato) { setErr(t('tiktokConnect.saveConnError', null, 'Collegamento riuscito su TikTok ma non salvato. Riprova.')); return }
          setConnected(true)
          refreshStatus()
          setModal(true)
        } else if (tipo === 'close') {
          setConnecting(false)
        }
      }
      const c = nango.openConnectUI({ sessionToken: j.sessionToken, onEvent })
      if (c && typeof c.setSessionToken === 'function') c.setSessionToken(j.sessionToken)
    } catch (e) {
      setErr(e?.message || t('metaConnect.connectError', null, 'Errore di collegamento'))
      setConnecting(false)
    }
  }

  return (
    <>
      <div style={{ display: 'flex', flexDirection: 'column', gap: 6, alignItems: 'flex-start' }}>
        <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center' }}>
          <button onClick={openConnect} disabled={connecting} style={btn}>
            {connecting ? t('metaConnect.connecting', null, 'Collegamento…') : (connected ? t('metaConnect.reconnect', null, 'Ricollega') : t('metaConnect.connect', null, 'Collega'))}
          </button>
          {connected && (
            <button onClick={() => setModal(true)} style={{ ...btn, background: 'transparent' }}>
              {t('tiktokConnect.account', null, 'Account pubblicitario')}
            </button>
          )}
          {connected && <span style={{ fontSize: 13, fontWeight: 640, color: 'var(--green)', display: 'inline-flex', alignItems: 'center', gap: 6, padding: '8px 14px', borderRadius: 12, background: 'rgba(48,209,88,0.15)', border: '1px solid rgba(48,209,88,0.40)' }}><Icon name="check" size={12} /> {t('metaConnect.connected', null, 'Collegato')}</span>}
        </div>
        {err && <div style={{ color: 'var(--red)', fontSize: 11.5 }}>{err}</div>}
      </div>
      {mounted && modal && createPortal(<AccountModal onClose={() => setModal(false)} />, document.body)}
    </>
  )
}

const btn = {
  padding: '8px 16px', fontWeight: 640, fontSize: 13, borderRadius: 12,
  border: '1px solid var(--border)', background: 'var(--glass)', color: 'var(--text)', cursor: 'pointer',
}

// ── Pop-up di scelta dell'account pubblicitario ──────────────────────────
function AccountModal({ onClose }) {
  const { t } = useI18n()
  const [data, setData] = useState(null)
  const [sel, setSel] = useState('')
  const [saving, setSaving] = useState(false)
  const [saved, setSaved] = useState(false)
  const [err, setErr] = useState(null)

  useEffect(() => {
    let cancelled = false
    fetch('/api/integrations/tiktok-advertisers', { cache: 'no-store' })
      .then(r => r.json())
      .then(j => {
        if (cancelled) return
        setData(j)
        const elenco = j.accounts || []
        // Gia' scelto → resta quello. Un solo account autorizzato → e' lui.
        setSel(String(j.currentAdvertiserId || (elenco.length === 1 ? elenco[0].id : '')))
      })
      .catch(() => { if (!cancelled) setData({ error: t('tiktokConnect.netError', null, 'Errore di rete'), accounts: [] }) })
    return () => { cancelled = true }
  }, []) // eslint-disable-line react-hooks/exhaustive-deps

  const save = async () => {
    if (!sel) return
    setSaving(true); setSaved(false); setErr(null)
    try {
      const r = await fetch('/api/integrations/tiktok-account', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ advertiserId: sel }),
      })
      const j = await r.json()
      if (!r.ok) throw new Error(j.error || t('metaConnect.error', null, 'Errore'))
      setSaved(true)
      setTimeout(onClose, 700)
    } catch (e) { setErr(e?.message || t('metaConnect.saveError', null, 'Errore salvataggio')) } finally { setSaving(false) }
  }

  const accounts = data?.accounts || []

  return (
    <div onClick={onClose} style={{
      position: 'fixed', inset: 0, background: 'rgba(0,0,0,0.6)', backdropFilter: 'blur(6px)',
      zIndex: 100, display: 'grid', placeItems: 'center', animation: 'fadeUp .2s ease',
    }}>
      <div onClick={e => e.stopPropagation()} style={{
        width: 'min(560px, 92vw)', maxHeight: '82vh', overflow: 'hidden',
        background: 'var(--surface)', border: '1px solid var(--border)', borderRadius: 16,
        boxShadow: '0 40px 100px rgba(0,0,0,0.7)', display: 'flex', flexDirection: 'column',
      }}>
        <div style={{ padding: '18px 22px', borderBottom: '1px solid var(--border)', display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
          <div>
            <div style={{ fontSize: 15, fontWeight: 640, color: 'var(--text)' }}>{t('tiktokConnect.selectTitle', null, 'Scegli l\'account pubblicitario TikTok')}</div>
            <div style={{ fontSize: 11.5, color: 'var(--text3)', marginTop: 2 }}>{t('tiktokConnect.selectSub', null, 'Un account per workspace: spesa e risultati si leggono da qui')}</div>
          </div>
          <button onClick={onClose} style={{ background: 'transparent', border: '1px solid var(--border)', color: 'var(--text2)', borderRadius: 8, width: 30, height: 30, cursor: 'pointer', fontSize: 15 }}>×</button>
        </div>

        <div style={{ padding: 16, overflowY: 'auto' }}>
          {!data && <div style={{ color: 'var(--text3)', fontSize: 13, padding: 12 }}>{t('tiktokConnect.loading', null, 'Carico gli account pubblicitari…')}</div>}
          {data && (data.error || !accounts.length) && (
            <div style={{ color: 'var(--text3)', fontSize: 13, padding: 12 }}>{data.error ? `TikTok: ${data.error}` : t('tiktokConnect.none', null, 'Nessun account pubblicitario autorizzato. Ricollega TikTok e selezionane almeno uno.')}</div>
          )}
          {accounts.length > 0 && (
            <div style={{ display: 'grid', gap: 5 }}>
              {accounts.map(a => {
                const on = sel === a.id
                return (
                  <label key={a.id} style={{ display: 'flex', alignItems: 'center', gap: 10, padding: '9px 12px', borderRadius: 12, cursor: 'pointer', background: on ? 'var(--neutro-bg)' : 'rgba(255,255,255,0.03)', border: `1px solid ${on ? 'rgba(41,151,255,0.4)' : 'var(--border)'}` }}>
                    <input type="radio" name="tiktok-advertiser" checked={on} onChange={() => { setSaved(false); setSel(a.id) }} />
                    <div style={{ minWidth: 0 }}>
                      <div style={{ fontSize: 13, fontWeight: 600, color: 'var(--text)' }}>{a.name}</div>
                      <div style={{ fontSize: 10, color: 'var(--text3)' }}>{[a.company, a.id, a.currency, a.timezone].filter(Boolean).join(' · ')}</div>
                    </div>
                  </label>
                )
              })}
            </div>
          )}
        </div>

        <div style={{ padding: '14px 22px', borderTop: '1px solid var(--border)', display: 'flex', alignItems: 'center', gap: 12 }}>
          <button onClick={save} disabled={saving || !sel} style={{ ...btn, opacity: saving || !sel ? 0.5 : 1 }}>
            {saving ? t('metaConnect.saving', null, 'Salvo…') : t('metaConnect.save', null, 'Salva')}
          </button>
          {saved && <span style={{ fontSize: 13, color: 'var(--green)', fontWeight: 600 }}><Icon name="check" size={11} /> {t('metaConnect.savedShort', null, 'salvato')}</span>}
          {err && <span style={{ fontSize: 13, color: 'var(--red)' }}>{err}</span>}
        </div>
      </div>
    </div>
  )
}
