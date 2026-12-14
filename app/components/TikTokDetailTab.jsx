'use client'

import AzioneBarra from './ui/AzioneBarra'
import { soldi } from '../../lib/client/soldi'
import { useStatoTab } from '../../lib/client/statoTab'
import FasceTabella from './ui/FasceTabella'
import { useEffect, useState } from 'react'
import Icon from './ui/Icon'
import { LineChart, Line, XAxis, YAxis, CartesianGrid, Tooltip, ResponsiveContainer } from 'recharts'
import { swrFetch, getCached, invalidate } from '../../lib/clientCache'
import { PlatformBadges } from './PlatformIcon'
import PeriodoInBarra from './ui/PeriodoInBarra'
import { tfQuery, tfKey } from '../../lib/tfQuery'
import { useI18n } from '../../lib/i18n/I18nProvider'
import { localeNumeri } from '../../lib/client/numeri'

// ─────────────────────────────────────────────────────────────
//  TikTok Detail — gemella di Google Detail: campagna → gruppo di
//  annunci → inserzione, con discesa a richiesta. Legge /api/tiktok-detail.
//
//  In piu' rispetto a Google c'e' l'«Aggancio 2s» (chi resta oltre i 2
//  secondi sul totale delle impression): su TikTok e' il primo numero che
//  dice se un video ferma il pollice.
// ─────────────────────────────────────────────────────────────

const int0 = v => v != null ? Number(v).toLocaleString(localeNumeri(), { maximumFractionDigits: 0, useGrouping: 'always' }) : '—'
const dec2 = v => Number(v || 0).toLocaleString(localeNumeri(), { maximumFractionDigits: 2 })
const pct  = v => v != null ? `${Number(v).toFixed(2)}%` : '—'
const mul  = v => v != null && v > 0 ? `${Number(v).toFixed(2)}x` : '—'

// gruppo = fascia della tabella · acquisti/video = presenti solo se TikTok li ha restituiti
const COLS = [
  { key: 'budget',      label: 'Budget/g',        kind: 'money2', labelKey: 'gdet.dailyBudget', gruppo: 'pub' },
  { key: 'spend',       label: 'Spesa',           kind: 'money2', labelKey: 'meta.spend',       gruppo: 'pub' },
  { key: 'impressions', label: 'Impr.',           kind: 'int',    labelKey: 'mkpi.impressions', gruppo: 'traffico' },
  { key: 'clicks',      label: 'Click',           kind: 'int',    labelKey: 'gkpi.clicks',      gruppo: 'traffico' },
  { key: 'ctr',         label: 'CTR',             kind: 'pct',    gruppo: 'traffico' },
  { key: 'cpc',         label: 'CPC',             kind: 'money2', gruppo: 'traffico' },
  { key: 'hookRate',    label: 'Aggancio 2s',     kind: 'pct',    labelKey: 'tkpi.hookRate',    gruppo: 'traffico', video: true },
  { key: 'conversions', label: 'Acquisti',        kind: 'dec',    labelKey: 'tkpi.purchases',   gruppo: 'resa', acquisti: true },
  { key: 'convValue',   label: 'Valore acquisti', kind: 'money2', labelKey: 'tkpi.convValue',   gruppo: 'resa', acquisti: true },
  { key: 'roas',        label: 'ROAS',            kind: 'mul',    gruppo: 'resa', acquisti: true },
  { key: 'cpa',         label: 'CPA',             kind: 'money2', gruppo: 'resa', acquisti: true },
  { key: 'convRate',    label: 'Conv. rate',      kind: 'pct',    labelKey: 'gkpi.convRate',    gruppo: 'resa', acquisti: true },
]

// Le linee del grafico devono distinguersi fra loro: qui il colore porta significato.
const CHART_METRICS = [
  { key: 'spend',       label: 'Spesa',           labelKey: 'meta.spend',     color: '#34A853', kind: 'money2' },
  { key: 'convValue',   label: 'Valore acquisti', labelKey: 'tkpi.convValue', color: '#EA4335', kind: 'money2', acquisti: true },
  { key: 'conversions', label: 'Acquisti',        labelKey: 'tkpi.purchases', color: '#FBBC04', kind: 'dec',    acquisti: true },
  { key: 'roas',        label: 'ROAS',            color: '#4285F4', kind: 'mul',    acquisti: true },
  { key: 'cpa',         label: 'CPA',             color: '#A142F4', kind: 'money2', acquisti: true },
  { key: 'ctr',         label: 'CTR',             color: '#00ACC1', kind: 'pct' },
]

function formatta(kind, valuta) {
  switch (kind) {
    case 'money':  return v => soldi(v, 0, { valuta })
    case 'money2': return v => soldi(v, 'auto', { valuta })
    case 'int':    return int0
    case 'dec':    return dec2
    case 'pct':    return pct
    case 'mul':    return mul
    default:       return v => v
  }
}

const visibile = (voce, livello) => !(voce.acquisti && livello === 'minimo') && !(voce.video && livello !== 'completo')

const statusColor = (s) => {
  const v = String(s || '').toUpperCase()
  if (v === 'ENABLED') return '#22c55e'
  if (v === 'PAUSED') return '#f59e0b'
  if (v === 'REMOVED') return '#ef4444'
  return 'var(--text3)'
}

export default function TikTokDetailTab() {
  const { t } = useI18n()
  const [tf, setTf] = useStatoTab('tiktokDetail.tf', { preset: 'last_7d' })
  const chiave0 = `tiktok-detail:${tfKey(tf)}`
  const [data, setData] = useState(() => getCached(chiave0)?.data || null)
  const [loading, setLoading] = useState(() => !getCached(chiave0))
  const [error, setError] = useState(null)
  const [statusFilter, setStatusFilter] = useState('all')
  const [chartSel, setChartSel] = useState(['spend', 'convValue', 'conversions', 'roas'])

  const [openCampaigns, setOpenCampaigns] = useState({})
  const [openAdgroups, setOpenAdgroups] = useState({})
  const [children, setChildren] = useState({})
  const [loadingNode, setLoadingNode] = useState({})

  const load = (force = false) => {
    let cancelled = false
    const key = `tiktok-detail:${tfKey(tf)}`
    if (force) invalidate(key)
    const cached = !force ? getCached(key) : null
    if (cached) { setData(cached.data); setLoading(false) }
    else setLoading(true)
    setError(null)
    setOpenCampaigns({}); setOpenAdgroups({}); setChildren({})
    swrFetch({
      key, forceRefresh: force,
      fetcher: () => fetch(`/api/tiktok-detail?${tfQuery(tf)}&level=campaigns${force ? '&refresh=1' : ''}`).then(r => r.json()),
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

  useEffect(() => { const c = load(); return c }, [tf]) // eslint-disable-line react-hooks/exhaustive-deps

  async function drill(node, level, parentParam, openState, setOpen) {
    const key = `${level}:${node.id}`
    if (openState[node.id]) { setOpen(p => ({ ...p, [node.id]: false })); return }
    if (children[key]) { setOpen(p => ({ ...p, [node.id]: true })); return }
    setLoadingNode(p => ({ ...p, [key]: true }))
    try {
      const res = await fetch(`/api/tiktok-detail?${tfQuery(tf)}&level=${level === 'campaign' ? 'adgroups' : 'ads'}&${parentParam}=${node.id}`, { cache: 'no-store' })
      const j = await res.json()
      if (!j.ok) throw new Error(j.error || t('tdet.loadError', null, 'Errore di caricamento'))
      setChildren(p => ({ ...p, [key]: j.rows || [] }))
      setOpen(p => ({ ...p, [node.id]: true }))
    } catch (e) {
      setError(e.message)
    } finally {
      setLoadingNode(p => ({ ...p, [key]: false }))
    }
  }

  const summary = data?.summary || {}
  const prev = data?.previousSummary || {}
  const rows = Array.isArray(data?.rows) ? data.rows : []
  const dailySeries = Array.isArray(data?.dailySeries) ? data.dailySeries : []
  const notConfigured = data && data.configured === false
  const livello = data?.livelloMetriche || 'completo'
  const valuta = data?.currency || 'EUR'
  const conDati = data && !notConfigured && data.ok !== false

  const cols = COLS.filter(c => visibile(c, livello))
  const quante = (g) => cols.filter(c => c.gruppo === g).length
  const lineeGrafico = CHART_METRICS.filter(m => visibile(m, livello))

  const statusOf = r => String(r.status || '').toUpperCase()
  const STATUS_FILTERS = [
    { id: 'all',     label: t('gdet.fAll', null, 'Tutte') },
    { id: 'enabled', label: t('gdet.fEnabled', null, 'Attive') },
    { id: 'paused',  label: t('gdet.fPaused', null, 'In pausa') },
  ]
  const passa = (r, id) => id === 'all' ? true : id === 'enabled' ? statusOf(r) === 'ENABLED' : statusOf(r) === 'PAUSED'
  const filteredRows = rows.filter(r => passa(r, statusFilter))

  const SUMMARY = [
    { key: 'spend', label: t('meta.spend', null, 'Spesa'), kind: 'money' },
    { key: 'roas', label: 'ROAS', kind: 'mul', acquisti: true },
    { key: 'conversions', label: t('tkpi.purchases', null, 'Acquisti'), kind: 'dec', acquisti: true },
    { key: 'convValue', label: t('tkpi.convValue', null, 'Valore acquisti'), kind: 'money', acquisti: true },
    { key: 'cpa', label: 'CPA', kind: 'money2', lower: true, acquisti: true },
    { key: 'ctr', label: 'CTR', kind: 'pct' },
    { key: 'hookRate', label: t('tkpi.hookRate', null, 'Aggancio 2s'), kind: 'pct', video: true },
  ].filter(s => visibile(s, livello))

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
      {loading && !data && (
        <div style={{ color: 'var(--text3)', padding: 40, fontSize: 15, fontWeight: 600, textAlign: 'center' }}>{t('tdet.loading', null, 'Carico le campagne TikTok…')}</div>
      )}

      {conDati && (
        <>
          {livello === 'minimo' && (
            <div className="glass-card-static" style={{ padding: 14, color: 'var(--text3)', fontSize: 13 }}>
              <Icon name="warning" size={13} /> {t('tkpi.noPurchases', null, 'TikTok non ha restituito gli acquisti per questo account: valore, ROAS, CPA e tasso di conversione non sono disponibili.')}
            </div>
          )}
          {data.troncato && (
            <div className="glass-card-static" style={{ padding: 14, color: 'var(--text3)', fontSize: 13 }}>
              <Icon name="warning" size={13} /> {t('tdet.truncated', null, 'L\'account ha più righe di quelle lette: l\'elenco è parziale. Restringi il periodo.')}
            </div>
          )}

          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(min(100%, 180px), 1fr))', gap: 12 }}>
            {SUMMARY.map(s => {
              const v = Number(summary[s.key] || 0), p = Number(prev[s.key] || 0)
              const delta = p !== 0 ? ((v - p) / Math.abs(p)) * 100 : null
              return (
                <div key={s.key} className="glass-card" style={{ padding: '16px 18px' }}>
                  <div style={{ fontSize: 10, color: 'var(--text3)', fontWeight: 640, letterSpacing: '0.10em', textTransform: 'uppercase', marginBottom: 8 }}>{s.label}</div>
                  <div style={{ fontSize: 22, fontWeight: 680, color: 'var(--text)', letterSpacing: '-0.02em' }}>{formatta(s.kind, valuta)(summary[s.key])}</div>
                  {delta != null && Math.abs(delta) >= 0.05 && (
                    <div style={{ marginTop: 6, fontSize: 11.5, fontWeight: 600, color: (s.lower ? delta < 0 : delta > 0) ? '#22c55e' : '#f87171' }}>
                      {delta > 0 ? '▲' : '▼'} {Math.abs(delta).toFixed(1)}%
                    </div>
                  )}
                </div>
              )
            })}
          </div>

          {dailySeries.length > 1 && (
            <div className="glass-card-static" style={{ padding: 20 }}>
              <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', marginBottom: 14 }}>
                {lineeGrafico.map(m => {
                  const on = chartSel.includes(m.key)
                  return (
                    <button key={m.key} type="button"
                      onClick={() => setChartSel(s => s.includes(m.key) ? (s.length > 1 ? s.filter(k => k !== m.key) : s) : [...s, m.key])}
                      style={{ display: 'flex', alignItems: 'center', gap: 7, padding: '6px 12px', borderRadius: 8, cursor: 'pointer', fontSize: 13, fontWeight: 600, border: `1px solid ${on ? m.color : 'var(--border)'}`, background: on ? `${m.color}1f` : 'var(--glass)', color: on ? m.color : 'var(--text3)' }}>
                      <span style={{ width: 10, height: 10, borderRadius: 6, background: on ? m.color : 'var(--text3)' }} />
                      {t(m.labelKey, null, m.label)}
                    </button>
                  )
                })}
              </div>
              <div style={{ height: 300 }}>
                <ResponsiveContainer width="100%" height="100%">
                  <LineChart data={dailySeries} margin={{ top: 8, right: 12, left: 0, bottom: 0 }}>
                    <CartesianGrid strokeDasharray="3 3" stroke="rgba(255,255,255,0.05)" vertical={false} />
                    <XAxis dataKey="date" tickFormatter={d => (d || '').slice(5)} tick={{ fontSize: 10, fill: 'var(--text3)' }} axisLine={false} tickLine={false} minTickGap={24} />
                    {lineeGrafico.filter(m => chartSel.includes(m.key)).map(m => (
                      <YAxis key={m.key} yAxisId={m.key} hide domain={['auto', 'auto']} />
                    ))}
                    <Tooltip
                      contentStyle={{ background: 'var(--surface)', border: '1px solid var(--border)', borderRadius: 12, padding: '8px 12px', fontSize: 13, color: 'var(--text)', boxShadow: '0 8px 24px rgba(0,0,0,.14)' }}
                      labelFormatter={d => d}
                      formatter={(value, name) => {
                        const m = CHART_METRICS.find(x => x.key === name)
                        return [m ? formatta(m.kind, valuta)(value) : value, m ? t(m.labelKey, null, m.label) : name]
                      }}
                    />
                    {lineeGrafico.filter(m => chartSel.includes(m.key)).map(m => (
                      <Line key={m.key} yAxisId={m.key} type="monotone" dataKey={m.key} name={m.key} stroke={m.color} strokeWidth={2} dot={false} activeDot={{ r: 4 }} isAnimationActive={false} />
                    ))}
                  </LineChart>
                </ResponsiveContainer>
              </div>
            </div>
          )}

          <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
            {STATUS_FILTERS.map(f => {
              const active = statusFilter === f.id
              return (
                <button key={f.id} type="button" onClick={() => setStatusFilter(f.id)}
                  className={`ly-filtro senza-tocco${active ? ' acceso' : ''}`}>
                  {f.label}
                  <span style={{ background: active ? 'var(--btn-primario)' : 'rgba(255,255,255,0.06)', color: active ? 'var(--surface)' : 'var(--text3)', padding: '1px 7px', borderRadius: 999, fontSize: 11.5, fontWeight: 640 }}>{rows.filter(r => passa(r, f.id)).length}</span>
                </button>
              )
            })}
          </div>

          <div className="glass-card-static" style={{ padding: 0, overflow: 'auto', minWidth: 0, maxWidth: '100%' }}>
            <table className={`tab-lyft st-3 st-5 st-${5 + quante('traffico')}`} style={{ width: '100%', borderCollapse: 'collapse', minWidth: 1180 }}>
              <thead>
                <FasceTabella gruppi={[
                  { vuote: 2 },
                  { fam: 'fam-pub', n: quante('pub'), label: t('tab.famSpend', null, 'Spesa'), loghi: ['tiktok'] },
                  { fam: 'fam-traffico', n: quante('traffico'), label: t('tab.famTraffic', null, 'Traffico'), loghi: ['tiktok'] },
                  ...(quante('resa') ? [{ fam: 'fam-resa', n: quante('resa'), label: t('tab.famResults', null, 'Risultati'), loghi: ['tiktok'] }] : []),
                ]} />
                <tr>
                  <th style={thStyle('left')}>{t('gdet.name', null, 'Nome')}</th>
                  <th style={thStyle('left')}>{t('gdet.status', null, 'Stato')}</th>
                  {cols.map(c => <th key={c.key} style={thStyle('right')}>{t(c.labelKey, null, c.label)}</th>)}
                </tr>
              </thead>
              <tbody>
                {filteredRows.length === 0 && (
                  <tr><td colSpan={2 + cols.length} style={{ padding: 24, textAlign: 'center', color: 'var(--text3)', fontSize: 13 }}>{t('gdet.noData', null, 'Nessuna campagna nel periodo.')}</td></tr>
                )}
                {filteredRows.map(camp => {
                  const cOpen = !!openCampaigns[camp.id]
                  const cKey = `campaign:${camp.id}`
                  const adgroups = children[cKey] || []
                  return (
                    <FragmentRows key={camp.id}>
                      <Row row={camp} depth={0} cols={cols} valuta={valuta} expandable={camp.has_children} open={cOpen} loadingNode={loadingNode[cKey]} onToggle={() => drill(camp, 'campaign', 'campaign_id', openCampaigns, setOpenCampaigns)} />
                      {cOpen && adgroups.map(ag => {
                        const aOpen = !!openAdgroups[ag.id]
                        const aKey = `adgroup:${ag.id}`
                        const ads = children[aKey] || []
                        return (
                          <FragmentRows key={ag.id}>
                            <Row row={ag} depth={1} cols={cols} valuta={valuta} expandable open={aOpen} loadingNode={loadingNode[aKey]} onToggle={() => drill(ag, 'adgroup', 'adgroup_id', openAdgroups, setOpenAdgroups)} />
                            {aOpen && ads.map(ad => <Row key={ad.id} row={ad} depth={2} cols={cols} valuta={valuta} />)}
                            {aOpen && ads.length === 0 && <EmptyRow depth={2} span={2 + cols.length} text={t('tdet.noAds', null, 'Nessuna inserzione attiva o con spesa nel periodo')} />}
                          </FragmentRows>
                        )
                      })}
                      {cOpen && adgroups.length === 0 && <EmptyRow depth={1} span={2 + cols.length} text={t('tdet.noAdgroups', null, 'Nessun gruppo di annunci attivo o con spesa nel periodo')} />}
                    </FragmentRows>
                  )
                })}
              </tbody>
            </table>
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

function FragmentRows({ children }) { return <>{children}</> }

function thStyle(align) {
  return { padding: '12px 14px', textAlign: align, fontSize: 10, fontWeight: 640, color: 'var(--text3)', letterSpacing: '0.08em', textTransform: 'uppercase', borderBottom: '1px solid var(--border)', whiteSpace: 'nowrap', position: 'sticky', top: 0, background: 'var(--surface)' }
}

function Row({ row, depth, cols, valuta, expandable, open, onToggle, loadingNode }) {
  const { t } = useI18n()
  const stato = row.status === 'ENABLED' ? t('gdet.stOn', null, 'Attiva')
    : row.status === 'PAUSED' ? t('gdet.stPaused', null, 'In pausa')
    : row.status === 'REMOVED' ? t('gdet.stRemoved', null, 'Rimossa')
    : (row.status || '—')
  return (
    <tr style={{ borderBottom: '1px solid var(--border)' }}>
      <td style={{ padding: '11px 14px', minWidth: 220 }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 8, paddingLeft: depth * 22 }}>
          {expandable ? (
            <button onClick={onToggle} className="cella-apri" style={{ width: 20, height: 20, display: 'grid', placeItems: 'center', background: 'transparent', border: 'none', color: 'var(--text2)', cursor: 'pointer', fontSize: 11.5 }}>
              {loadingNode ? '…' : (open ? '▾' : '▸')}
            </button>
          ) : <span style={{ width: 20, display: 'inline-block' }} />}
          <span style={{ fontSize: 13, fontWeight: depth === 0 ? 800 : 600, color: depth === 0 ? 'var(--text)' : 'var(--text2)' }}>{row.name}</span>
        </div>
      </td>
      <td style={{ padding: '11px 14px' }}>
        <span style={{ fontSize: 11.5, fontWeight: 600, color: statusColor(row.status) }}>{stato}</span>
      </td>
      {cols.map(c => (
        <td key={c.key} style={{ padding: '11px 14px', textAlign: 'right', fontSize: 13, fontWeight: c.key === 'spend' || c.key === 'roas' ? 800 : 600, color: 'var(--text)', whiteSpace: 'nowrap' }}>
          {formatta(c.kind, valuta)(row[c.key])}
        </td>
      ))}
    </tr>
  )
}

function EmptyRow({ depth, text, span }) {
  return (
    <tr>
      <td colSpan={span} style={{ padding: '9px 14px', paddingLeft: 14 + depth * 22 + 28, fontSize: 13, color: 'var(--text3)', fontStyle: 'italic' }}>{text}</td>
    </tr>
  )
}
