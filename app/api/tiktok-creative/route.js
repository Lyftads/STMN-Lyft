export const dynamic = 'force-dynamic'
export const maxDuration = 60

import { NextResponse } from 'next/server'
import { withTenantContext, getTikTok } from '../../../lib/tenant/credentials'
import { getRange } from '../../../lib/metaRange'
import { swrSnapshot } from '../../../lib/cache/swr'
import { report, inserzioni, infoVideo, infoImmagini, vuoto, chiudi } from '../../../lib/tiktok/api'

// ============================================================================
//  TikTok Creative — le inserzioni TikTok del periodo, una scheda per creatività:
//  copertina del video, testo, e i numeri che dicono se il video funziona
//  (spesa, ROAS, acquisti, CTR, aggancio a 2 secondi, tenuta a 6 secondi).
//
//  Tre letture, in quest'ordine:
//   1. report del periodo a livello inserzione → i numeri di TUTTE le inserzioni;
//   2. le prime `limit` per spesa → testo, video e immagini (ad/get/);
//   3. copertine e anteprime dei loro video e delle loro immagini.
//  Se la 2 o la 3 falliscono i numeri restano: le schede escono senza copertina
//  e la risposta lo dichiara (`mediaError`), invece di perdere tutta la pagina.
//
//  Gli indirizzi di copertine e anteprime SCADONO: per questo la finestra di
//  dettaglio richiede l'anteprima fresca con `?video_id=`.
//
//  GET ?preset=last_7d[&limit=60]      elenco
//  GET ?video_id=123                   anteprima fresca di un video (mai in cache)
// ============================================================================

const zero = () => chiudi(vuoto())
// Gli identificativi dei video TikTok non sono solo cifre (es. «v10033g50000c5q0…»):
// si accettano lettere, cifre, trattino e trattino basso, niente altro.
const idVideoValido = (v) => (/^[A-Za-z0-9_-]{1,80}$/.test(String(v || '')) ? String(v) : null)

export async function GET(req) {
  return withTenantContext(req, async () => {
    const tt = getTikTok()
    if (!tt.accessToken || !tt.advertiserId) {
      return NextResponse.json({ ok: false, configured: false, connected: !!tt.accessToken, rows: [], summary: zero() })
    }
    const { searchParams } = new URL(req.url)
    const base = { token: tt.accessToken, advertiserId: tt.advertiserId }

    // Anteprima fresca di un solo video.
    if (searchParams.has('video_id')) {
      const videoId = idVideoValido(searchParams.get('video_id'))
      if (!videoId) return NextResponse.json({ ok: false, error: 'video_id non valido' }, { status: 400 })
      try {
        const v = (await infoVideo({ ...base, ids: [videoId] })).get(videoId)
        if (!v) return NextResponse.json({ ok: false, error: 'Video non trovato in questo account' })
        return NextResponse.json({ ok: true, ...v })
      } catch (err) {
        return NextResponse.json({ ok: false, error: String(err?.message || err), errorCode: err?.code ?? null })
      }
    }

    const preset = searchParams.get('preset') || 'last_7d'
    const limit = Math.min(120, Math.max(12, parseInt(searchParams.get('limit') || '60', 10) || 60))
    const range = getRange(preset, searchParams)
    const conto = { account: tt.advertiserName || null, currency: tt.currency || null, timezone: tt.timezone || null }

    return swrSnapshot(req, { tab: `tiktokCreative1:${tt.advertiserId}:${limit}`, compute: async () => {
      try {
        const rep = await report({ ...base, livello: 'ad', ...range })
        // Solo le inserzioni che hanno speso: senza spesa non c'e' niente da giudicare.
        const conSpesa = [...rep.righe.values()].filter(r => r.spend > 0).sort((a, b) => b.spend - a.spend)
        const scelte = conSpesa.slice(0, limit)

        let anag = new Map(), video = new Map(), immagini = new Map(), mediaError = null
        try {
          anag = await inserzioni({ ...base, ids: scelte.map(r => r.id) })
          const idVideo = [...anag.values()].map(a => a.videoId).filter(Boolean)
          // Per le inserzioni senza video basta la prima immagine.
          const idImmagini = [...anag.values()].filter(a => !a.videoId).map(a => a.imageIds[0]).filter(Boolean)
          const [v, im] = await Promise.all([
            idVideo.length ? infoVideo({ ...base, ids: idVideo }).catch(e => { mediaError = String(e?.message || e); return new Map() }) : new Map(),
            idImmagini.length ? infoImmagini({ ...base, ids: idImmagini }).catch(e => { mediaError = String(e?.message || e); return new Map() }) : new Map(),
          ])
          video = v; immagini = im
        } catch (e) {
          mediaError = String(e?.message || e)
        }

        const rows = scelte.map(m => {
          const a = anag.get(m.id) || null
          const v = a?.videoId ? video.get(a.videoId) : null
          const im = !a?.videoId && a?.imageIds?.[0] ? immagini.get(a.imageIds[0]) : null
          return {
            id: m.id,
            name: a?.name || m.name || `Inserzione ${m.id}`,
            // Senza anagrafica: eliminata, oppure l'elenco non e' stato letto.
            status: a ? a.status : '',
            trovata: !!a,
            campaign: a?.campaignName || null,
            adgroup: a?.adgroupName || null,
            text: a?.text || null,
            cta: a?.cta || null,
            url: a?.url || null,
            format: a?.format || null,
            spark: !!a?.spark,
            // Una Spark Ad il cui video non e' nella libreria dell'account resta «spark»:
            // la scheda dice perche' manca la copertina.
            kind: v ? 'video' : (im ? 'image' : (a?.spark ? 'spark' : (a?.videoId ? 'video' : 'unknown'))),
            videoId: a?.videoId || null,
            cover: v?.cover || im?.url || null,
            duration: v?.duration ?? null,
            width: v?.width ?? im?.width ?? null,
            height: v?.height ?? im?.height ?? null,
            createdAt: a?.createdAt || null,
            spend: m.spend, impressions: m.impressions, clicks: m.clicks,
            conversions: m.conversions, convValue: m.convValue,
            roas: m.roas, cpa: m.cpa, ctr: m.ctr, cpc: m.cpc, cpm: m.cpm, convRate: m.convRate,
            videoPlays: m.videoPlays, views2s: m.views2s, views6s: m.views6s,
            hookRate: m.hookRate, holdRate: m.holdRate,
          }
        })

        return {
          ok: true, configured: true, preset, range, ...conto,
          rows,
          // Totale di TUTTE le inserzioni del periodo, non solo di quelle mostrate.
          summary: rep.totale,
          totaleInserzioni: conSpesa.length,
          mostrate: rows.length,
          livelloMetriche: rep.livelloMetriche,
          troncato: rep.troncato,
          mediaError,
          updatedAt: new Date().toISOString(),
        }
      } catch (err) {
        return { __noCache: true, ok: false, configured: true, ...conto, error: String(err?.message || err), errorCode: err?.code ?? null, rows: [], summary: zero() }
      }
    } })
  })
}
