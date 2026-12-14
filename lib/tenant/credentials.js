import { AsyncLocalStorage } from 'node:async_hooks'
import { cookies } from 'next/headers'
import { NextResponse } from 'next/server'
import { getServerSupabase, getAdminSupabase } from '../supabase/server'
import { getNangoToken, getNangoConnection, NANGO_INTEGRATIONS } from './nango'
import { isBillingLocked, BILLING_LOCK_ALLOW } from './billingLock'

// Blocco duro abbonamento scaduto: 402 su ogni route dati che passa da
// withTenantContext, tranne quelle necessarie per pagare/gestire l'account
// (BILLING_LOCK_ALLOW). Cron e anonimi (userId null) non vengono toccati.
// Fail-open: qualsiasi errore qui → nessun blocco. Vedi lib/tenant/billingLock.js.
async function billingLock402(req, userId) {
  if (!userId) return null
  try {
    const path = new URL(req.url).pathname
    if (BILLING_LOCK_ALLOW.some(p => path.startsWith(p))) return null
    if (await isBillingLocked(userId)) {
      return NextResponse.json({ error: 'subscription_expired', locked: true }, { status: 402 })
    }
  } catch {}
  return null
}

// ============================================================================
//  Tenant Credentials Helper — multi-tenant SaaS resolver.
//
//  Strategia: ogni route API che ha bisogno di credenziali integrazioni
//  (Shopify, Meta, GA4, Klaviyo) chiama getTenantCreds() per ottenere
//  prima quelle salvate sulla riga `companies` dell'utente loggato, e
//  fallback su env var solo se la company non ha valori popolati.
//
//  Questo permette:
//  - STMN (tenant beta, env var popolate) continua a funzionare senza
//    modifiche fino a quando popoliamo manualmente la sua riga companies.
//  - Nuovi tenant: appena il wizard di onboarding (Fase 3) salva le creds
//    nella riga companies, le route iniziano a leggerle da li' senza
//    altri cambi di codice.
//
//  IMPORTANTE: l'helper NON fa enforcement che le creds esistano —
//  ritorna null/undefined se nulla e' configurato, e la route decide
//  come gestire (errore 400, dato fittizio, etc).
// ============================================================================

// Cache in-memory: company row keyed by userId.
//
// La cache vive DENTRO la singola istanza serverless, e invalidateTenantCache
// svuota solo quella che sta servendo la richiesta. Con 30 minuti di TTL
// bastava che il ricollegamento di un provider finisse su un'istanza e la tab
// su un'altra: per mezz'ora l'app giurava che il provider non fosse collegato,
// mentre lo era. Successo il 10 set 2026 con Klaviyo ("KLAVIYO_API_KEY not
// configured" subito dopo un ricollegamento riuscito).
//
// 60 secondi: dentro una singola apertura di tab i colpi al DB restano
// tagliati quasi tutti, ma un cambio di integrazione si vede entro un minuto
// invece che entro mezz'ora.
const cache = new Map()
const TTL_MS = 60_000 // 1 min

function readCachedCompany(userId) {
  const hit = cache.get(userId)
  if (hit && hit.expiresAt > Date.now()) return hit.company
  return null
}

function setCachedCompany(userId, company) {
  cache.set(userId, { company, expiresAt: Date.now() + TTL_MS })
}

// Cache delle CREDS risolte (incl. token Nango) per ridurre il lavoro per
// richiesta: senza, ogni chiamata API in multi-tenant rifà lookup Supabase +
// fetch token Nango → latenza che aggrava throttle/timeout su route pesanti
// come /api/metrics. TTL breve: i token restano validi molto più a lungo.
const credsCache = new Map()
const CREDS_TTL_MS = 120_000 // 2 min

// Invalida la cache company + creds di un tenant (es. dopo aver collegato un provider).
export function invalidateTenantCache(userId) {
  if (userId) { cache.delete(userId); credsCache.delete(userId) }
  else { cache.clear(); credsCache.clear() }
}

// Risolve user_id corrente dalla sessione Supabase nei cookie.
// Ritorna null se non autenticato (route puo' decidere se fallback a env
// o restituire 401).
export async function getCurrentUserId() {
  try {
    const sb = getServerSupabase()
    const { data: { user } } = await sb.auth.getUser()
    return user?.id || null
  } catch {
    return null
  }
}

// ── Agency / multi-workspace ────────────────────────────────────────────────
// Cache dei workspace autorizzati per un'agency (anti-leak), TTL breve.
const memberCache = new Map() // agencyUid -> { ids:Set, at }
const MEMBER_TTL_MS = 60_000

// Cache del workspace di appartenenza di un collaboratore invitato (team_members).
const memberWsCache = new Map() // uid -> { wsId, at }

export function invalidateMembership(agencyUid) {
  if (agencyUid) { memberCache.delete(agencyUid); memberWsCache.delete(agencyUid) }
  else { memberCache.clear(); memberWsCache.clear() }
}

// Workspace di cui l'utente è MEMBRO invitato (team_members.workspace_id ≠ il
// proprio id). Owner/solo-user → null (nessuna riga su workspace altrui).
// Best-effort: errori DB → null (degrada al comportamento attuale, niente rischi).
async function memberWorkspaceId(uid) {
  const hit = memberWsCache.get(uid)
  if (hit && Date.now() - hit.at < MEMBER_TTL_MS) return hit.wsId
  let wsId = null
  try {
    const admin = getAdminSupabase()
    if (admin) {
      const { data } = await admin
        .from('team_members')
        .select('workspace_id')
        .eq('user_id', uid)
        .eq('status', 'active')
      for (const r of (data || [])) {
        if (r.workspace_id && r.workspace_id !== uid) { wsId = r.workspace_id; break }
      }
    }
  } catch {}
  memberWsCache.set(uid, { wsId, at: Date.now() })
  return wsId
}

// Ritorna il Set degli id autorizzati, oppure NULL se lo stato è IGNOTO
// (errore DB): il chiamante deve distinguere "non autorizzato" da "non so" —
// su "non so" NON si ricade mai su un'altra identità (fail-closed).
async function authorizedWorkspaceIds(agencyUid, { fresh = false } = {}) {
  const hit = memberCache.get(agencyUid)
  if (!fresh && hit && Date.now() - hit.at < MEMBER_TTL_MS) return hit.ids
  try {
    const admin = getAdminSupabase()
    if (!admin) return null
    const { data, error } = await admin.from('agency_clients').select('client_user_id').eq('agency_user_id', agencyUid)
    if (error) return null
    const ids = new Set()
    for (const r of (data || [])) ids.add(r.client_user_id)
    memberCache.set(agencyUid, { ids, at: Date.now() }) // cache solo risultati REALI
    return ids
  } catch {
    return null
  }
}

// Tenant "effettivo" = il workspace attivo scelto dall'agency (cookie
// `active_workspace`) SE autorizzato nel mapping agency_clients, altrimenti
// l'utente stesso. Non ci si fida MAI del cookie senza membership check →
// nessun cross-tenant leak (stesso principio dei gate di isolamento esistenti).
// Il workspace per cui va generato un report PROGRAMMATO, deciso senza la richiesta di una persona
// (lo usa il cron). Mai indovinato: un report col workspace sbagliato spedisce i numeri di un
// cliente alla casella di un altro.
//   · riga con workspace_id (salvato alla creazione dal 21 set 2026) → quello, SE chi l'ha creato
//     ci ha ancora accesso: e' il suo, ne e' membro attivo, o e' un'agenzia che lo ha fra i clienti;
//   · riga senza workspace_id → il workspace di chi l'ha creato, SOLO se e' uno: un'agenzia con
//     clienti puo' averlo creato dentro uno qualsiasi di loro → non si sa, si salta dicendolo.
// Ritorna { ws } oppure { ws: null, motivo }. Errore del database → null (fail-closed).
export async function workspaceDelReport(sched) {
  const uid = sched?.user_id
  if (!uid) return { ws: null, motivo: 'report senza autore' }
  const clienti = await authorizedWorkspaceIds(uid, { fresh: true })
  if (clienti === null) return { ws: null, motivo: 'accessi non leggibili (errore del database)' }
  const ws = sched.workspace_id || null
  if (ws) {
    if (ws === uid || clienti.has(ws)) return { ws }
    try {
      const admin = getAdminSupabase()
      if (!admin) return { ws: null, motivo: 'database non disponibile' }
      const { data, error } = await admin.from('team_members').select('workspace_id')
        .eq('user_id', uid).eq('workspace_id', ws).eq('status', 'active').limit(1)
      if (error) return { ws: null, motivo: 'accessi non leggibili (errore del database)' }
      if ((data || []).length) return { ws }
    } catch { return { ws: null, motivo: 'accessi non leggibili (errore del database)' } }
    return { ws: null, motivo: "chi l'ha creato non ha piu' accesso a quel workspace" }
  }
  if (clienti.size > 0) return { ws: null, motivo: 'creato da un\'agenzia prima che si salvasse il workspace: non si sa per quale cliente' }
  return { ws: (await memberWorkspaceId(uid)) || uid }
}

export async function getEffectiveTenantId() {
  const realUid = await getCurrentUserId()
  if (!realUid) return null
  let active = null
  try { active = cookies().get('active_workspace')?.value || null } catch {}
  // Agency: workspace attivo scelto via switcher, SE autorizzato (anti-leak).
  if (active && active !== realUid) {
    let ids = await authorizedWorkspaceIds(realUid)
    // Cache miss (es. workspace appena creato + cache stale su un'ALTRA istanza
    // serverless): ricontrolla a DB bypassando la cache PRIMA di ricadere
    // sull'owner — altrimenti il nuovo workspace mostrerebbe i dati di STMN.
    if (ids && !ids.has(active)) ids = await authorizedWorkspaceIds(realUid, { fresh: true })
    // Stato autorizzazioni IGNOTO (errore DB) → FAIL-CLOSED: meglio una
    // richiesta "non autenticata" transitoria che rispondere con l'identità
    // dell'owner mentre il cookie punta a un cliente (bug 22 lug: competitor
    // di STMN cacheati 6h sotto la chiave di Saracino).
    if (ids === null) return null
    if (ids.has(active)) return active
  }
  // Collaboratore invitato: i suoi DATI risolvono al workspace di cui è membro
  // (il proprietario). Owner/solo-user → memberWs null → resta sé stesso (invariato).
  const memberWs = await memberWorkspaceId(realUid)
  if (memberWs) return memberWs
  return realUid
}

// Legge l'intera riga companies dell'utente loggato.
// Usa admin client per bypassare RLS (lecito: stiamo gia' filtrando per
// user_id risolto dalla sessione autenticata, quindi non c'e' rischio di
// cross-tenant leak).
//
// Wrappato in try/catch: errori DB (timeout, rate limit, schema mismatch)
// NON devono mai rompere la route — degradiamo a "company null" → fallback
// su env var. Logghiamo per diagnostica.
async function getCompanyRow(userId) {
  if (!userId) return null
  // Cache hit: ritorna anche se valore e' null (significa "abbiamo gia'
  // controllato, non esiste riga"). readCachedCompany ritorna null sia su
  // miss che su valore null — distinguiamo con Map.has.
  if (cache.has(userId)) {
    const hit = cache.get(userId)
    if (hit.expiresAt > Date.now()) return hit.company
  }
  const admin = getAdminSupabase()
  if (!admin) return null
  try {
    const { data, error } = await admin
      .from('companies')
      .select('*')
      .eq('user_id', userId)
      .maybeSingle()
    if (error) {
      console.log('[tenant] companies fetch error:', error.message)
      setCachedCompany(userId, null) // cache anche il null per evitare retry storm
      return null
    }
    setCachedCompany(userId, data || null)
    return data || null
  } catch (e) {
    console.log('[tenant] companies fetch threw:', e?.message || e)
    setCachedCompany(userId, null)
    return null
  }
}

// Helper di lettura: ritorna il primo valore non-vuoto.
// Usata per "DB-first, env-fallback" in una riga sola.
const pick = (...vals) => vals.find(v => v != null && v !== '') || null

// ============================================================================
//  API pubblica — chiamala dalle route con: await getTenantCreds()
//
//  Ritorna un oggetto con tutte le credenziali risolte (DB-first, env-fallback)
//  + companyName + isBeta + userId per logging/multi-tenant context.
//
//  Esempio uso in una route:
//    const creds = await getTenantCreds()
//    if (!creds.shopify.storeUrl || !creds.shopify.adminToken) {
//      return NextResponse.json({ error: 'Shopify non configurato' }, { status: 400 })
//    }
//    const r = await fetch(`https://${creds.shopify.storeUrl}/admin/api/...`, {
//      headers: { 'X-Shopify-Access-Token': creds.shopify.adminToken }
//    })
// ============================================================================

export async function getTenantCreds(explicitWorkspaceId = null) {
  // Tenant effettivo: workspace attivo dell'agency (se autorizzato) o l'utente.
  // `explicitWorkspaceId` è usato SOLO da percorsi già autenticati lato server
  // (call vocale con token firmato): non arriva mai da input utente grezzo.
  const userId = explicitWorkspaceId || await getEffectiveTenantId()
  if (userId) {
    const hit = credsCache.get(userId)
    if (hit && hit.expiresAt > Date.now()) return hit.creds
  }
  const company = userId ? await getCompanyRow(userId) : null

  // ── Token via Nango (solo se il tenant ha una connection collegata) ──
  // company.nango_connection_id e' il connectionId del tenant su Nango.
  // Se la colonna non esiste ancora nello schema → undefined → nessuna
  // chiamata → comportamento invariato (STMN/env-only non toccati).
  // Mappa provider→connectionId salvata su companies.nango_connections (jsonb).
  // Fallback legacy: companies.nango_connection_id (singolo id condiviso).
  const conns = (company?.nango_connections && typeof company.nango_connections === 'object') ? company.nango_connections : {}
  const legacy = company?.nango_connection_id || null
  const connMeta    = conns[NANGO_INTEGRATIONS.meta]    || legacy || null
  const connKlaviyo = conns[NANGO_INTEGRATIONS.klaviyo] || legacy || null
  const connShopify = conns[NANGO_INTEGRATIONS.shopify] || null
  const connOmnisend  = conns[NANGO_INTEGRATIONS.omnisend]  || null
  const connMailchimp = conns[NANGO_INTEGRATIONS.mailchimp] || null
  const connTikTok = conns[NANGO_INTEGRATIONS.tiktok] || null
  let nangoMeta = null, nangoKlaviyo = null, nangoShopConn = null, nangoOmnisend = null, nangoMailConn = null, nangoTikTokConn = null
  if (connMeta || connKlaviyo || connShopify || connOmnisend || connMailchimp || connTikTok) {
    ;[nangoMeta, nangoKlaviyo, nangoShopConn, nangoOmnisend, nangoMailConn, nangoTikTokConn] = await Promise.all([
      connMeta    ? getNangoToken({ integrationId: NANGO_INTEGRATIONS.meta,    connectionId: connMeta }).catch(() => null)    : Promise.resolve(null),
      connKlaviyo ? getNangoToken({ integrationId: NANGO_INTEGRATIONS.klaviyo, connectionId: connKlaviyo }).catch(() => null) : Promise.resolve(null),
      // Shopify: serve l'INTERA connection (token + subdomain dello store).
      // timeout più alto: la fetch della connection Shopify su Nango è più lenta
      // (a 4s andava in timeout → storeUrl/token null → shopify non risolto).
      connShopify ? getNangoConnection({ integrationId: NANGO_INTEGRATIONS.shopify, connectionId: connShopify, timeoutMs: 9000 }).catch(() => null) : Promise.resolve(null),
      // Omnisend: auth via API-key su Nango → getNangoToken ritorna la apiKey.
      connOmnisend ? getNangoToken({ integrationId: NANGO_INTEGRATIONS.omnisend, connectionId: connOmnisend }).catch(() => null) : Promise.resolve(null),
      // Mailchimp: OAuth → serve token + datacenter (dc) dalla connection_config.
      connMailchimp ? getNangoConnection({ integrationId: NANGO_INTEGRATIONS.mailchimp, connectionId: connMailchimp }).catch(() => null) : Promise.resolve(null),
      // TikTok Ads: serve l'INTERA connection — token, elenco degli account
      // autorizzati al consenso (credentials.raw.advertiser_ids) e l'account
      // scelto, che sta nei metadati della connection (nessuna colonna su companies).
      connTikTok ? getNangoConnection({ integrationId: NANGO_INTEGRATIONS.tiktok, connectionId: connTikTok }).catch(() => null) : Promise.resolve(null),
    ])
  }
  const ttCred = nangoTikTokConn?.credentials || {}
  const ttMeta = (nangoTikTokConn?.metadata && typeof nangoTikTokConn.metadata === 'object') ? nangoTikTokConn.metadata : {}
  const ttIds = [ttCred.raw?.advertiser_ids, ttCred.advertiser_ids, ttCred.raw?.data?.advertiser_ids]
    .find(v => Array.isArray(v) && v.length) || []
  const nangoMailToken = nangoMailConn?.credentials?.access_token || null
  const nangoMailServer = nangoMailConn?.connection_config?.dc
    || nangoMailConn?.connection_config?.server
    || nangoMailConn?.connection_config?.['api-endpoint']
    || nangoMailConn?.metadata?.dc || null
  // Shopify via Nango: token OAuth + storeUrl ricavato dal subdomain salvato da Nango.
  const nangoShopToken = nangoShopConn?.credentials?.access_token || null
  const shopSub = nangoShopConn?.connection_config?.subdomain
    || nangoShopConn?.connection_config?.shop
    || nangoShopConn?.connection_config?.['shop-subdomain'] || null
  const nangoShopStore = shopSub
    ? (String(shopSub).includes('.myshopify') ? String(shopSub) : `${shopSub}.myshopify.com`)
    : null

  // ── Robustezza risoluzione Shopify (anti "Shopify not configured" intermittente)
  // Quando la connection Shopify si risolve via Nango, PERSISTIAMO token+store su
  // companies come fallback durevole. Così se una richiesta futura (istanza fredda)
  // va in timeout su Nango, getShopify usa comunque il valore persistito via
  // pick(nangoShopToken, company.shopify_admin_token, ...). Best-effort, non blocca.
  // Solo se cambiato (token Shopify OAuth è long-lived, non ruota). STMN usa env →
  // nangoShopToken è null → non entra qui, nessun impatto.
  if (userId && nangoShopToken && nangoShopStore &&
      (company?.shopify_admin_token !== nangoShopToken || company?.shopify_store_url !== nangoShopStore)) {
    try {
      const admin = getAdminSupabase()
      if (admin) admin.from('companies')
        .update({ shopify_admin_token: nangoShopToken, shopify_store_url: nangoShopStore })
        .eq('user_id', userId)
        .then(() => {}, () => {}) // fire-and-forget
    } catch {}
  }

  // ── Isolamento multi-tenant (anti data-leak) ───────────────────────────
  // Le env var (SHOPIFY_*, META_*, KLAVIYO_*, GOOGLE_REFRESH_TOKEN, GA4_*)
  // contengono le credenziali di STMN, il tenant beta/owner. Devono poter
  // fare da fallback SOLO per l'azienda owner (is_beta=true). Per QUALSIASI
  // altro tenant le env NON vanno mai esposte: se la sua riga companies non
  // ha quella credenziale (non l'ha ancora collegata), resta null → la route
  // mostra "non configurato"/onboarding, MAI i dati di STMN.
  //
  // Eccezioni che restano condivise (sono config a livello di APP, non dati
  // di un tenant): google_client_id/secret = app OAuth Lyft usata da tutti
  // per il flusso di connessione; meta graphVersion = versione API globale.
  const isOwner = company?.is_beta === true
  const envT = (v) => (isOwner ? (v ?? null) : null) // env solo per l'owner

  const creds = {
    userId,
    companyName: company?.company_name || null,
    isBeta: company?.is_beta === true,

    shopify: {
      // Priorita': Nango (OAuth one-click, refresh gestito) → token manuale salvato → env (solo owner).
      storeUrl:   pick(nangoShopStore, company?.shopify_store_url,   envT(process.env.SHOPIFY_STORE_URL)),
      adminToken: pick(nangoShopToken, company?.shopify_admin_token, envT(process.env.SHOPIFY_ADMIN_TOKEN)),
    },

    meta: {
      // Priorita': token Nango (refresh gestito) → token salvato → env (solo owner).
      // META_ACCESS_TOKEN ha alias storici nel codebase (FACEBOOK_*, FB_*)
      accessToken: pick(
        nangoMeta,
        company?.meta_access_token,
        envT(process.env.META_ACCESS_TOKEN),
        envT(process.env.FACEBOOK_ACCESS_TOKEN),
        envT(process.env.FB_ACCESS_TOKEN),
      ),
      adAccountId: pick(company?.meta_account_id, envT(process.env.META_AD_ACCOUNT_ID)),
      // Graph version e' globale (versione API Meta), non per-tenant → condivisa
      graphVersion: process.env.META_GRAPH_VERSION || 'v20.0',
      // Consente alle route di usare la catena env Meta (multi-account STMN)
      // SOLO per l'owner. Per i tenant non-owner restano i loro account.
      allowEnv: isOwner,
    },

    google: {
      // Client ID/Secret = app OAuth Lyft, condivisa da tutti i tenant per il
      // flusso di connessione (NON sono un dato del cliente) → fallback env ok.
      clientId:     pick(company?.google_client_id,     process.env.GOOGLE_CLIENT_ID),
      clientSecret: pick(company?.google_client_secret, process.env.GOOGLE_CLIENT_SECRET),
      // Refresh token e' SEMPRE per-tenant (e' la chiave che permette accesso
      // ai dati GA4 dell'azienda specifica) → env solo per l'owner.
      refreshToken: pick(company?.google_refresh_token, envT(process.env.GOOGLE_REFRESH_TOKEN)),
      ga4PropertyId: pick(company?.ga4_property_id, envT(process.env.GA4_PROPERTY_ID)),
      // Sito Search Console scelto dal cliente (per-tenant) → usa lo stesso
      // refresh token Google (scope webmasters.readonly). env solo per l'owner.
      gscSiteUrl: pick(company?.gsc_site_url, envT(process.env.GSC_SITE_URL)),
      // Google Ads account (per-tenant). Developer token resta shared (env).
      adsCustomerId: pick(company?.google_ads_customer_id, envT(process.env.GOOGLE_ADS_CUSTOMER_ID)),
      adsMccId: pick(company?.google_ads_mcc_id, envT(process.env.GOOGLE_ADS_MCC_ID)),
      // Account Merchant Center del cliente (per-tenant). La chiave dell'account di servizio resta
      // condivisa, come il developer token di Google Ads: e' l'identificativo dell'ACCOUNT che deve
      // essere di chi guarda, o il primo cliente che accende i Prezzi vede quelli di un altro.
      merchantCenterId: pick(company?.merchant_center_id, envT(process.env.MERCHANT_CENTER_ID)),
    },

    klaviyo: {
      apiKey: pick(nangoKlaviyo, company?.klaviyo_api_key, envT(process.env.KLAVIYO_API_KEY)),
      // Se il token arriva da Nango è un access token OAuth → header Bearer.
      isOAuth: !!nangoKlaviyo,
    },

    // Provider email-marketing aggiuntivi (stessa tab "Email Marketing").
    omnisend: {
      apiKey: pick(nangoOmnisend, company?.omnisend_api_key, envT(process.env.OMNISEND_API_KEY)),
    },
    mailchimp: {
      accessToken: pick(nangoMailToken, company?.mailchimp_access_token, envT(process.env.MAILCHIMP_ACCESS_TOKEN)),
      server: pick(nangoMailServer, company?.mailchimp_server, envT(process.env.MAILCHIMP_SERVER)),
    },

    // TikTok Ads: token dalla connection Nango (non scade, niente refresh) e
    // account pubblicitario scelto dal cliente nei metadati della connection.
    // Le env valgono solo per l'owner, come per Meta.
    tiktok: {
      accessToken: pick(ttCred.access_token, envT(process.env.TIKTOK_ACCESS_TOKEN)),
      advertiserId: pick(ttMeta.advertiser_id, envT(process.env.TIKTOK_ADVERTISER_ID)),
      advertiserIds: ttIds.map(String),
      advertiserName: ttMeta.advertiser_name || null,
      currency: ttMeta.currency || null,
      timezone: ttMeta.timezone || null,
      connectionId: connTikTok,
    },
  }

  // Provider email attivo del tenant (per la tab "Email Marketing"). Priorità:
  // Klaviyo (storico) → Omnisend → Mailchimp. null = nessuno collegato.
  creds.emailProvider = creds.klaviyo.apiKey ? 'klaviyo'
    : creds.omnisend.apiKey ? 'omnisend'
    : creds.mailchimp.accessToken ? 'mailchimp'
    : null

  // TTL adattivo: se le creds risultano "vuote/incomplete" (nessuna integrazione
  // risolta, OPPURE una connection Nango configurata ma non risolta = timeout
  // transitorio), cache BREVE (15s) così un cliente appena collegato vede i dati
  // quasi subito. La cache è in-memory per-istanza serverless (l'invalidazione
  // non si propaga a tutte le istanze): col TTL lungo restava stantia ~2 min.
  if (userId) {
    const anyResolved = !!(creds.shopify.adminToken || creds.meta.accessToken || creds.klaviyo.apiKey || creds.google.refreshToken)
    const shopifyPending = !!(connShopify && !nangoShopToken) // configurata ma non risolta
    const ttl = (anyResolved && !shopifyPending) ? CREDS_TTL_MS : 15_000
    credsCache.set(userId, { creds, expiresAt: Date.now() + ttl })
  }
  return creds
}

// ============================================================================
//  AsyncLocalStorage — contesto richiesta per le route con tanti helper
//
//  Pattern: la route fa await withTenantContext(req, async () => { ...lavoro... })
//  e poi qualsiasi helper chiamato dentro puo' leggere le creds del tenant
//  corrente tramite getShopify() / getMeta() / getGoogle() / getKlaviyo()
//  senza dover ricevere creds come parametro (utile per file con 30+ call
//  site come /api/metrics).
//
//  Fuori dal contesto (es. test, helper isolato), i getter fallback su env.
//  Safe per concorrenza: ALS isola lo store per ogni catena async.
// ============================================================================

const tenantStore = new AsyncLocalStorage()

// Wrappa il body di una route in un contesto tenant.
//
// MODALITA':
// - default (env-only): NON fa lookup Supabase, usa creds direttamente
//   da env. Zero overhead per il tenant beta (STMN). Comportamento
//   identico al codice pre-Fase 2.
// - multi-tenant (LYFT_MULTI_TENANT=true su Vercel): fa lookup
//   companies row per risolvere creds DB-first con env fallback.
//   Da attivare quando un secondo tenant si registra e popola le sue
//   credenziali nella riga companies.
//
// Defensive: in modalita' multi-tenant se getTenantCreds() fallisce per
// qualsiasi motivo (Supabase down, network blip), cadiamo su env-only
// invece di propagare l'errore. STMN continua a funzionare anche se
// Supabase ha un hiccup.
// Riconosce una richiesta proveniente da un job cron interno autorizzato.
// Vercel cron diretti → header 'authorization: Bearer <CRON_SECRET>'.
// Fetch interni (auto-scan, scheduled-reports) → 'x-internal-cron: <CRON_SECRET>'.
// Se CRON_SECRET non e' impostata → mai autorizzato (fail-safe).
// JARVIS_SECRET: chiave separata per Ehy Jarvis (l'assistente di Marino), con gli stessi
// permessi dei job cron. Si revoca cancellandola su Vercel senza toccare CRON_SECRET.
export function isAuthorizedCron(req) {
  try {
    const segreti = [process.env.CRON_SECRET, process.env.JARVIS_SECRET].filter(Boolean)
    if (!segreti.length) return false
    const h = req?.headers
    if (!h || typeof h.get !== 'function') return false
    const auth = h.get('authorization'), interno = h.get('x-internal-cron')
    return segreti.some(s => auth === `Bearer ${s}` || interno === s)
  } catch {
    return false
  }
}


// Header 'x-lyft-call-ws': token HMAC emesso da signed-url e inoltrato dai tool
// durante una call. Vale come autenticazione SOLO per risolvere il workspace.
function verifyCallWorkspace(req) {
  try {
    const h = req?.headers
    if (!h || typeof h.get !== 'function') return null
    const tok = h.get('x-lyft-call-ws')
    if (!tok) return null
    // import dinamico per non creare cicli fra i moduli
    const { verifyCallTokenSync } = require('../agent/callToken')
    return verifyCallTokenSync(tok)
  } catch {
    return null
  }
}

// Gate per le route che SPENDONO soldi (AI, PDF via Browserless, voce) o che
// espongono know-how (catalogo skill). Senza questo, un POST anonimo faceva
// partire la chiamata a OpenAI lo stesso: nessun dato usciva (creds vuote), ma
// il conto sì → rubinetto aperto sul budget, e in loop da script.
// Accetta: utente loggato, job cron interno, call vocale col token firmato.
// Ritorna null se OK, altrimenti la Response 401 da restituire subito.
export async function requireCaller(req) {
  try {
    if (await getCurrentUserId()) return null
  } catch {}
  if (isAuthorizedCron(req)) return null
  if (verifyCallWorkspace(req)) return null
  return NextResponse.json({ error: 'Non autenticato' }, { status: 401 })
}

// Lavoro di SOTTOFONDO = precaricamento del client (header x-lyft-sfondo) o cron:
// nessuno lo sta guardando, quindi cede il posto a chi guarda quando le chiamate
// verso l'esterno sono contate (ShopifyQL sta a ~30 richieste al minuto per
// negozio, vedi lib/shopify/shopifyql.js). Senza questo, il precaricamento delle
// tab gareggia con la tab che l'utente ha davvero aperto, e vince a caso: e' una
// delle ragioni per cui il prodotto sembra lento pur facendo lo stesso lavoro.
//
// Le credenziali in cache sono CONDIVISE fra richieste: si copia l'oggetto, non
// lo si tocca — aggiungere `sfondo` all'originale marcherebbe come sottofondo
// anche le richieste vere che riusano quella stessa cache.
function correCon(req, creds, fn) {
  let sfondo = false, fresco = false, inoltro = null
  try { sfondo = req?.headers?.get?.('x-lyft-sfondo') === '1' || isAuthorizedCron(req) } catch {}
  try { fresco = req?.headers?.get?.('x-lyft-fresco') === '1' } catch {}
  // Un cron autorizzato che chiama altre route del prodotto (il PDF programmato raccoglie i dati
  // da /api/metrics, /api/google-kpi…) deve passare anche a loro la sua autenticazione: senza,
  // quelle rispondono 401 e il PDF usciva con gli ZERI, spedito per email. Si inoltra solo se la
  // richiesta era GIA' autorizzata come cron, e solo verso lo stesso server (intestazioniInterne).
  try {
    if (isAuthorizedCron(req)) {
      inoltro = { 'x-internal-cron': process.env.CRON_SECRET }
      const ws = req.headers.get('x-lyft-workspace')
      if (ws) inoltro['x-lyft-workspace'] = ws
    }
  } catch {}
  const conSegni = (sfondo || fresco || inoltro) && creds
    ? { ...creds, ...(sfondo ? { sfondo: true } : {}), ...(fresco ? { fresco: true } : {}), ...(inoltro ? { inoltro } : {}) }
    : creds
  return tenantStore.run(conSegni, fn)
}
// Le intestazioni da aggiungere alle chiamate INTERNE (stesso server) fatte durante questa
// richiesta, oltre al cookie: l'autenticazione del cron, se la richiesta e' un cron. Vuoto per
// le richieste di una persona, che viaggiano gia' col suo cookie.
export function intestazioniInterne() { return getStore()?.inoltro || {} }
export function isSfondo() { return getStore()?.sfondo === true }
// Richiesta FRESCA (intestazione x-lyft-fresco: 1): la mandano i PDF, che non
// hanno un "dopo" in cui rinfrescare. Ogni livello sotto — la cache delle route
// (lib/cache/swr.js), la porta verso Shopify (lib/shopify/shopifyql.js),
// /api/metrics — la legge qui e non serve dati vecchi: li rifa', o aspetta di
// poterli rifare, o dichiara che non ci riesce. Mai un numero di ieri stampato
// come se fosse di oggi (21 set 2026, spesa Google 2.687 € contro 3.025 €).
export function isFresco() { return getStore()?.fresco === true }

export async function withTenantContext(req, fn) {
  // Fast path #1: env-only mode (flag non 'true').
  // Le env contengono le credenziali di STMN, collegato VIA CODICE (non OAuth).
  // Le esponiamo SOLO a: (a) l'owner loggato (LYFT_OWNER_USER_ID), (b) i job
  // cron interni autorizzati col CRON_SECRET. Chiunque altro — cliente
  // loggato non-owner OPPURE richiesta anonima pubblica — riceve creds vuote
  // → onboarding, MAI i dati di STMN (chiude anche il leak da curl anonimo).
  // Se LYFT_OWNER_USER_ID non e' impostata → comportamento legacy invariato.
  if (process.env.LYFT_MULTI_TENANT !== 'true') {
    const owner = process.env.LYFT_OWNER_USER_ID || null
    let creds = envOnlyCreds()

    // Call vocale di un workspace: il token FIRMATO nell'header risolve le
    // credenziali di QUEL tenant (prima i tool live erano spenti in call per i
    // clienti → "non ho i dati" su Google, email, funnel…).
    const callWs = verifyCallWorkspace(req)
    if (callWs) {
      const tokenCreds = await getTenantCreds(callWs)
      const callLock = await billingLock402(req, tokenCreds?.userId)
      if (callLock) return callLock
      return correCon(req, tokenCreds, fn)
    }

    // Job cron con workspace ESPLICITO: risolve le credenziali di QUEL tenant dal
    // DB, come fa l'app. Senza, il cron cadeva su envOnlyCreds — le credenziali
    // nelle variabili d'ambiente — e i report settimanali uscivano tutti a zero
    // mentre nel software i dati c'erano (31 settimane, 142.836 euro). Stessa
    // classe del bug delle call vocali. L'header vale SOLO col segreto cron.
    if (isAuthorizedCron(req)) {
      const cronWs = req?.headers?.get?.('x-lyft-workspace')
      if (cronWs) return correCon(req, await getTenantCreds(cronWs), fn)
    }

    if (owner) {
      if (!isAuthorizedCron(req)) {
        // OGNI richiesta utente (owner INCLUSO) risolve per-tenant: DB-first con
        // fallback env, gated da is_beta dentro getTenantCreds. Prima l'owner sul
        // proprio workspace restava env-only e il DB veniva ignorato: se
        // ricollegava Google dalla UI, il token nuovo in companies non vinceva
        // mai sull'env — e con l'env revocata (20 lug 2026: GOOGLE_REFRESH_TOKEN
        // invalidata dalla revoca su myaccount.google.com) STMN restava al buio
        // pur avendo un token fresco nel DB. getTenantCreds gestisce anche il
        // workspace switchato (getEffectiveTenantId, anti-leak) e l'anonimo
        // (uid null → creds vuote). Env-only resta solo per i cron autorizzati.
        creds = await getTenantCreds()
      }
    }
    const lock = await billingLock402(req, creds?.userId)
    if (lock) return lock
    return correCon(req, creds, fn)
  }
  // Multi-tenant mode: prova lookup DB veloce, fallback su env in caso di
  // problemi o latency. Usa Promise.race per garantire risposta entro 800ms:
  // se Supabase non risponde in tempo, cadiamo su env-only e non blocchiamo
  // la route (e.g. /api/metrics con query Shopify gia' lunghe).
  let creds
  try {
    // 5s: copre il lookup companies + l'eventuale risoluzione token Nango
    // (refresh gestito da Nango). Se sfora → degrade graceful a env-only.
    creds = await Promise.race([
      getTenantCreds(),
      new Promise((resolve) => setTimeout(() => resolve(null), 5000)),
    ])
    if (!creds) {
      // Timeout o nessun lookup → degrade graceful. NON esporre STMN a tutti:
      // env-only solo se l'utente loggato e' l'owner configurato, altrimenti
      // creds vuote (meglio "non configurato" che un leak cross-tenant).
      creds = await degradeCreds()
    }
  } catch (e) {
    console.log('[tenant] withTenantContext getTenantCreds fallita:', e?.message || e)
    creds = await degradeCreds()
  }
  const lock = await billingLock402(req, creds?.userId)
  if (lock) return lock
  return correCon(req, creds, fn)
}

// Degrade sicuro: usato quando il lookup tenant fallisce/scade. Espone le env
// (= STMN) SOLO all'owner identificato da LYFT_OWNER_USER_ID; per ogni altro
// utente (o se la var non e' impostata) ritorna creds vuote → nessun leak.
async function degradeCreds() {
  try {
    const uid = await getCurrentUserId()
    const owner = process.env.LYFT_OWNER_USER_ID || null
    if (uid && owner && uid === owner) return envOnlyCreds()
  } catch {}
  return emptyCreds()
}

// Creds completamente vuote (tutto null). Forza le route nello stato
// "non configurato"/onboarding senza mai esporre credenziali altrui.
function emptyCreds() {
  return {
    userId: null,
    companyName: null,
    isBeta: false,
    shopify: { storeUrl: null, adminToken: null },
    meta: { accessToken: null, adAccountId: null, graphVersion: process.env.META_GRAPH_VERSION || 'v20.0', allowEnv: false },
    google: { clientId: process.env.GOOGLE_CLIENT_ID || null, clientSecret: process.env.GOOGLE_CLIENT_SECRET || null, refreshToken: null, ga4PropertyId: null, gscSiteUrl: null, adsCustomerId: null, adsMccId: null },
    klaviyo: { apiKey: null, isOAuth: false },
    tiktok: { ...TIKTOK_VUOTO },
  }
}

// Creds derivate solo da env. Usato come fallback quando il DB lookup
// fallisce o quando una route gira fuori dal contesto utente (cron).
function envOnlyCreds() {
  return {
    userId: null,
    companyName: null,
    isBeta: false,
    shopify: {
      storeUrl:   process.env.SHOPIFY_STORE_URL   || null,
      adminToken: process.env.SHOPIFY_ADMIN_TOKEN || null,
    },
    meta: {
      accessToken:  process.env.META_ACCESS_TOKEN || process.env.FACEBOOK_ACCESS_TOKEN || process.env.FB_ACCESS_TOKEN || null,
      adAccountId:  process.env.META_AD_ACCOUNT_ID || null,
      graphVersion: process.env.META_GRAPH_VERSION || 'v20.0',
      allowEnv: true, // env-only = owner/cron STMN → catena env Meta consentita
    },
    google: {
      clientId:      process.env.GOOGLE_CLIENT_ID     || null,
      clientSecret:  process.env.GOOGLE_CLIENT_SECRET || null,
      refreshToken:  process.env.GOOGLE_REFRESH_TOKEN || null,
      ga4PropertyId: process.env.GA4_PROPERTY_ID      || null,
      gscSiteUrl:    process.env.GSC_SITE_URL         || null,
      adsCustomerId: process.env.GOOGLE_ADS_CUSTOMER_ID || null,
      adsMccId:      process.env.GOOGLE_ADS_MCC_ID      || null,
    },
    klaviyo: { apiKey: process.env.KLAVIYO_API_KEY || null, isOAuth: false },
    tiktok: tiktokDaEnv(),
  }
}

// TikTok senza collegamento, e TikTok letto dalle sole env (owner / cron / script).
const TIKTOK_VUOTO = { accessToken: null, advertiserId: null, advertiserIds: [], advertiserName: null, currency: null, timezone: null, connectionId: null }
function tiktokDaEnv() {
  const id = process.env.TIKTOK_ADVERTISER_ID || null
  return { ...TIKTOK_VUOTO, accessToken: process.env.TIKTOK_ACCESS_TOKEN || null, advertiserId: id, advertiserIds: id ? [id] : [] }
}

// Getter per le route che usano AsyncLocalStorage.
// Se chiamato fuori da withTenantContext, fa fallback su env (preserva il
// comportamento pre-refactor per script/cron/test).
function getStore() {
  return tenantStore.getStore() || null
}

export function getShopify() {
  const ctx = getStore()
  if (ctx) return ctx.shopify
  return {
    storeUrl:   process.env.SHOPIFY_STORE_URL   || null,
    adminToken: process.env.SHOPIFY_ADMIN_TOKEN || null,
  }
}

export function getMeta() {
  const ctx = getStore()
  if (ctx) return ctx.meta
  return {
    accessToken:  process.env.META_ACCESS_TOKEN || process.env.FACEBOOK_ACCESS_TOKEN || process.env.FB_ACCESS_TOKEN || null,
    adAccountId:  process.env.META_AD_ACCOUNT_ID || null,
    graphVersion: process.env.META_GRAPH_VERSION || 'v20.0',
    allowEnv: true, // fuori-contesto = cron/script STMN → catena env consentita
  }
}

export function getGoogle() {
  const ctx = getStore()
  if (ctx) return ctx.google
  return {
    clientId:      process.env.GOOGLE_CLIENT_ID     || null,
    clientSecret:  process.env.GOOGLE_CLIENT_SECRET || null,
    refreshToken:  process.env.GOOGLE_REFRESH_TOKEN || null,
    ga4PropertyId: process.env.GA4_PROPERTY_ID      || null,
    gscSiteUrl:    process.env.GSC_SITE_URL         || null,
    merchantCenterId: process.env.MERCHANT_CENTER_ID || null,
    adsCustomerId: process.env.GOOGLE_ADS_CUSTOMER_ID || null,
    adsMccId:      process.env.GOOGLE_ADS_MCC_ID      || null,
  }
}

export function getKlaviyo() {
  const ctx = getStore()
  if (ctx) return ctx.klaviyo
  return { apiKey: process.env.KLAVIYO_API_KEY || null, isOAuth: false }
}

export function getTikTok() {
  const ctx = getStore()
  if (ctx) return ctx.tiktok || { ...TIKTOK_VUOTO }
  return tiktokDaEnv()
}

export function getOmnisend() {
  const ctx = getStore()
  if (ctx) return ctx.omnisend || { apiKey: null }
  return { apiKey: process.env.OMNISEND_API_KEY || null }
}

export function getMailchimp() {
  const ctx = getStore()
  if (ctx) return ctx.mailchimp || { accessToken: null, server: null }
  return { accessToken: process.env.MAILCHIMP_ACCESS_TOKEN || null, server: process.env.MAILCHIMP_SERVER || null }
}

// Provider email-marketing attivo del tenant: 'klaviyo' | 'omnisend' | 'mailchimp' | null
export function getEmailProvider() {
  const ctx = getStore()
  if (ctx) return ctx.emailProvider ?? null
  return process.env.KLAVIYO_API_KEY ? 'klaviyo' : process.env.OMNISEND_API_KEY ? 'omnisend' : (process.env.MAILCHIMP_ACCESS_TOKEN ? 'mailchimp' : null)
}

export function getTenantInfo() {
  const ctx = getStore()
  return {
    userId:      ctx?.userId      ?? null,
    companyName: ctx?.companyName ?? null,
    isBeta:      ctx?.isBeta      ?? false,
  }
}

// Variante "fail-fast": se manca una credenziale richiesta, ritorna null
// invece di un oggetto parzialmente popolato. Comodo per route che DEVONO
// avere certe creds per funzionare.
//
// Esempio:
//   const shopify = await requireTenantCreds('shopify')
//   if (!shopify) return NextResponse.json({ error: 'Shopify non configurato' }, { status: 400 })
export async function requireTenantCreds(integration) {
  const creds = await getTenantCreds()
  const block = creds[integration]
  if (!block) return null
  // Tutti i campi essenziali devono essere presenti
  const required = {
    shopify: ['storeUrl', 'adminToken'],
    meta:    ['accessToken'],
    google:  ['refreshToken'],
    klaviyo: ['apiKey'],
  }[integration] || []
  const missing = required.filter(k => !block[k])
  if (missing.length > 0) return null
  return { ...block, _tenant: { userId: creds.userId, companyName: creds.companyName, isBeta: creds.isBeta } }
}
