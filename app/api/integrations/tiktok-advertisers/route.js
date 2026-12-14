export const dynamic = 'force-dynamic'

import { NextResponse } from 'next/server'
import { getEffectiveTenantId } from '../../../../lib/tenant/credentials'
import { collegamentoTikTok } from '../../../../lib/tiktok/collegamento'
import { infoInserzionisti } from '../../../../lib/tiktok/api'

// Elenca gli account pubblicitari TikTok che il cliente ha autorizzato al
// momento del consenso (TikTok li consegna insieme al token: Nango li tiene in
// credentials.raw.advertiser_ids), con nome, valuta e fuso letti da TikTok.
// Serve al pop-up di scelta dell'account e a verificare che il token risponda.
export async function GET() {
  const userId = await getEffectiveTenantId()
  if (!userId) return NextResponse.json({ error: 'Non autenticato', accounts: [] }, { status: 401 })
  const tt = await collegamentoTikTok()
  if (!tt.accessToken) return NextResponse.json({ error: 'TikTok non collegato', accounts: [] })

  const ids = [...new Set([...(tt.advertiserIds || []), tt.advertiserId].filter(Boolean).map(String))]
  if (!ids.length) {
    return NextResponse.json({ accounts: [], currentAdvertiserId: null, error: 'Nessun account pubblicitario autorizzato: ricollega TikTok e seleziona almeno un account.' })
  }
  try {
    const info = await infoInserzionisti(tt.accessToken, ids)
    const byId = new Map(info.map(a => [a.id, a]))
    // Un account autorizzato di cui TikTok non restituisce la scheda resta in
    // elenco col solo id: sparire dall'elenco lo renderebbe introvabile.
    const accounts = ids.map(id => byId.get(id) || { id, name: `Account ${id}`, company: null, currency: null, timezone: null, status: null })
    return NextResponse.json({ accounts, count: accounts.length, currentAdvertiserId: tt.advertiserId || null })
  } catch (e) {
    return NextResponse.json({ accounts: [], currentAdvertiserId: tt.advertiserId || null, error: e?.message || 'Errore TikTok', code: e?.code ?? null })
  }
}
