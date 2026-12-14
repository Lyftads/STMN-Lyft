import { NextResponse } from 'next/server'
import { withTenantContext, getTikTok } from '../../../lib/tenant/credentials'
import { oggiNegozio, piuGiorni } from '../../../lib/periodi'
import { report } from '../../../lib/tiktok/api'

export const dynamic = 'force-dynamic'
export const maxDuration = 30

// ============================================================================
//  /api/tiktok — spesa TikTok Ads per i conti comuni (MER, CAC, utile, P&L)
// ============================================================================
//  Gemella di /api/google: la Dashboard e le tab Weekly/Monthly/Quarter/Year
//  la leggono per sommare la spesa TikTok a quella di Meta e Google.
//    monthly: [{ month: 'YYYY-MM', spend, impressions, clicks, conversions, convValue }]  (12 mesi)
//    daily:   [{ date, spend, … }]                                                        (ultimi 100 giorni)
//  Niente cache, come /api/google: su «Oggi» la spesa deve essere quella di adesso.
//  ?since=YYYY-MM-DD allunga la lettura oltre l'anno (fino a 25 mesi): serve alla
//  tab LTV, che divide la spesa di tutta la finestra per i clienti nuovi.
//
//  Se TikTok non risponde la route lo DICE (configured: true, error): chi la
//  legge non deve scambiare «non lo so» per «zero spesa».
// ============================================================================

const r2 = (n) => Math.round((Number(n) || 0) * 100) / 100

export async function GET(req) {
  return withTenantContext(req, async () => {
    const tt = getTikTok()
    if (!tt.accessToken || !tt.advertiserId) {
      return NextResponse.json({ configured: false, connected: !!tt.accessToken, totalSpend: 0, monthly: [], daily: [] })
    }
    const until = oggiNegozio()
    const chiesto = new URL(req.url).searchParams.get('since')
    const limite = piuGiorni(until, -760)
    const since = (chiesto && /^\d{4}-\d{2}-\d{2}$/.test(chiesto) && chiesto >= limite && chiesto <= until) ? chiesto : piuGiorni(until, -365)
    try {
      const rep = await report({ token: tt.accessToken, advertiserId: tt.advertiserId, livello: 'advertiser', since, until, perGiorno: true, insieme: 3 })
      const giorno = (d) => ({ date: d.date, spend: r2(d.spend), impressions: d.impressions, clicks: d.clicks, conversions: r2(d.conversions), convValue: r2(d.convValue) })
      const mesi = {}
      for (const d of rep.giorni) {
        const m = d.date.slice(0, 7)
        if (!mesi[m]) mesi[m] = { spend: 0, impressions: 0, clicks: 0, conversions: 0, convValue: 0 }
        mesi[m].spend += d.spend; mesi[m].impressions += d.impressions; mesi[m].clicks += d.clicks
        mesi[m].conversions += d.conversions; mesi[m].convValue += d.convValue
      }
      const monthly = Object.entries(mesi).sort(([a], [b]) => a.localeCompare(b))
        .map(([month, d]) => ({ month, spend: r2(d.spend), impressions: d.impressions, clicks: d.clicks, conversions: r2(d.conversions), convValue: r2(d.convValue) }))
      const da = piuGiorni(until, -100)
      return NextResponse.json({
        configured: true,
        account: tt.advertiserName || null, currency: tt.currency || null, timezone: tt.timezone || null,
        totalSpend: r2(rep.totale.spend),
        monthly,
        daily: rep.giorni.filter(d => d.date >= da).map(giorno),
        livelloMetriche: rep.livelloMetriche,
        updatedAt: new Date().toISOString(),
      })
    } catch (err) {
      return NextResponse.json({
        configured: true, error: String(err?.message || err), errorCode: err?.code ?? null,
        totalSpend: 0, monthly: [], daily: [],
      }, { status: 502 })
    }
  })
}
