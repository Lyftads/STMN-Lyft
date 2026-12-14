export const dynamic = 'force-dynamic'
export const maxDuration = 60

import { NextResponse } from 'next/server'
import { withTenantContext, getTikTok } from '../../../lib/tenant/credentials'
import { swrSnapshot } from '../../../lib/cache/swr'
import { getRange } from '../../../lib/metaRange'
import { report, periodoPrecedente, vuoto, chiudi } from '../../../lib/tiktok/api'

// ============================================================================
//  TikTok KPI — endpoint della tab TikTok KPI (gemella di /api/google-kpi) e
//  fonte unica della spesa TikTok per il resto dell'app.
//
//  Multi-tenant: token e account pubblicitario del workspace via getTikTok().
//
//  Ritorna:
//   - totals / prevTotals: { spend, convValue, conversions, impressions, clicks,
//                            roas, cpa, cpm, ctr, cpc, convRate, hookRate… }
//   - daily: [{ date, ...stessi campi }]
//   - currency, timezone: quelli dell'ACCOUNT pubblicitario (i giorni del
//     report sono nel suo fuso, gli importi nella sua valuta)
//   - livelloMetriche: 'completo' | 'acquisti' | 'minimo' — con 'minimo'
//     TikTok non ha dato gli acquisti: la pagina lo dichiara, non mostra zeri.
//
//  Come per Google, le "conversioni" sono i soli ACQUISTI (complete_payment).
//
//  GET ?preset=last_7d   |   ?preset=custom&since=YYYY-MM-DD&until=YYYY-MM-DD
// ============================================================================

const zero = () => chiudi(vuoto())

export async function GET(req) {
  return withTenantContext(req, async () => {
    const tt = getTikTok()
    if (!tt.accessToken || !tt.advertiserId) {
      return NextResponse.json({
        configured: false,
        // collegato ma senza account scelto: la pagina manda a scegliere l'account, non a ricollegare
        connected: !!tt.accessToken,
        totals: zero(), prevTotals: zero(), daily: [],
      })
    }

    const { searchParams } = new URL(req.url)
    const preset = searchParams.get('preset') || 'last_28d'
    const range = getRange(preset, searchParams)
    const prevRange = periodoPrecedente(range)
    const base = { token: tt.accessToken, advertiserId: tt.advertiserId, livello: 'advertiser' }
    const conto = { account: tt.advertiserName || null, currency: tt.currency || null, timezone: tt.timezone || null }

    // L'account entra nella chiave: cambiando account non si serve lo snapshot del vecchio.
    return swrSnapshot(req, { tab: `tiktokKpi1:${tt.advertiserId}`, compute: async () => {
      try {
        const [cur, prev] = await Promise.all([
          report({ ...base, ...range, perGiorno: true }),
          report({ ...base, ...prevRange, perGiorno: false }),
        ])
        return {
          configured: true, preset, range, prevRange, ...conto,
          totals: cur.totale, prevTotals: prev.totale, daily: cur.giorni,
          livelloMetriche: cur.livelloMetriche,
          updatedAt: new Date().toISOString(),
        }
      } catch (err) {
        return {
          __noCache: true,
          configured: true, preset, range, prevRange, ...conto,
          totals: zero(), prevTotals: zero(), daily: [],
          error: String(err?.message || err), errorCode: err?.code ?? null,
        }
      }
    } })
  })
}
