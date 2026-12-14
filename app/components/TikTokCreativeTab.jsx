'use client'

import AzioneBarra from './ui/AzioneBarra'
import { Scheletro } from './ui/Mattoni'
import Pannello from './ui/Pannello'
import { soldi } from '../../lib/client/soldi'
import { useStatoTab } from '../../lib/client/statoTab'
import { useEffect, useMemo, useState } from 'react'
import Icon from './ui/Icon'
import { swrFetch, getCached, invalidate } from '../../lib/clientCache'
import { PlatformBadges } from './PlatformIcon'
import PeriodoInBarra from './ui/PeriodoInBarra'
import { tfQuery, tfKey } from '../../lib/tfQuery'
import { useI18n } from '../../lib/i18n/I18nProvider'
import { localeNumeri } from '../../lib/client/numeri'

// ─────────────────────────────────────────────────────────────
//  TikTok Creative — una scheda per inserzione: copertina del video e i
//  numeri che dicono se il video funziona. Legge /api/tiktok-creative.
//
//  Su TikTok la creatività si giudica prima di tutto da due numeri che Meta
//  e Google non hanno: l'AGGANCIO (chi resta oltre i 2 secondi sul totale
//  delle impression) e la TENUTA (di chi ha superato i 2 secondi, quanti
//  arrivano a 6). Per questo stanno sulla scheda accanto a spesa e ROAS.
//
//  Zero colori, una sola grandezza per i numeri (regole di gusto di Marino).
//  La copertina non si taglia: il video verticale sta intero nel riquadro.
// ─────────────────────────────────────────────────────────────

const int0 = v => v != null ? Number(v).toLocaleString(localeNumeri(), { maximumFractionDigits: 0, useGrouping: 'always' }) : '—'
const pct = v => v != null ? `${Number(v).toFixed(2)}%` : '—'
const mul = v => v != null && v > 0 ? `${Number(v).toFixed(2)}x` : '—'

// acquisti/video = la voce esiste solo se TikTok ha restituito quel dato.
// `giu` = di serie si ordina dal piu' alto; per il CPA dal piu' basso.
const ORDINI = [
  { key: 'spend',       label: 'Spesa',       labelKey: 'meta.spend' },
  { key: 'roas',        label: 'ROAS',        acquisti: true },
  { key: 'conversions', label: 'Acquisti',    labelKey: 'tkpi.purchases', acquisti: true },
  { key: 'cpa',         label: 'CPA',         acquisti: true, crescente: true },
  { key: 'ctr',         label: 'CTR' },
  { key: 'hookRate',    label: 'Aggancio 2s', labelKey: 'tkpi.hookRate', video: true },
  { key: 'holdRate',    label: 'Tenuta 6s',   labelKey: 'tcr.holdRate',  video: true },
]

function visibile(voce, livello) {
  if (voce.acquisti && livello === 'minimo') return false
  if (voce.video && livello !== 'completo') return false
  return true
}

const selectStyle = {
  background: 'var(--glass)', border: '1px solid var(--border)', color: 'var(--text)',
  borderRadius: 12, padding: '8px 12px', fontSize: 13, fontWeight: 600, cursor: 'pointer', outline: 'none',
}

export default function TikTokCreativeTab() {
  const { t } = useI18n()
  const [tf, setTf] = useStatoTab('tiktokCreative.tf', { preset: 'last_7d' })
  const [ordine, setOrdine] = useStatoTab('tiktokCreative.ordine', 'spend')
  const chiave0 = `tiktok-creative:${tfKey(tf)}`
  // Dato gia' in memoria (precarico o visita precedente): si parte da quello, senza attesa.
  const [data, setData] = useState(() => getCached(chiave0)?.data || null)
  const [loading, setLoading] = useState(() => !getCached(chiave0))
  const [error, setError] = useState(null)
  const [aperta, setAperta] = useState(null) // id dell'inserzione nel pop-up

  const load = (force = false) => {
    let cancelled = false
    const key = `tiktok-creative:${tfKey(tf)}`
    if (force) invalidate(key)
    const cached = !force ? getCached(key) : null
    if (cached) { setData(cached.data); setLoading(false) }
    else setLoading(true)
    setError(null)
    swrFetch({
      key, forceRefresh: force,
      fetcher: () => fetch(`/api/tiktok-creative?${tfQuery(tf)}${force ? '&refresh=1' : ''}`).then(r => r.json()),
      onUpdate: fresh => { if (!cancelled) setData(fresh) },
    })
      .then(({ data: j }) => {
        if (cancelled) return
        if (j?.error) setError(j.error)
        if (!cached || force) setData(j)
      })
      .catch(e => { if (!cancelled && !cached) setError(e?.message) })
      .finally(() => { if (!cancelled) setLoading(false) })
    return () => { cancelled = true }
  }

  useEffect(() => {
    const cleanup = load()
    return cleanup
  }, [tf]) // eslint-disable-line react-hooks/exhaustive-deps

  const notConfigured = data && data.configured === false
  const livello = data?.livelloMetriche || 'completo'
  const valuta = data?.currency || 'EUR'
  const conDati = data && !notConfigured && !data.error
  const ordini = ORDINI.filter(o => visibile(o, livello))
  const scelto = ordini.find(o => o.key === ordine) || ordini[0]

  const righe = useMemo(() => {
    const elenco = [...(Array.isArray(data?.rows) ? data.rows : [])]
    const k = scelto.key
    // Il valore che manca (CPA senza acquisti) va in fondo, in qualunque verso.
    elenco.sort((a, b) => {
      const va = a[k], vb = b[k]
      if (va == null && vb == null) return b.spend - a.spend
      if (va == null) return 1
      if (vb == null) return -1
      return (scelto.crescente ? va - vb : vb - va) || (b.spend - a.spend)
    })
    return elenco
  }, [data, scelto.key, scelto.crescente])

  const indice = aperta ? righe.findIndex(r => r.id === aperta) : -1
  const riga = indice >= 0 ? righe[indice] : null

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 20 }}>
      <div style={{ display: 'flex', alignItems: 'center', gap: 16, flexWrap: 'wrap' }}>
        <div style={{ flex: 1, minWidth: 120, display: 'flex', alignItems: 'center', gap: 10 }}>
          <PlatformBadges sources={['tiktok']} size={26} />
          {data?.account && <span style={{ fontSize: 13, fontWeight: 600, color: 'var(--text2)' }}>{data.account}</span>}
        </div>
        <div className="report-toolbar" style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
          <PeriodoInBarra value={tf} onChange={setTf} disabled={loading} />
          <AzioneBarra icona="refresh" titolo={t('shell.refresh', null, 'Aggiorna')} onClick={() => load(true)} disabled={loading} gira={loading} />
        </div>
      </div>

      {notConfigured && (
        <div className="glass-card-static" style={{ padding: 18, color: 'var(--text3)', fontSize: 13 }}>
          <Icon name="warning" size={13} /> {data.connected
            ? t('tkpi.noAccount', null, 'TikTok è collegato ma manca l\'account pubblicitario: sceglilo da Integrazioni → TikTok Ads → Account pubblicitario.')
            : t('tkpi.notConfigured', null, 'TikTok Ads non è collegato per questo workspace. Collegalo da Integrazioni.')}
        </div>
      )}

      {error && (
        <div className="glass-card-static" style={{ padding: 18, color: 'var(--red)', fontSize: 13 }}><Icon name="warning" size={13} /> TikTok: {error}</div>
      )}

      {loading && !data && <Scheletro kpi={6} righe={0} />}

      {conDati && (
        <>
          {livello === 'minimo' && (
            <div className="glass-card-static" style={{ padding: 14, color: 'var(--text3)', fontSize: 13 }}>
              <Icon name="warning" size={13} /> {t('tkpi.noPurchases', null, 'TikTok non ha restituito gli acquisti per questo account: valore, ROAS, CPA e tasso di conversione non sono disponibili.')}
            </div>
          )}
          {data.mediaError && (
            <div className="glass-card-static" style={{ padding: 14, color: 'var(--text3)', fontSize: 13 }}>
              <Icon name="warning" size={13} /> {t('tcr.mediaError', { err: data.mediaError }, `Copertine e testi non disponibili (${data.mediaError}): i numeri sono completi.`)}
            </div>
          )}
          {data.troncato && (
            <div className="glass-card-static" style={{ padding: 14, color: 'var(--text3)', fontSize: 13 }}>
              <Icon name="warning" size={13} /> {t('tdet.truncated', null, 'L\'account ha più righe di quelle lette: l\'elenco è parziale. Restringi il periodo.')}
            </div>
          )}

          {righe.length === 0 ? (
            <div className="glass-card-static" style={{ padding: 18, color: 'var(--text3)', fontSize: 13 }}>
              {t('tcr.empty', null, 'Nessuna inserzione TikTok ha speso nel periodo.')}
            </div>
          ) : (
            <>
              <div style={{ display: 'flex', alignItems: 'center', gap: 12, flexWrap: 'wrap' }}>
                <div style={{ flex: 1, minWidth: 160, fontSize: 13, color: 'var(--text3)' }}>
                  {data.totaleInserzioni > righe.length
                    ? t('tcr.countPartial', { n: int0(data.totaleInserzioni), m: int0(righe.length) }, `${int0(data.totaleInserzioni)} inserzioni con spesa nel periodo · qui le prime ${int0(righe.length)} per spesa`)
                    : t('tcr.count', { n: int0(righe.length) }, `${int0(righe.length)} inserzioni con spesa nel periodo`)}
                </div>
                <label style={{ display: 'inline-flex', alignItems: 'center', gap: 8, fontSize: 13, color: 'var(--text3)' }}>
                  {t('tcr.sortBy', null, 'Ordina per')}
                  <select value={scelto.key} onChange={e => setOrdine(e.target.value)} style={selectStyle}>
                    {ordini.map(o => <option key={o.key} value={o.key}>{o.labelKey ? t(o.labelKey, null, o.label) : o.label}</option>)}
                  </select>
                </label>
              </div>

              <div className="tcr-griglia" style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(min(100%, 230px), 1fr))', gap: 14 }}>
                {righe.map(r => <Scheda key={r.id} r={r} valuta={valuta} livello={livello} onApri={() => setAperta(r.id)} />)}
              </div>

              {(data.timezone || valuta !== 'EUR') && (
                <div style={{ fontSize: 11.5, color: 'var(--text3)' }}>
                  {t('tkpi.accountNote', { valuta, fuso: data.timezone || '—' }, `Importi in ${valuta} e giorni nel fuso dell'account pubblicitario (${data.timezone || '—'}).`)}
                </div>
              )}
            </>
          )}
        </>
      )}

      {riga && (
        <Dettaglio
          r={riga} valuta={valuta} livello={livello}
          posizione={`${indice + 1} / ${righe.length}`}
          onClose={() => setAperta(null)}
          onPrecedente={indice > 0 ? () => setAperta(righe[indice - 1].id) : undefined}
          onSuccessiva={indice < righe.length - 1 ? () => setAperta(righe[indice + 1].id) : undefined}
        />
      )}
    </div>
  )
}

// Stato in parole, solo quando non e' «attiva»: una scheda accesa non ha bisogno di etichetta.
function useStato() {
  const { t } = useI18n()
  return (r) => {
    if (!r.trovata) return t('tcr.stDeleted', null, 'Eliminata')
    if (r.status === 'PAUSED') return t('tcr.stPaused', null, 'In pausa')
    if (r.status === 'REMOVED') return t('tcr.stDeleted', null, 'Eliminata')
    if (r.status === 'FROZEN') return t('tcr.stFrozen', null, 'Bloccata')
    return null
  }
}

// Copertina intera nel riquadro. Gli indirizzi di TikTok scadono: se l'immagine
// non si carica resta il segnaposto, non un'icona rotta.
function Copertina({ r, alta = false }) {
  const { t } = useI18n()
  const [rotta, setRotta] = useState(false)
  useEffect(() => { setRotta(false) }, [r.cover])
  const vuota = !r.cover || rotta
  return (
    <div style={{
      position: 'relative', width: '100%', aspectRatio: alta ? '9 / 16' : '4 / 5',
      background: 'var(--surface2, var(--surface))', display: 'grid', placeItems: 'center', overflow: 'hidden',
    }}>
      {vuota ? (
        <div style={{ textAlign: 'center', color: 'var(--text3)', fontSize: 12, padding: 16, lineHeight: 1.5 }}>
          <Icon name={r.kind === 'image' ? 'image' : 'play'} size={20} />
          <div style={{ marginTop: 8 }}>
            {r.kind === 'spark'
              ? t('tcr.sparkNoCover', null, 'Spark Ad: video pubblicato su un profilo TikTok, copertina non disponibile')
              : t('tcr.noCover', null, 'Copertina non disponibile')}
          </div>
        </div>
      ) : (
        // eslint-disable-next-line @next/next/no-img-element
        // Fuori dal flusso: un'immagine piu' alta del riquadro altrimenti allarga la
        // riga della griglia e finisce tagliata in basso.
        <img src={r.cover} alt="" loading="lazy" referrerPolicy="no-referrer" onError={() => setRotta(true)}
          style={{ position: 'absolute', inset: 0, width: '100%', height: '100%', objectFit: 'contain', display: 'block' }} />
      )}
    </div>
  )
}

function Numero({ etichetta, valore }) {
  return (
    <div style={{ minWidth: 0 }}>
      <div style={{ fontSize: 10.5, color: 'var(--text3)', textTransform: 'uppercase', letterSpacing: '.04em', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>{etichetta}</div>
      <div style={{ fontSize: 14, fontWeight: 640, color: 'var(--text)', fontVariantNumeric: 'tabular-nums', marginTop: 2 }}>{valore}</div>
    </div>
  )
}

function Scheda({ r, valuta, livello, onApri }) {
  const { t } = useI18n()
  const stato = useStato()(r)
  const conAcquisti = livello !== 'minimo'
  const conVideo = livello === 'completo'
  return (
    <button type="button" onClick={onApri} className="glass-card tcr-scheda"
      style={{ padding: 0, overflow: 'hidden', textAlign: 'left', cursor: 'pointer', display: 'flex', flexDirection: 'column', font: 'inherit', color: 'inherit' }}>
      <Copertina r={r} />
      <div style={{ padding: '12px 14px 14px', display: 'flex', flexDirection: 'column', gap: 10, minWidth: 0 }}>
        <div style={{ minWidth: 0 }}>
          <div style={{ fontSize: 13, fontWeight: 640, color: 'var(--text)', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }} title={r.name}>{r.name}</div>
          <div style={{ fontSize: 11.5, color: 'var(--text3)', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', marginTop: 2 }}>
            {[stato, r.campaign].filter(Boolean).join(' · ') || '—'}
          </div>
        </div>
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(3, minmax(0, 1fr))', gap: '10px 8px' }}>
          <Numero etichetta={t('meta.spend', null, 'Spesa')} valore={soldi(r.spend, 0, { valuta })} />
          {conAcquisti && <Numero etichetta="ROAS" valore={mul(r.roas)} />}
          {conAcquisti && <Numero etichetta={t('tkpi.purchases', null, 'Acquisti')} valore={int0(r.conversions)} />}
          <Numero etichetta="CTR" valore={pct(r.ctr)} />
          {/* Sulla scheda l'etichetta corta: quella intera non sta in un terzo di scheda. */}
          {conVideo && <Numero etichetta={t('tcr.hookShort', null, 'Aggancio')} valore={pct(r.hookRate)} />}
          {conVideo && <Numero etichetta={t('tcr.holdShort', null, 'Tenuta')} valore={pct(r.holdRate)} />}
        </div>
      </div>
    </button>
  )
}

function Dettaglio({ r, valuta, livello, posizione, onClose, onPrecedente, onSuccessiva }) {
  const { t } = useI18n()
  const stato = useStato()(r)
  // L'anteprima si chiede fresca a ogni apertura: l'indirizzo scade dopo poche ore.
  const [video, setVideo] = useState({ stato: r.videoId ? 'carico' : 'assente', url: null })
  useEffect(() => {
    if (!r.videoId) { setVideo({ stato: 'assente', url: null }); return }
    let vivo = true
    setVideo({ stato: 'carico', url: null })
    fetch(`/api/tiktok-creative?video_id=${encodeURIComponent(r.videoId)}`, { cache: 'no-store' })
      .then(x => x.json())
      .then(j => { if (vivo) setVideo(j?.ok && j.preview ? { stato: 'pronto', url: j.preview, cover: j.cover } : { stato: 'errore', url: null }) })
      .catch(() => { if (vivo) setVideo({ stato: 'errore', url: null }) })
    return () => { vivo = false }
  }, [r.videoId])

  const conAcquisti = livello !== 'minimo'
  const conVideo = livello === 'completo'
  const m2 = v => (v == null ? '—' : soldi(v, 'auto', { valuta }))
  const voci = [
    [t('meta.spend', null, 'Spesa'), soldi(r.spend, 'auto', { valuta })],
    conAcquisti && [t('tkpi.convValue', null, 'Valore acquisti'), soldi(r.convValue, 'auto', { valuta })],
    conAcquisti && ['ROAS', mul(r.roas)],
    conAcquisti && [t('tkpi.purchases', null, 'Acquisti'), int0(r.conversions)],
    conAcquisti && ['CPA', m2(r.cpa)],
    [t('mkpi.impressions', null, 'Impressioni'), int0(r.impressions)],
    [t('gkpi.clicks', null, 'Click'), int0(r.clicks)],
    ['CTR', pct(r.ctr)],
    ['CPC', m2(r.cpc)],
    ['CPM', m2(r.cpm)],
    conVideo && [t('tkpi.hookRate', null, 'Aggancio 2s'), pct(r.hookRate)],
    conVideo && [t('tcr.holdRate', null, 'Tenuta 6s'), pct(r.holdRate)],
  ].filter(Boolean)

  return (
    <Pannello titolo={r.name} sotto={[stato, r.campaign, r.adgroup].filter(Boolean).join(' · ')}
      onClose={onClose} onPrecedente={onPrecedente} onSuccessiva={onSuccessiva} posizione={posizione} larghezza={860}>
      <div style={{ display: 'flex', flexWrap: 'wrap', gap: 20, alignItems: 'flex-start' }}>
        <div style={{ flex: '0 1 280px', minWidth: 200, borderRadius: 16, overflow: 'hidden', border: '1px solid var(--border)' }}>
          {video.stato === 'pronto' ? (
            <video key={video.url} src={video.url} poster={video.cover || r.cover || undefined} controls playsInline preload="metadata"
              style={{ width: '100%', aspectRatio: '9 / 16', background: '#000', display: 'block' }} />
          ) : (
            <Copertina r={r} alta />
          )}
          {video.stato === 'carico' && <div style={{ padding: '8px 12px', fontSize: 11.5, color: 'var(--text3)' }}>{t('tcr.previewLoading', null, 'Carico l\'anteprima del video…')}</div>}
          {video.stato === 'errore' && <div style={{ padding: '8px 12px', fontSize: 11.5, color: 'var(--text3)' }}>{t('tcr.previewError', null, 'Anteprima del video non disponibile.')}</div>}
        </div>

        <div style={{ flex: '1 1 320px', display: 'flex', flexDirection: 'column', gap: 16, minWidth: 0 }}>
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(3, minmax(0, 1fr))', gap: '14px 12px' }}>
            {voci.map(([e, v]) => <Numero key={e} etichetta={e} valore={v} />)}
          </div>
          {conVideo && (
            <div style={{ fontSize: 11.5, color: 'var(--text3)', lineHeight: 1.6 }}>
              {t('tcr.rateNote', null, 'Aggancio: chi guarda oltre 2 secondi sul totale delle impression. Tenuta: di chi ha superato i 2 secondi, quanti arrivano a 6.')}
            </div>
          )}
          {r.text && (
            <div>
              <div style={{ fontSize: 10.5, color: 'var(--text3)', textTransform: 'uppercase', letterSpacing: '.04em', marginBottom: 4 }}>{t('tcr.text', null, 'Testo dell\'inserzione')}</div>
              <div style={{ fontSize: 13, color: 'var(--text)', lineHeight: 1.55, whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }}>{r.text}</div>
            </div>
          )}
          {r.kind === 'spark' && (
            <div style={{ fontSize: 11.5, color: 'var(--text3)' }}>{t('tcr.sparkNote', null, 'Spark Ad: l\'inserzione usa un video pubblicato su un profilo TikTok.')}</div>
          )}
          {r.url && (
            <a href={r.url} target="_blank" rel="noopener noreferrer" style={{ fontSize: 13, color: 'var(--text2)', overflowWrap: 'anywhere' }}>
              {t('tcr.openLanding', null, 'Apri la pagina di arrivo')} ↗
            </a>
          )}
        </div>
      </div>
    </Pannello>
  )
}
