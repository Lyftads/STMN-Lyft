// ============================================================================
//  TikTok Ads — client della Marketing API (TikTok API for Business, v1.3).
//
//  Una sola porta verso TikTok: le route non chiamano mai fetch a mano.
//
//  Cose da sapere, tutte verificate sull'SDK ufficiale e sul provider Nango:
//   - il token va nell'intestazione `Access-Token` (non Bearer) e non scade:
//     non c'e' refresh, muore solo se l'inserzionista revoca l'accesso;
//   - ogni risposta e' HTTP 200 con `code` nel corpo: 0 = ok, il resto e' un
//     errore. Guardare solo lo status HTTP farebbe passare gli errori per dati;
//   - i parametri lista/oggetto viaggiano come JSON dentro la query string;
//   - i report giornalieri accettano al massimo 30 giorni per richiesta: si
//     spezza l'intervallo e si somma (i rapporti si ricalcolano dopo la somma,
//     mai mediati);
//   - giorni e valuta sono quelli dell'ACCOUNT pubblicitario, non del negozio.
//
//  LE METRICHE NON SONO TUTTE GARANTITE. Un nome di metrica che l'account non
//  riconosce manda in errore l'intera richiesta (codice 40002). Per questo si
//  chiede a scalare: completo → solo acquisti → minimo. La risposta dice quale
//  gradino ha risposto (`livelloMetriche`), cosi' la pagina puo' dichiarare che
//  un dato manca invece di mostrarlo a zero.
// ============================================================================

const BASE = () => (process.env.TIKTOK_API_BASE || 'https://business-api.tiktok.com/open_api/v1.3').replace(/\/+$/, '')

const TIMEOUT = 25000
const GIORNI_PER_RICHIESTA = 30
const PAGINA = 1000
const MAX_PAGINE = 40 // 40.000 righe per finestra: oltre, il dato e' dichiarato parziale

// Codici TikTok. 40100 = troppe richieste; 40102/40104/40105 = token scaduto,
// assente, errato o revocato; 40002 = parametro non valido.
export const TT_LIMITE = new Set([40100])
export const TT_CREDENZIALI = new Set([40102, 40104, 40105])
const TT_PARAMETRO = 40002

export class TikTokError extends Error {
  constructor(message, { code = null, status = null, requestId = null } = {}) {
    super(message)
    this.name = 'TikTokError'
    this.code = code
    this.status = status
    this.requestId = requestId
  }
}

const pausa = (ms) => new Promise(r => setTimeout(r, ms))

function query(params = {}) {
  const sp = new URLSearchParams()
  for (const [k, v] of Object.entries(params)) {
    if (v == null || v === '') continue
    sp.set(k, typeof v === 'object' ? JSON.stringify(v) : String(v))
  }
  return sp.toString()
}

// GET verso TikTok. Ritorna `data` della risposta, o lancia TikTokError col
// messaggio di TikTok cosi' com'e' (e' l'unica cosa che fa capire il guasto).
export async function tiktokGet(path, params, token, { timeoutMs = TIMEOUT, tentativi = 2 } = {}) {
  if (!token) throw new TikTokError('TikTok non collegato')
  const url = `${BASE()}/${String(path).replace(/^\/+/, '')}?${query(params)}`
  let ultimo
  for (let i = 0; i < tentativi; i++) {
    let res, j
    try {
      res = await fetch(url, { headers: { 'Access-Token': token }, cache: 'no-store', signal: AbortSignal.timeout(timeoutMs) })
      j = await res.json().catch(() => null)
    } catch (e) {
      ultimo = new TikTokError(e?.name === 'TimeoutError' ? 'TikTok non ha risposto in tempo' : (e?.message || 'Errore di rete verso TikTok'))
      if (i < tentativi - 1) { await pausa(800); continue }
      throw ultimo
    }
    if (j && Number(j.code) === 0) return j.data || {}
    const code = j ? Number(j.code) : null
    ultimo = new TikTokError(j?.message || `HTTP ${res.status}`, { code, status: res.status, requestId: j?.request_id })
    // Solo il limite di frequenza e i 5xx guariscono riprovando.
    const riprova = TT_LIMITE.has(code) || res.status === 429 || res.status >= 500
    if (riprova && i < tentativi - 1) { await pausa(1500); continue }
    throw ultimo
  }
  throw ultimo
}

// ── Inserzionisti ───────────────────────────────────────────────────────────

// Nome, valuta e fuso degli account pubblicitari (max 100 id per chiamata).
export async function infoInserzionisti(token, ids) {
  const elenco = [...new Set((ids || []).map(String).filter(Boolean))]
  const out = []
  for (let i = 0; i < elenco.length; i += 100) {
    const d = await tiktokGet('advertiser/info/', { advertiser_ids: elenco.slice(i, i + 100) }, token)
    for (const a of (d.list || [])) {
      out.push({
        id: String(a.advertiser_id),
        name: a.name || a.advertiser_name || `Account ${a.advertiser_id}`,
        company: a.company || null,
        currency: a.currency || null,
        timezone: a.display_timezone || a.timezone || null,
        status: a.status || null,
      })
    }
  }
  return out
}

// ── Date ────────────────────────────────────────────────────────────────────

const GIORNO = 86400000
const iso = (d) => d.toISOString().slice(0, 10)

// Spezza [since, until] in finestre di al massimo 30 giorni.
export function finestre(since, until, passo = GIORNI_PER_RICHIESTA) {
  const out = []
  let a = new Date(`${since}T00:00:00Z`)
  const fine = new Date(`${until}T00:00:00Z`)
  if (!(a <= fine)) return out
  while (a <= fine) {
    const b = new Date(Math.min(a.getTime() + (passo - 1) * GIORNO, fine.getTime()))
    out.push({ since: iso(a), until: iso(b) })
    a = new Date(b.getTime() + GIORNO)
  }
  return out
}

// Periodo precedente di pari lunghezza.
export function periodoPrecedente({ since, until }) {
  const a = new Date(`${since}T00:00:00Z`), b = new Date(`${until}T00:00:00Z`)
  const giorni = Math.floor((b - a) / GIORNO) + 1
  const fine = new Date(a.getTime() - GIORNO)
  return { since: iso(new Date(fine.getTime() - (giorni - 1) * GIORNO)), until: iso(fine) }
}

// ── Report ──────────────────────────────────────────────────────────────────

const LIVELLI = {
  advertiser: { data_level: 'AUCTION_ADVERTISER', id: 'advertiser_id', nome: null },
  campaign:   { data_level: 'AUCTION_CAMPAIGN',   id: 'campaign_id',   nome: 'campaign_name' },
  adgroup:    { data_level: 'AUCTION_ADGROUP',    id: 'adgroup_id',    nome: 'adgroup_name' },
  ad:         { data_level: 'AUCTION_AD',         id: 'ad_id',         nome: 'ad_name' },
}

// Gradini di metriche, dal piu' ricco al piu' sicuro.
//  - acquisti: `complete_payment` e' l'evento d'acquisto del sito (pixel/Events
//    API). Come per Google, in LyftAI le "conversioni" sono i soli acquisti.
//  - `conversion` resta nel dato grezzo: sono le conversioni dell'obiettivo
//    della campagna (possono essere aggiunte al carrello), non si mostrano come acquisti.
const BASE_M = ['spend', 'impressions', 'clicks', 'conversion']
const ACQUISTI_M = ['complete_payment', 'value_per_complete_payment', 'total_complete_payment_rate']
const VIDEO_M = ['video_play_actions', 'video_watched_2s', 'video_watched_6s']
const GRADINI = [
  { nome: 'completo', metriche: [...BASE_M, ...ACQUISTI_M, ...VIDEO_M], conNome: true },
  { nome: 'acquisti', metriche: [...BASE_M, ...ACQUISTI_M], conNome: false },
  { nome: 'minimo',   metriche: BASE_M, conNome: false },
]

const n = (v) => { const x = Number(v); return Number.isFinite(x) ? x : 0 }

// Valore degli acquisti. TikTok lo espone come `total_complete_payment_rate`
// (il nome dice "rate", il contenuto e' un importo). Non potendolo dare per
// scontato su ogni account, lo si confronta col conto fatto a mano
// (valore medio × numero di acquisti) e, se i due non tornano, vince il conto.
function valoreAcquisti(m) {
  const acquisti = n(m.complete_payment)
  const conto = n(m.value_per_complete_payment) * acquisti
  const dichiarato = n(m.total_complete_payment_rate)
  if (conto <= 0) return dichiarato > 0 && acquisti > 0 ? dichiarato : 0
  const scarto = Math.abs(dichiarato - conto)
  return scarto <= Math.max(1, conto * 0.02) ? dichiarato : conto
}

export function vuoto(extra = {}) {
  return { ...extra, spend: 0, impressions: 0, clicks: 0, conversions: 0, convValue: 0, goalConversions: 0, videoPlays: 0, views2s: 0, views6s: 0 }
}

function somma(b, m) {
  b.spend += n(m.spend)
  b.impressions += n(m.impressions)
  b.clicks += n(m.clicks)
  b.conversions += n(m.complete_payment)
  b.convValue += valoreAcquisti(m)
  b.goalConversions += n(m.conversion)
  b.videoPlays += n(m.video_play_actions)
  b.views2s += n(m.video_watched_2s)
  b.views6s += n(m.video_watched_6s)
}

// Rapporti calcolati DOPO la somma. `null` = non calcolabile (divisore zero):
// non e' uno zero, e la pagina lo scrive come lineetta.
export function chiudi(b) {
  const r2 = (x) => +x.toFixed(2)
  b.spend = r2(b.spend)
  b.convValue = r2(b.convValue)
  b.conversions = r2(b.conversions)
  b.goalConversions = r2(b.goalConversions)
  b.impressions = Math.round(b.impressions)
  b.clicks = Math.round(b.clicks)
  b.videoPlays = Math.round(b.videoPlays)
  b.views2s = Math.round(b.views2s)
  b.views6s = Math.round(b.views6s)
  b.roas = b.spend > 0 ? r2(b.convValue / b.spend) : 0
  b.cpa = b.conversions > 0 ? r2(b.spend / b.conversions) : null
  b.cpm = b.impressions > 0 ? r2((b.spend / b.impressions) * 1000) : 0
  b.ctr = b.impressions > 0 ? r2((b.clicks / b.impressions) * 100) : 0
  b.cpc = b.clicks > 0 ? r2(b.spend / b.clicks) : null
  b.convRate = b.clicks > 0 ? r2((b.conversions / b.clicks) * 100) : 0
  // Aggancio: quanti restano oltre i 2 secondi sul totale delle impression.
  b.hookRate = b.impressions > 0 ? r2((b.views2s / b.impressions) * 100) : 0
  b.holdRate = b.views2s > 0 ? r2((b.views6s / b.views2s) * 100) : 0
  return b
}

async function paginaReport({ token, advertiserId, cfg, perGiorno, finestra, metriche }) {
  const righe = []
  let troncato = false
  for (let pagina = 1; pagina <= MAX_PAGINE; pagina++) {
    const d = await tiktokGet('report/integrated/get/', {
      advertiser_id: advertiserId,
      service_type: 'AUCTION',
      report_type: 'BASIC',
      data_level: cfg.data_level,
      dimensions: perGiorno ? [cfg.id, 'stat_time_day'] : [cfg.id],
      metrics: metriche,
      start_date: finestra.since,
      end_date: finestra.until,
      page: pagina,
      page_size: PAGINA,
    }, token)
    for (const r of (d.list || [])) righe.push(r)
    const tot = Number(d.page_info?.total_page || 1)
    if (pagina >= tot) break
    if (pagina === MAX_PAGINE) troncato = true
  }
  return { righe, troncato }
}

// Report a un livello (advertiser | campaign | adgroup | ad), sommato su tutto
// l'intervallo. Ritorna:
//   righe:  Map id → { id, name, ...metriche chiuse }
//   giorni: [{ date, ...metriche chiuse }]   (solo se perGiorno)
//   totale: { ...metriche chiuse }
//   livelloMetriche: 'completo' | 'acquisti' | 'minimo'
//   troncato: true se TikTok aveva piu' righe di quelle lette
export async function report({ token, advertiserId, livello = 'campaign', since, until, perGiorno = false, insieme = 1 }) {
  const cfg = LIVELLI[livello]
  if (!cfg) throw new TikTokError(`Livello non valido: ${livello}`)
  if (!advertiserId) throw new TikTokError('Account pubblicitario TikTok non scelto')
  const parti = finestre(since, until)

  let ultimoErrore = null
  for (const gradino of GRADINI) {
    const metriche = gradino.conNome && cfg.nome ? [...gradino.metriche, cfg.nome] : gradino.metriche
    try {
      const righe = new Map()
      const giorni = new Map()
      const totale = vuoto()
      let troncato = false
      // Di norma una finestra alla volta: in parallelo si va contro il limite al
      // minuto. `insieme` (al massimo 4) serve solo a chi legge un anno intero.
      const passo = Math.max(1, Math.min(4, Number(insieme) || 1))
      const pagine = []
      for (let i = 0; i < parti.length; i += passo) {
        pagine.push(...await Promise.all(parti.slice(i, i + passo).map(finestra => paginaReport({ token, advertiserId, cfg, perGiorno, finestra, metriche }))))
      }
      for (const p of pagine) {
        troncato = troncato || p.troncato
        for (const r of p.righe) {
          const dim = r.dimensions || {}, m = r.metrics || {}
          const id = String(dim[cfg.id] ?? '')
          if (id) {
            if (!righe.has(id)) righe.set(id, vuoto({ id, name: null }))
            const riga = righe.get(id)
            somma(riga, m)
            if (cfg.nome && m[cfg.nome] && !riga.name) riga.name = String(m[cfg.nome])
          }
          somma(totale, m)
          if (perGiorno) {
            const giorno = String(dim.stat_time_day || '').slice(0, 10)
            if (giorno) {
              if (!giorni.has(giorno)) giorni.set(giorno, vuoto({ date: giorno }))
              somma(giorni.get(giorno), m)
            }
          }
        }
      }
      for (const riga of righe.values()) chiudi(riga)
      return {
        righe,
        giorni: [...giorni.values()].sort((a, b) => a.date.localeCompare(b.date)).map(chiudi),
        totale: chiudi(totale),
        livelloMetriche: gradino.nome,
        troncato,
      }
    } catch (e) {
      // Solo l'errore di parametro giustifica il gradino successivo: un token
      // morto o un limite di frequenza non guariscono chiedendo meno metriche.
      if (e instanceof TikTokError && e.code === TT_PARAMETRO) { ultimoErrore = e; continue }
      throw e
    }
  }
  throw ultimoErrore || new TikTokError('Report TikTok non disponibile')
}

// Spesa ora per ora dei giorni chiesti (confronto «oggi contro ieri alla stessa
// ora»). TikTok accetta la dimensione oraria su un giorno solo per richiesta;
// le ore sono quelle del fuso dell'account pubblicitario, come per Meta e Google.
//   → { 'YYYY-MM-DD': [24 numeri] }
export async function spesaPerOra({ token, advertiserId, giorni }) {
  if (!advertiserId) throw new TikTokError('Account pubblicitario TikTok non scelto')
  const out = {}
  await Promise.all((giorni || []).map(async (giorno) => {
    const ore = Array(24).fill(0)
    for (let pagina = 1; pagina <= MAX_PAGINE; pagina++) {
      const d = await tiktokGet('report/integrated/get/', {
        advertiser_id: advertiserId,
        service_type: 'AUCTION',
        report_type: 'BASIC',
        data_level: 'AUCTION_ADVERTISER',
        dimensions: ['advertiser_id', 'stat_time_hour'],
        metrics: ['spend'],
        start_date: giorno,
        end_date: giorno,
        page: pagina,
        page_size: PAGINA,
      }, token)
      for (const r of (d.list || [])) {
        const m = /^(\d{4}-\d{2}-\d{2})[ T](\d{2})/.exec(String(r.dimensions?.stat_time_hour || ''))
        if (!m || m[1] !== giorno) continue
        const h = Number(m[2])
        if (h >= 0 && h < 24) ore[h] += n(r.metrics?.spend)
      }
      if (pagina >= Number(d.page_info?.total_page || 1)) break
    }
    out[giorno] = ore
  }))
  return out
}

// ── Anagrafiche (nomi, stato, budget) ───────────────────────────────────────

const ANAGRAFICHE = {
  campaign: { path: 'campaign/get/', id: 'campaign_id', nome: 'campaign_name' },
  adgroup:  { path: 'adgroup/get/',  id: 'adgroup_id',  nome: 'adgroup_name' },
  ad:       { path: 'ad/get/',       id: 'ad_id',       nome: 'ad_name' },
}

// Stato leggibile. `operation_status` e' l'interruttore (ENABLE/DISABLE);
// `secondary_status` dice il resto (eliminata, budget esaurito…).
export function statoDi(e) {
  const sec = String(e.secondary_status || '').toUpperCase()
  const op = String(e.operation_status || '').toUpperCase()
  if (sec.includes('DELETE')) return 'REMOVED'
  if (op === 'ENABLE') return 'ENABLED'
  if (op === 'DISABLE') return 'PAUSED'
  if (op === 'FROZEN') return 'FROZEN'
  return op || sec || ''
}

// Budget giornaliero, solo quando il budget E' giornaliero: un budget totale
// messo nella colonna "al giorno" sarebbe un numero falso.
export function budgetGiornaliero(e) {
  const modo = String(e.budget_mode || '').toUpperCase()
  const b = n(e.budget)
  if (!(b > 0)) return null
  return modo.includes('DAY') || modo.includes('DAILY') ? +b.toFixed(2) : null
}

// Elenco di campagne / gruppi / inserzioni. `filtro` = { campaign_ids: [...] }
// oppure { adgroup_ids: [...] } per scendere di un livello.
export async function anagrafica({ token, advertiserId, tipo, filtro = null }) {
  const cfg = ANAGRAFICHE[tipo]
  if (!cfg) throw new TikTokError(`Tipo non valido: ${tipo}`)
  const out = []
  for (let pagina = 1; pagina <= MAX_PAGINE; pagina++) {
    const d = await tiktokGet(cfg.path, {
      advertiser_id: advertiserId,
      ...(filtro ? { filtering: filtro } : {}),
      page: pagina,
      page_size: PAGINA,
    }, token)
    for (const e of (d.list || [])) {
      out.push({
        id: String(e[cfg.id]),
        name: e[cfg.nome] || null,
        status: statoDi(e),
        budget: budgetGiornaliero(e),
        campaign_id: e.campaign_id != null ? String(e.campaign_id) : null,
        adgroup_id: e.adgroup_id != null ? String(e.adgroup_id) : null,
        objective: e.objective_type || null,
      })
    }
    if (pagina >= Number(d.page_info?.total_page || 1)) break
  }
  return out
}
