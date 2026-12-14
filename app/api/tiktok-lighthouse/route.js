export const dynamic = 'force-dynamic'
export const maxDuration = 60

import { NextResponse } from 'next/server'
import { withTenantContext, getTikTok } from '../../../lib/tenant/credentials'
import { swrSnapshot } from '../../../lib/cache/swr'
import { getRange } from '../../../lib/metaRange'
import { report } from '../../../lib/tiktok/api'

// ============================================================================
//  TikTok Lighthouse — anomalie sui KPI giornalieri di TikTok Ads (gemella di
//  /api/google-lighthouse). Confronta ogni giorno del periodo con la media dei
//  giorni prima e segnala solo gli scostamenti nella direzione che fa male:
//   CPM su, CTR giu', ROAS giu', CPA su, CPC su, tasso di conversione giu',
//   aggancio a 2 secondi giu'.
//
//  Due differenze volute rispetto a Google:
//   - legge TikTok direttamente (niente richiesta a un'altra route dell'app);
//   - se l'account non espone gli acquisti (livelloMetriche 'minimo') ROAS, CPA
//     e tasso di conversione NON si giudicano: sarebbero zeri finti, e ogni
//     giorno risulterebbe un crollo. Lo stesso per l'aggancio senza i dati video.
//
//  Output: { alerts, proposals, summary }.
//  GET ?preset=last_14d&baseline_window=14
// ============================================================================

const GIORNO = 86400000
const iso = (d) => d.toISOString().slice(0, 10)
const vuota = () => ({ high: 0, medium: 0, low: 0, total: 0 })

export async function GET(req) {
  return withTenantContext(req, async () => {
    const tt = getTikTok()
    if (!tt.accessToken || !tt.advertiserId) {
      return NextResponse.json({ configured: false, connected: !!tt.accessToken, alerts: [], proposals: [], summary: vuota() })
    }
    const { searchParams } = new URL(req.url)
    const preset = searchParams.get('preset') || 'last_14d'
    const baseline_window = Math.min(30, Math.max(7, parseInt(searchParams.get('baseline_window') || '14', 10)))
    const range = getRange(preset, searchParams)

    return swrSnapshot(req, { tab: `tiktokLighthouse1:${tt.advertiserId}`, compute: async () => {
      try {
        // Servono i giorni del periodo PIU' quelli prima, che fanno da termine di paragone.
        const da = iso(new Date(new Date(`${range.since}T00:00:00Z`).getTime() - baseline_window * GIORNO))
        const rep = await report({ token: tt.accessToken, advertiserId: tt.advertiserId, livello: 'advertiser', since: da, until: range.until, perGiorno: true, insieme: 2 })
        // Solo i giorni con spesa: un giorno a campagne spente ha tutti i rapporti a
        // zero, e conterebbe come crollo (o abbasserebbe la media di paragone).
        const giorni = rep.giorni.filter(d => d.spend > 0)
        const nelPeriodo = giorni.filter(d => d.date >= range.since && d.date <= range.until)
        const base = { configured: true, preset, range, livelloMetriche: rep.livelloMetriche, updatedAt: new Date().toISOString() }

        if (giorni.length < 7) {
          return { ...base, alerts: [], proposals: [], summary: vuota(), warning: 'Dati insufficienti: servono almeno 7 giorni con spesa su TikTok Ads' }
        }
        const metriche = METRICHE.filter(m => !m.serve || m.serve.includes(rep.livelloMetriche))
        const finestra = Math.max(3, Math.min(baseline_window, giorni.length - nelPeriodo.length))
        const alerts = anomalie(giorni, finestra, range, metriche)
        return {
          ...base, alerts, proposals: proposte(alerts, nelPeriodo), summary: riassunto(alerts),
          baseline_window: finestra, days_analyzed: nelPeriodo.length,
          // Dichiarato: quali controlli non si sono potuti fare, e perche'.
          nonGiudicate: METRICHE.filter(m => !metriche.includes(m)).map(m => m.label),
        }
      } catch (err) {
        return { __noCache: true, configured: true, error: String(err?.message || err), errorCode: err?.code ?? null, alerts: [], proposals: [], summary: vuota() }
      }
    } })
  })
}

const eur = v => `€${(+v).toFixed(2)}`
const pct = v => `${(+v).toFixed(2)}%`
// `serve`: gradini di metriche con cui il dato esiste davvero (vedi lib/tiktok/api.js).
const METRICHE = [
  { key: 'cpm',      label: 'CPM',             peggioSeSale: true,  fmt: eur, soglia: 25 },
  { key: 'ctr',      label: 'CTR',             peggioSeSale: false, fmt: pct, soglia: 25 },
  { key: 'cpc',      label: 'CPC',             peggioSeSale: true,  fmt: eur, soglia: 25 },
  { key: 'roas',     label: 'ROAS',            peggioSeSale: false, fmt: v => `${(+v).toFixed(2)}x`, soglia: 30, serve: ['completo', 'acquisti'] },
  { key: 'cpa',      label: 'CPA',             peggioSeSale: true,  fmt: eur, soglia: 30, serve: ['completo', 'acquisti'] },
  { key: 'convRate', label: 'Conv. rate',      peggioSeSale: false, fmt: pct, soglia: 25, serve: ['completo', 'acquisti'] },
  { key: 'hookRate', label: 'Aggancio 2s',     peggioSeSale: false, fmt: pct, soglia: 25, serve: ['completo'] },
]

const media = (a) => (a.length ? a.reduce((s, v) => s + v, 0) / a.length : 0)
const gravita = (scarto) => (scarto >= 40 ? 'high' : scarto >= 25 ? 'medium' : 'low')
const peso = (s) => (s === 'high' ? 3 : s === 'medium' ? 2 : 1)

function anomalie(giorni, finestra, range, metriche) {
  const out = []
  for (let i = finestra; i < giorni.length; i++) {
    const oggi = giorni[i]
    if (oggi.date < range.since || oggi.date > range.until) continue
    const prima = giorni.slice(Math.max(0, i - finestra), i)
    for (const m of metriche) {
      // null = non calcolabile quel giorno (es. CPA senza acquisti): non e' uno zero, si salta.
      if (oggi[m.key] == null) continue
      const ora = Number(oggi[m.key])
      const rif = media(prima.map(d => Number(d[m.key] ?? 0)).filter(v => v > 0))
      if (!rif) continue
      const scarto = ((ora - rif) / rif) * 100
      if (Math.abs(scarto) < m.soglia) continue
      if (m.peggioSeSale ? scarto <= 0 : scarto >= 0) continue
      out.push({
        id: `${oggi.date}-${m.key}`,
        date: oggi.date,
        metric: m.label,
        metric_key: m.key,
        title: `TikTok · ${m.label} ${scarto > 0 ? '+' : ''}${scarto.toFixed(0)}% (${oggi.date})`,
        current: ora,
        baseline: +rif.toFixed(2),
        current_fmt: m.fmt(ora),
        baseline_fmt: m.fmt(rif),
        deviation_pct: +scarto.toFixed(1),
        severity: gravita(Math.abs(scarto)),
        higher_is_worse: m.peggioSeSale,
        cause: CAUSA[m.key] || 'Variazione anomala da indagare',
        suggestion: MOSSA[m.key] || 'Indaga la causa guardando campagne e inserzioni',
      })
    }
  }
  return out.sort((a, b) => (a.date !== b.date ? b.date.localeCompare(a.date) : peso(b.severity) - peso(a.severity)))
}

const CAUSA = {
  cpm: 'Asta più cara (stagionalità, concorrenti) o pubblico troppo stretto',
  ctr: 'Video che non spinge al clic: invito all\'azione debole o offerta poco chiara',
  cpc: 'CPM più alto insieme a un CTR più basso: il clic costa di più',
  roas: 'Traffico meno qualificato o inserzioni vincenti in calo',
  cpa: 'Meno acquisti a parità di spesa: pagina di arrivo, offerta o pubblico',
  convRate: 'Chi clicca compra meno: pagina di arrivo, prezzo o intenzione del pubblico',
  hookRate: 'I primi 2 secondi non fermano più lo scorrimento: video visti troppe volte',
}
const MOSSA = {
  cpm: 'Allarga il pubblico e controlla quante volte lo stesso utente vede l\'inserzione',
  ctr: 'Prova nuovi video con l\'offerta detta subito e un invito all\'azione esplicito',
  cpc: 'Guarda in TikTok Detail quali gruppi hanno il CPC più alto e sposta budget',
  roas: 'Ordina TikTok Detail per spesa: spegni ciò che spende senza acquisti',
  cpa: 'Controlla pagina di arrivo e carrello, poi i gruppi col CPA più alto',
  convRate: 'Verifica che la pagina di arrivo dica la stessa cosa del video',
  hookRate: 'Rifai l\'apertura dei video: nuove prime inquadrature, stesso contenuto',
}

function riassunto(alerts) {
  const out = { high: 0, medium: 0, low: 0, total: alerts.length }
  for (const a of alerts) out[a.severity] = (out[a.severity] || 0) + 1
  return out
}

// Proposte: poche, e solo quando lo stesso segnale si ripete.
function proposte(alerts, nelPeriodo) {
  const out = []
  const conta = (k) => alerts.filter(a => a.metric_key === k).length
  const spesaMedia = nelPeriodo.length ? nelPeriodo.reduce((s, d) => s + d.spend, 0) / nelPeriodo.length : 0
  const roas = conta('roas'), cpa = conta('cpa'), aggancio = conta('hookRate'), ctr = conta('ctr')

  if (roas >= 1 || cpa >= 1) {
    const stima = Math.round(spesaMedia * 0.2 * Math.max(roas, cpa))
    out.push({
      id: 'roas-cpa',
      priority: roas + cpa >= 3 ? 'high' : 'medium',
      title: 'Resa di TikTok in calo',
      what: 'Rivedi campagne e gruppi che spendono senza acquisti.',
      why: `${roas} segnalazioni sul ROAS e ${cpa} sul CPA: la spesa rende meno.${stima > 0 ? ` Stima della spesa a rischio: €${stima}.` : ''}`,
      how: [
        'Apri TikTok Detail e ordina per spesa',
        'Spegni o riduci i gruppi con CPA molto sopra la media',
        'Sposta il budget sulle inserzioni con acquisti nel periodo',
      ],
    })
  }
  if (aggancio >= 1 || ctr >= 1) {
    out.push({
      id: 'aggancio-ctr',
      priority: aggancio + ctr >= 3 ? 'high' : 'medium',
      title: 'Video che agganciano meno',
      what: 'Servono video nuovi, a partire dai primi 2 secondi.',
      why: `${aggancio} segnalazioni sull'aggancio a 2 secondi e ${ctr} sul CTR: le creatività sono stanche.`,
      how: [
        'Apri TikTok Creative e ordina per aggancio',
        'Rifai l\'apertura dei video con più spesa e aggancio in calo',
        'Carica varianti nuove nei gruppi che già convertono',
      ],
    })
  }
  return out
}
