export const dynamic = 'force-dynamic'

import { NextResponse } from 'next/server'
import { getEffectiveTenantId, invalidateTenantCache } from '../../../../lib/tenant/credentials'
import { collegamentoTikTok } from '../../../../lib/tiktok/collegamento'
import { NANGO_INTEGRATIONS, setNangoMetadata } from '../../../../lib/tenant/nango'
import { infoInserzionisti } from '../../../../lib/tiktok/api'

// Salva l'account pubblicitario TikTok scelto per il WORKSPACE EFFETTIVO.
// La scelta vive nei metadati della connection Nango, insieme a nome, valuta e
// fuso dell'account: sono dati di QUEL collegamento, e cosi' non serve nessuna
// colonna nuova su companies.
export async function POST(req) {
  const userId = await getEffectiveTenantId()
  if (!userId) return NextResponse.json({ error: 'Non autenticato' }, { status: 401 })

  let body = {}
  try { body = await req.json() } catch {}
  const advertiserId = String(body.advertiserId || '').trim()
  if (!/^\d{5,25}$/.test(advertiserId)) return NextResponse.json({ error: 'advertiserId non valido' }, { status: 400 })

  const tt = await collegamentoTikTok()
  if (!tt.accessToken || !tt.connectionId) return NextResponse.json({ error: 'TikTok non collegato' }, { status: 400 })
  // Solo un account che il cliente ha autorizzato al consenso.
  if (!(tt.advertiserIds || []).map(String).includes(advertiserId)) {
    return NextResponse.json({ error: 'Account non autorizzato per questo collegamento' }, { status: 403 })
  }

  // Nome, valuta e fuso: se TikTok non risponde si salva comunque la scelta —
  // l'account resta utilizzabile, mancano solo le etichette.
  let info = null
  try { info = (await infoInserzionisti(tt.accessToken, [advertiserId]))[0] || null } catch {}

  const esito = await setNangoMetadata({
    integrationId: NANGO_INTEGRATIONS.tiktok,
    connectionId: tt.connectionId,
    metadata: {
      advertiser_id: advertiserId,
      advertiser_name: info?.name || null,
      currency: info?.currency || null,
      timezone: info?.timezone || null,
    },
  })
  if (!esito.ok) return NextResponse.json({ error: esito.error || 'Errore salvataggio' }, { status: 502 })

  invalidateTenantCache(userId)
  return NextResponse.json({ ok: true, advertiserId, name: info?.name || null, currency: info?.currency || null, timezone: info?.timezone || null })
}
