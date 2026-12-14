'use client'

import AzioneBarra from './ui/AzioneBarra'
import { Kpi, Scheletro, coloreFamiglia, famigliaDi } from './ui/Mattoni'
import { soldi } from '../../lib/client/soldi'
import { useStatoTab } from '../../lib/client/statoTab'
import { useEffect, useState } from 'react'
import Icon from './ui/Icon'
import {
  AreaChart, Area,
  XAxis, YAxis, CartesianGrid, Tooltip, ResponsiveContainer,
} from 'recharts'
import { swrFetch, getCached, invalidate } from '../../lib/clientCache'
import { PlatformBadges } from './PlatformIcon'
import PeriodoInBarra from './ui/PeriodoInBarra'
import { tfQuery, tfKey } from '../../lib/tfQuery'
import { useI18n } from '../../lib/i18n/I18nProvider'
import { localeNumeri } from '../../lib/client/numeri'

// ─────────────────────────────────────────────────────────────
//  TikTok KPI — gemella di Google KPI, su dati TikTok Ads.
//  Schede in alto + grafici giornalieri. Legge /api/tiktok-kpi.
//
//  Zero colori: schede e grafici sono neutri (regola di gusto di Marino),
//  il colore resta solo alle variazioni.
// ─────────────────────────────────────────────────────────────

const NEUTRO = coloreFamiglia()

const num = v => v != null ? Number(v).toLocaleString(localeNumeri(), { useGrouping: 'always' }) : '—'
const pct = v => v != null ? `${Number(v).toFixed(2)}%` : '—'
const mul = v => v != null && v > 0 ? `${Number(v).toFixed(2)}x` : '—'

// `acquisti: true` = la metrica esiste solo se TikTok ha restituito gli acquisti.
// `video: true` = solo col gradino completo (visualizzazioni video).
const KPIS = [
  { key: 'spend',       label: 'Spesa',           labelKey: 'meta.spend',       kind: 'money' },
  { key: 'convValue',   label: 'Valore acquisti', labelKey: 'tkpi.convValue',   kind: 'money', acquisti: true },
  { key: 'roas',        label: 'ROAS',            kind: 'ratio', acquisti: true },
  { key: 'conversions', label: 'Acquisti',        labelKey: 'tkpi.purchases',   kind: 'count', acquisti: true },
  { key: 'cpa',         label: 'CPA',             kind: 'money2', lower: true, acquisti: true },
  { key: 'impressions', label: 'Impressioni',     labelKey: 'mkpi.impressions', kind: 'count' },
  { key: 'clicks',      label: 'Click',           labelKey: 'gkpi.clicks',      kind: 'count' },
  { key: 'ctr',         label: 'CTR',             kind: 'percent' },
  { key: 'cpc',         label: 'CPC',             kind: 'money2', lower: true },
  { key: 'cpm',         label: 'CPM',             kind: 'money2', lower: true },
  { key: 'convRate',    label: 'Conv. rate',      labelKey: 'gkpi.convRate',    kind: 'percent', acquisti: true },
  { key: 'hookRate',    label: 'Aggancio 2s',     labelKey: 'tkpi.hookRate',    kind: 'percent', video: true },
]

const CHARTS = [
  { key: 'spend',       label: 'Spesa',       labelKey: 'meta.spend',     kind: 'money' },
  { key: 'roas',        label: 'ROAS',        kind: 'ratio', acquisti: true },
  { key: 'conversions', label: 'Acquisti',    labelKey: 'tkpi.purchases', kind: 'count', acquisti: true },
  { key: 'ctr',         label: 'CTR',         kind: 'percent' },
  { key: 'cpm',         label: 'CPM',         kind: 'money2' },
  { key: 'hookRate',    label: 'Aggancio 2s', labelKey: 'tkpi.hookRate',  kind: 'percent', video: true },
]

function formatta(kind, valuta) {
  switch (kind) {
    case 'money':   return v => soldi(v, 0, { valuta })
    case 'money2':  return v => soldi(v, 'auto', { valuta })
    case 'ratio':   return mul
    case 'percent': return pct
    default:        return num
  }
}

// Quali voci mostrare, a seconda di cio' che TikTok ha davvero restituito.
function visibile(voce, livello) {
  if (voce.acquisti && livello === 'minimo') return false
  if (voce.video && livello !== 'completo') return false
  return true
}

function Sparkline({ data, dataKey, width = 92, height = 30 }) {
  const vals = (data || []).map(d => Number(d[dataKey] || 0))
  if (vals.length < 2 || vals.every(v => v === 0)) return null
  const max = Math.max(...vals), min = Math.min(...vals)
  const range = max - min || 1
  const pts = vals.map((v, i) => `${(i / (vals.length - 1)) * width},${height - ((v - min) / range) * (height - 4) - 2}`).join(' ')
  const gid = `tk-sl-${dataKey}`
  return (
    <svg width={width} height={height} viewBox={`0 0 ${width} ${height}`} style={{ flexShrink: 0, overflow: 'visible' }}>
      <defs>
        <linearGradient id={gid} x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" stopColor={NEUTRO} stopOpacity={0.35} />
          <stop offset="100%" stopColor={NEUTRO} stopOpacity={0} />
        </linearGradient>
      </defs>
      <polygon points={`0,${height} ${pts} ${width},${height}`} fill={`url(#${gid})`} />
      <polyline points={pts} fill="none" stroke={NEUTRO} strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  )
}

export default function TikTokKpiTab() {
  const { t } = useI18n()
  const [tf, setTf] = useStatoTab('tiktokKpi.tf', { preset: 'last_7d' })
  const chiave0 = `tiktok-kpi:${tfKey(tf)}`
  // Dato gia' in memoria (precarico): si parte da quello, senza attesa.
  const [data, setData] = useState(() => getCached(chiave0)?.data || null)
  const [loading, setLoading] = useState(() => !getCached(chiave0))
  const [error, setError] = useState(null)

  const load = (force = false) => {
    let cancelled = false
    const key = `tiktok-kpi:${tfKey(tf)}`
    if (force) invalidate(key)
    const cached = !force ? getCached(key) : null
    if (cached) { setData(cached.data); setLoading(false) }
    else setLoading(true)
    setError(null)
    swrFetch({
      key, forceRefresh: force,
      fetcher: () => fetch(`/api/tiktok-kpi?${tfQuery(tf)}${force ? '&refresh=1' : ''}`).then(r => r.json()),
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

  const totals = data?.totals || {}
  const prevTotals = data?.prevTotals || {}
  const daily = Array.isArray(data?.daily) ? data.daily : []
  const notConfigured = data && data.configured === false
  const livello = data?.livelloMetriche || 'completo'
  const valuta = data?.currency || 'EUR'
  // Un errore di TikTok azzera i totali: mostrare le schede a zero sarebbe un
  // dato falso. Con l'errore si mostra solo l'errore.
  const conDati = data && !notConfigured && !data.error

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

          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(min(100%, 200px), 1fr))', gap: 12 }}>
            {KPIS.filter(k => visibile(k, livello)).map(k => (
              <KpiCard key={k.key} kpi={k} valuta={valuta} value={totals[k.key]} prev={prevTotals[k.key]} daily={daily} />
            ))}
          </div>

          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(min(100%, 420px), 1fr))', gap: 16 }}>
            {CHARTS.filter(c => visibile(c, livello)).map(c => (
              <SeparateChart key={c.key} chart={c} valuta={valuta} daily={daily} />
            ))}
          </div>

          {(data.timezone || valuta !== 'EUR') && (
            <div style={{ fontSize: 11.5, color: 'var(--text3)' }}>
              {t('tkpi.accountNote', { valuta, fuso: data.timezone || '—' }, `Importi in ${valuta} e giorni nel fuso dell'account pubblicitario (${data.timezone || '—'}).`)}
            </div>
          )}
        </>
      )}
    </div>
  )
}

function KpiCard({ kpi, value, prev, daily, valuta }) {
  const { t } = useI18n()
  const fmt = formatta(kpi.kind, valuta)
  const v = Number(value || 0)
  const p = Number(prev || 0)
  const hasPrev = prev != null && Number.isFinite(p)
  const absDelta = hasPrev ? v - p : null
  const pctDelta = hasPrev && p !== 0 ? ((v - p) / Math.abs(p)) * 100 : null

  const fmtAbs = (d) => {
    if (d == null) return ''
    const sign = d > 0 ? '+' : d < 0 ? '−' : ''
    const x = Math.abs(d)
    switch (kpi.kind) {
      case 'money':
      case 'money2':  return `${sign}${soldi(x, x < 100 ? 2 : 0, { valuta })}`
      case 'ratio':   return `${sign}${x.toFixed(2)}`
      case 'percent': return `${sign}${x.toFixed(2)} pp`
      default:        return `${sign}${x.toLocaleString(localeNumeri(), { maximumFractionDigits: 0, useGrouping: 'always' })}`
    }
  }

  const fam = famigliaDi(kpi.key)
  return (
    <Kpi etichetta={t(kpi.labelKey, null, kpi.label)} valore={fmt(value)} famiglia={fam} fonti={['tiktok']}
      delta={hasPrev && Math.abs(absDelta) > 0.0001 ? pctDelta : null} inverso={!!kpi.lower}
      grafico={<Sparkline data={daily} dataKey={kpi.key} />}>
      {hasPrev && Math.abs(absDelta) > 0.0001 && <span style={{ fontSize: 11.5, fontWeight: 600, color: 'var(--text3)' }}>{fmtAbs(absDelta)}</span>}
      {hasPrev && Math.abs(absDelta) <= 0.0001 && <span style={{ fontSize: 11.5, fontWeight: 600, color: 'var(--text3)' }}>{t('mkpi.samePrev', null, '= periodo precedente')}</span>}
    </Kpi>
  )
}

function SeparateChart({ chart, daily, valuta }) {
  const { t } = useI18n()
  const fmt = formatta(chart.kind, valuta)
  const series = daily.map(d => ({ date: (d.date || '').slice(5), v: d[chart.key] ?? 0 }))
  const etichetta = t(chart.labelKey, null, chart.label)

  return (
    <div className="glass-card-static" style={{ padding: 20 }}>
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8, marginBottom: 14 }}>
        <div>
          <div style={{ fontSize: 10, color: 'var(--text3)', fontWeight: 640, letterSpacing: '0.12em', textTransform: 'uppercase' }}>
            {t('mkpi.trend', null, 'Andamento')}
          </div>
          <div style={{ fontSize: 15, fontWeight: 640, color: 'var(--text)', marginTop: 3 }}>{etichetta}</div>
        </div>
        <PlatformBadges sources={['tiktok']} size={16} />
      </div>
      <div style={{ height: 220 }}>
        <ResponsiveContainer width="100%" height="100%">
          <AreaChart data={series}>
            <defs>
              <linearGradient id={`tkgrad-${chart.key}`} x1="0" y1="0" x2="0" y2="1">
                <stop offset="0%" stopColor={NEUTRO} stopOpacity={0.30} />
                <stop offset="100%" stopColor={NEUTRO} stopOpacity={0} />
              </linearGradient>
            </defs>
            <CartesianGrid strokeDasharray="3 3" stroke="rgba(255,255,255,0.04)" />
            <XAxis dataKey="date" tick={{ fontSize: 10, fill: 'var(--text3)' }} />
            <YAxis tick={{ fontSize: 10, fill: 'var(--text3)' }} width={50} />
            <Tooltip
              contentStyle={{ background: 'var(--surface)', border: '1px solid var(--border)', borderRadius: 12, padding: '8px 12px', fontSize: 13, color: 'var(--text)', boxShadow: '0 8px 24px rgba(0,0,0,.14)' }}
              formatter={v => [fmt(v), etichetta]}
            />
            <Area type="monotone" dataKey="v" stroke={NEUTRO} fill={`url(#tkgrad-${chart.key})`} strokeWidth={1.5} />
          </AreaChart>
        </ResponsiveContainer>
      </div>
    </div>
  )
}
