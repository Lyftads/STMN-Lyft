export const dynamic = 'force-dynamic'
export const maxDuration = 60

import { NextResponse } from 'next/server'
import { withTenantContext, getTikTok } from '../../../lib/tenant/credentials'
import { getRange } from '../../../lib/metaRange'
import { swrSnapshot } from '../../../lib/cache/swr'
import { report, anagrafica, periodoPrecedente, vuoto, chiudi } from '../../../lib/tiktok/api'

// ============================================================================
//  TikTok Detail — gerarchia TikTok Ads (gemella di /api/google-detail).
//   level=campaigns                  → campagne
//   level=adgroups & campaign_id=X   → gruppi di annunci della campagna
//   level=ads & adgroup_id=X         → inserzioni del gruppo
//
//  Ogni livello unisce DUE letture: l'anagrafica (nome, stato, budget) e il
//  report del periodo (metriche). A livello campagne l'unione e' completa: una
//  campagna che ha speso ma non compare nell'anagrafica (campagne automatiche
//  che TikTok elenca altrove) resta in tabella col nome che arriva dal report,
//  altrimenti la somma delle righe non tornerebbe con la spesa dell'account.
//
//  GET ?preset=last_7d&level=campaigns
// ============================================================================

const zero = () => chiudi(vuoto())
const soloCifre = (v) => (/^\d{1,25}$/.test(String(v || '')) ? String(v) : null)

function riga(base, m) {
  const x = m || zero()
  return {
    ...base,
    spend: x.spend, impressions: x.impressions, clicks: x.clicks,
    conversions: x.conversions, convValue: x.convValue,
    roas: x.roas, cpa: x.cpa, ctr: x.ctr, cpc: x.cpc, convRate: x.convRate,
    views2s: x.views2s, hookRate: x.hookRate, holdRate: x.holdRate,
  }
}

export async function GET(req) {
  return withTenantContext(req, async () => {
    const tt = getTikTok()
    if (!tt.accessToken || !tt.advertiserId) {
      return NextResponse.json({ ok: false, configured: false, connected: !!tt.accessToken, rows: [], summary: zero() })
    }

    const { searchParams } = new URL(req.url)
    const preset = searchParams.get('preset') || 'last_28d'
    const level = searchParams.get('level') || 'campaigns'
    const campaignId = soloCifre(searchParams.get('campaign_id'))
    const adgroupId = soloCifre(searchParams.get('adgroup_id'))
    const range = getRange(preset, searchParams)
    const prevRange = periodoPrecedente(range)
    const base = { token: tt.accessToken, advertiserId: tt.advertiserId }
    const conto = { account: tt.advertiserName || null, currency: tt.currency || null, timezone: tt.timezone || null }

    // Solo il livello campagne (la prima apertura) e' in cache; le discese sono
    // a richiesta e hanno troppe combinazioni.
    return swrSnapshot(req, { tab: `tiktokDetail1:${tt.advertiserId}`, cacheable: level === 'campaigns', compute: async () => {
      try {
        let rows = []
        let livelloMetriche = null
        let troncato = false

        if (level === 'campaigns') {
          const [rep, elenco] = await Promise.all([
            report({ ...base, livello: 'campaign', ...range }),
            anagrafica({ ...base, tipo: 'campaign' }),
          ])
          livelloMetriche = rep.livelloMetriche; troncato = rep.troncato
          const visti = new Set()
          for (const c of elenco) {
            if (c.status === 'REMOVED' && !rep.righe.has(c.id)) continue // eliminata e senza spesa nel periodo
            visti.add(c.id)
            rows.push(riga({ id: c.id, level: 'campaign', name: c.name || `Campagna ${c.id}`, status: c.status, budget: c.budget, objective: c.objective, has_children: true }, rep.righe.get(c.id)))
          }
          for (const [id, m] of rep.righe) {
            if (visti.has(id)) continue
            // Ha metriche ma non e' nell'anagrafica: resta visibile, senza stato e senza discesa.
            rows.push(riga({ id, level: 'campaign', name: m.name || `Campagna ${id}`, status: '', budget: null, has_children: false, fuoriAnagrafica: true }, m))
          }
        } else if (level === 'adgroups' || level === 'ads') {
          const figli = level === 'adgroups'
          const padre = figli ? campaignId : adgroupId
          if (!padre) return { __noCache: true, ok: false, error: figli ? 'campaign_id mancante' : 'adgroup_id mancante' }
          const [rep, elenco] = await Promise.all([
            report({ ...base, livello: figli ? 'adgroup' : 'ad', ...range }),
            anagrafica({ ...base, tipo: figli ? 'adgroup' : 'ad', filtro: figli ? { campaign_ids: [padre] } : { adgroup_ids: [padre] } }),
          ])
          livelloMetriche = rep.livelloMetriche; troncato = rep.troncato
          for (const e of elenco) {
            // Il filtro e' gia' chiesto a TikTok; si ricontrolla qui perche' un
            // filtro ignorato riempirebbe la campagna con i figli di tutte le altre.
            if (figli ? (e.campaign_id && e.campaign_id !== padre) : (e.adgroup_id && e.adgroup_id !== padre)) continue
            const m = rep.righe.get(e.id)
            // Senza attivita' nel periodo si tengono solo quelli accesi.
            if (!m && e.status !== 'ENABLED') continue
            rows.push(riga(figli
              ? { id: e.id, level: 'adgroup', name: e.name || `Gruppo ${e.id}`, status: e.status, budget: e.budget, campaign_id: padre, has_children: true }
              : { id: e.id, level: 'ad', name: e.name || `Inserzione ${e.id}`, status: e.status, budget: null, adgroup_id: padre, has_children: false }, m))
          }
        } else {
          return { __noCache: true, ok: false, error: `level non valido: ${level}` }
        }

        rows.sort((a, b) => b.spend - a.spend)

        let summary = zero(), previousSummary = zero(), dailySeries = []
        if (level === 'campaigns') {
          // Totale e serie giornaliera dal livello ACCOUNT: e' lo stesso numero
          // della tab KPI, e non dipende da quali campagne sono in elenco.
          const [cur, prev] = await Promise.all([
            report({ ...base, livello: 'advertiser', ...range, perGiorno: true }),
            report({ ...base, livello: 'advertiser', ...prevRange }).catch(() => null),
          ])
          summary = riga({}, cur.totale)
          previousSummary = prev ? riga({}, prev.totale) : zero()
          dailySeries = cur.giorni.map(d => ({ date: d.date, spend: d.spend, conversions: d.conversions, convValue: d.convValue, roas: d.roas, cpa: d.cpa, ctr: d.ctr, hookRate: d.hookRate }))
        }

        return {
          ok: true, configured: true, preset, level, range, prevRange, ...conto,
          rows, summary, previousSummary, dailySeries,
          livelloMetriche, troncato,
          updatedAt: new Date().toISOString(),
        }
      } catch (err) {
        return { __noCache: true, ok: false, configured: true, ...conto, error: String(err?.message || err), errorCode: err?.code ?? null, rows: [], summary: zero() }
      }
    } })
  })
}
