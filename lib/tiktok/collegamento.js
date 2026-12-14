import { getTenantCreds, getEffectiveTenantId, invalidateTenantCache } from '../tenant/credentials'

// Collegamento TikTok del WORKSPACE EFFETTIVO, per le route di Integrazioni.
//
// Le credenziali risolte restano in memoria due minuti PER ISTANZA serverless.
// Subito dopo «Collega» il pop-up di scelta dell'account puo' finire su
// un'istanza che ha ancora in memoria il workspace senza TikTok: direbbe «non
// collegato» a chi ha appena collegato. Quindi, se il token manca, si butta la
// memoria di questa istanza e si rilegge una volta dal database.
export async function collegamentoTikTok() {
  let creds = await getTenantCreds()
  if (!creds?.tiktok?.accessToken) {
    const uid = await getEffectiveTenantId().catch(() => null)
    if (uid) { invalidateTenantCache(uid); creds = await getTenantCreds() }
  }
  return creds?.tiktok || {}
}
