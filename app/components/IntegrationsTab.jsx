'use client'

import { useEffect, useState } from 'react'
import Icon from './ui/Icon'
import NangoConnectButton from './NangoConnectButton'
import MetaConnectButton from './MetaConnectButton'
import GoogleConnectButton from './GoogleConnectButton'
import TikTokConnectButton from './TikTokConnectButton'
import { useI18n } from '../../lib/i18n/I18nProvider'
import { ComeSiFa, SchedaChiave, SchedaCalendario, useChiavi } from './IntegrazioniGuide'
import { leggi, inMemoria } from '../../lib/clientCache'

// Provider collegabili via Nango OAuth (integration id = unique key su Nango).
// Aggiungere qui un provider appena la sua integrazione è configurata su Nango.
const NANGO_PROVIDERS = [
  { integrationId: 'shopify', name: 'Shopify', domain: 'shopify.com', desc: 'Commerce · ordini, prodotti, clienti, report', descKey: 'integrations.descShopify' },
  { integrationId: 'klaviyo-oauth', name: 'Klaviyo', domain: 'klaviyo.com', desc: 'Email · campagne, flussi, segmenti, metriche', descKey: 'integrations.descKlaviyo' },
  { integrationId: 'mailchimp', name: 'Mailchimp', domain: 'mailchimp.com', desc: 'Email · campagne, automation, report', descKey: 'integrations.descMailchimp' },
  { integrationId: 'facebook', name: 'Meta (Facebook/Instagram Ads)', domain: 'meta.com', desc: 'Ads · spesa, ROAS, campagne, insights', descKey: 'integrations.descMeta' },
]

const LOGO_MAP = {
  'shopify.com':          { slug: 'shopify',          color: '95BF47' },
  'meta.com':             { slug: 'meta',             color: '0081FB' },
  'klaviyo.com':          { slug: 'klaviyo',          color: '20A762' },
  'omnisend.com':         { slug: 'omnisend',         color: '262626' },
  'mailchimp.com':        { slug: 'mailchimp',        color: 'FFE01B', light: true },
  'ads.google.com':       { slug: 'googleads',        color: '4285F4' },
  'analytics.google.com': { slug: 'googleanalytics',  color: 'E37400' },
  'tiktok.com':           { slug: 'tiktok',           color: '000000' },
  'pinterest.com':        { slug: 'pinterest',        color: 'E60023' },
  'snapchat.com':         { slug: 'snapchat',         color: 'FFFC00', light: true },
  'openai.com':           { slug: 'openai',           color: '412991' },
  'gmail.com':            { slug: 'gmail',            color: 'EA4335' },
  'calendar.google.com':  { slug: 'googlecalendar',   color: '4285F4' },
  'drive.google.com':     { slug: 'googledrive',      color: '4285F4' },
  'quickbooks.intuit.com':{ slug: 'quickbooks',       color: '2CA01C' },
  'stripe.com':           { slug: 'stripe',           color: '635BFF' },
  'hotjar.com':           { slug: 'hotjar',           color: 'FD3A5C' },
  'slack.com':            { slug: 'slack',            color: '4A154B' },
  'zapier.com':           { slug: 'zapier',           color: 'FF4A00' },
}

function BrandLogo({ domain, size = 40 }) {
  const [fase, setFase] = useState(0) // 0 = icona di marca · 1 = icona del sito · 2 = lettera
  const entry = LOGO_MAP[domain]
  const err = fase >= 2
  const setErr = () => setFase(f => f + 1)

  if (entry && fase === 0) {
    const iconUrl = `https://cdn.simpleicons.org/${entry.slug}/${entry.color}`
    return (
      <div style={{
        width: size, height: size, borderRadius: 12,
        // Il riquadro NON segue il tema: prima era var(--text), bianco di
        // notte ma #1d1d1d di giorno -> logo su fondo nero nella versione
        // bianca. I logo di marca vivono su bianco; solo i due gialli
        // (Mailchimp, Snapchat) sparirebbero, e stanno su riquadro scuro.
        background: entry.light ? '#1d1d1d' : '#ffffff',
        display: 'grid', placeItems: 'center', flexShrink: 0,
        padding: Math.round(size * 0.18),
      }}>
        <img
          src={iconUrl}
          alt=""
          width={Math.round(size * 0.64)}
          height={Math.round(size * 0.64)}
          style={{ objectFit: 'contain' }}
          onError={() => setErr(true)}
        />
      </div>
    )
  }

  if (!err && domain) {
    return (
      <img
        src={`https://www.google.com/s2/favicons?domain=${domain}&sz=128`}
        alt=""
        width={size}
        height={size}
        style={{ borderRadius: 12, objectFit: 'contain', background: '#ffffff', flexShrink: 0 }}
        onError={() => setFase(2)}
      />
    )
  }

  return (
    <div style={{
      width: size, height: size, borderRadius: 12,
      background: 'var(--glass)', display: 'grid', placeItems: 'center',
      fontSize: size * 0.4, color: 'var(--text3)', fontWeight: 680, flexShrink: 0,
    }}>
      {(domain || '?').charAt(0).toUpperCase()}
    </div>
  )
}

function ScopeBadge({ scope }) {
  const { t } = useI18n()
  return (
    <span style={{
      fontSize: 10, fontWeight: 640, padding: '3px 8px', borderRadius: 8,
      background: 'var(--glass2)', color: 'var(--text2)',
      textTransform: 'uppercase', letterSpacing: '.04em',
    }}>
      {scope === 'workspace' ? t('integrations.scopeWorkspace', null, 'Workspace-level') : t('integrations.scopeUser', null, 'User-level')}
    </span>
  )
}

function CategoryBadge({ category }) {
  const colors = {
    Commerce: 'var(--text3)',
    Advertising: 'var(--text3)',
    'Email Marketing': 'var(--text3)',
    Analytics: 'var(--text3)',
    AI: 'var(--text3)',
  }
  const color = colors[category] || 'var(--text3)'
  return (
    <span style={{
      fontSize: 10, fontWeight: 640, padding: '3px 8px', borderRadius: 8,
      background: 'var(--glass2)', color,
      textTransform: 'uppercase', letterSpacing: '.04em',
    }}>
      {category}
    </span>
  )
}

// Card OAuth uniforme: logo+titolo+desc in alto, controllo di connessione su una
// RIGA dedicata sotto (flex-wrap) → i bottoni multipli (Ricollega/Account/badge)
// non si sovrappongono più al testo, a qualsiasi larghezza.
function OAuthCard({ domain, name, desc, children }) {
  return (
    <div style={{
      background: 'var(--glass)', border: '1px solid var(--border)', borderRadius: 16,
      padding: '18px 22px', display: 'flex', flexDirection: 'column', gap: 14, minWidth: 0,
    }}>
      <div style={{ display: 'flex', alignItems: 'flex-start', gap: 14, minWidth: 0 }}>
        <BrandLogo domain={domain} size={38} />
        <div style={{ flex: 1, minWidth: 0 }}>
          <div style={{ fontSize: 15, fontWeight: 640, color: 'var(--text)' }}>{name}</div>
          <div style={{ fontSize: 11.5, color: 'var(--text3)', marginTop: 2, lineHeight: 1.4 }}>{desc}</div>
        </div>
      </div>
      <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8, alignItems: 'center' }}>
        {children}
      </div>
    </div>
  )
}

function ConnectedCard({ integration }) {
  const { t } = useI18n()
  const { name, description, domain, category, scope } = integration
  return (
    <div style={{
      background: 'var(--glass)',
      border: '1px solid #22c55e33',
      borderRadius: 16,
      padding: '20px 22px',
      display: 'flex',
      flexDirection: 'column',
      gap: 12,
    }}>
      <div style={{ display: 'flex', alignItems: 'center', gap: 14 }}>
        <BrandLogo domain={domain} size={44} />
        <div style={{ flex: 1, minWidth: 0 }}>
          <div style={{ fontSize: 15, fontWeight: 680, color: 'var(--text)' }}>{name}</div>
          <div style={{ fontSize: 13, color: 'var(--text3)', marginTop: 2 }}>{description}</div>
        </div>
        <div style={{
          width: 32, height: 32, borderRadius: '50%',
          background: '#22c55e22', display: 'grid', placeItems: 'center',
        }}>
          <svg width="16" height="16" viewBox="0 0 16 16" fill="none">
            <path d="M3 8.5L6.5 12L13 4" stroke="#22c55e" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round"/>
          </svg>
        </div>
      </div>
      <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', alignItems: 'center' }}>
        <ScopeBadge scope={scope} />
        <CategoryBadge category={category} />
        <span style={{
          fontSize: 10, fontWeight: 640, color: '#22c55e',
          display: 'inline-flex', alignItems: 'center', gap: 4,
          marginLeft: 'auto',
        }}>
          <span style={{ width: 6, height: 6, borderRadius: '50%', background: '#22c55e', display: 'inline-block' }} />
          {t('integrations.connected', null, 'Connected')}
        </span>
      </div>
    </div>
  )
}

function AvailableCard({ integration, onConnect }) {
  const { name, description, domain, category, scope } = integration
  return (
    <div style={{
      background: 'var(--glass)',
      border: '1px solid var(--border)',
      borderRadius: 16,
      padding: '20px 22px',
      display: 'flex',
      flexDirection: 'column',
      gap: 12,
    }}>
      <div style={{ display: 'flex', alignItems: 'center', gap: 14 }}>
        <BrandLogo domain={domain} size={44} />
        <div style={{ flex: 1, minWidth: 0 }}>
          <div style={{ fontSize: 15, fontWeight: 680, color: 'var(--text)' }}>{name}</div>
          <div style={{ fontSize: 13, color: 'var(--text3)', marginTop: 2 }}>{description}</div>
        </div>
        <button
          onClick={() => onConnect(integration)}
          style={{
            background: 'none', border: 'none',
            color: 'var(--text3)', fontSize: 17, cursor: 'pointer',
            padding: '4px 8px',
          }}
        >
          →
        </button>
      </div>
      <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
        <ScopeBadge scope={scope} />
        <CategoryBadge category={category} />
      </div>
    </div>
  )
}

function ConnectModal({ integration, onClose }) {
  const { t } = useI18n()
  if (!integration) return null
  const { name, domain, setupUrl, envVars, description } = integration

  return (
    <div
      style={{
        position: 'fixed', inset: 0, zIndex: 100,
        background: 'rgba(0,0,0,.75)', backdropFilter: 'blur(8px)',
        display: 'grid', placeItems: 'center',
      }}
      onClick={onClose}
    >
      <div
        onClick={e => e.stopPropagation()}
        style={{
          background: 'var(--glass)',
          border: '1px solid var(--border)',
          borderRadius: 16,
          padding: '28px 32px',
          maxWidth: 480,
          width: '90%',
        }}
      >
        <div style={{ display: 'flex', alignItems: 'center', gap: 14, marginBottom: 24 }}>
          <BrandLogo domain={domain} size={48} />
          <div style={{ flex: 1 }}>
            <div style={{ fontSize: 20, fontWeight: 950, color: 'var(--text)' }}>{name}</div>
            <div style={{ fontSize: 13, color: 'var(--text3)', marginTop: 2 }}>{description}</div>
          </div>
          <button
            onClick={onClose}
            style={{
              width: 32, height: 32, borderRadius: 12,
              background: 'var(--glass)', border: '1px solid var(--border)',
              color: 'var(--text3)', fontSize: 17, cursor: 'pointer',
              display: 'grid', placeItems: 'center',
            }}
          >
            <Icon name="close" size={16} />
          </button>
        </div>

        <a
          href={setupUrl}
          target="_blank"
          rel="noopener noreferrer"
          style={{
            display: 'flex', alignItems: 'center', gap: 14,
            padding: '16px 20px', borderRadius: 16,
            background: 'var(--btn-primario)',
            textDecoration: 'none', cursor: 'pointer',
            marginBottom: 16,
          }}
        >
          <div style={{
            width: 36, height: 36, borderRadius: 12,
            background: 'rgba(255,255,255,.15)',
            display: 'grid', placeItems: 'center',
          }}>
            <svg width="16" height="16" viewBox="0 0 16 16" fill="none">
              <circle cx="8" cy="8" r="7" stroke="var(--text)" strokeWidth="1.5"/>
              <path d="M6 8h4M8 6v4" stroke="var(--text)" strokeWidth="1.5" strokeLinecap="round"/>
            </svg>
          </div>
          <div style={{ flex: 1 }}>
            <div style={{ fontSize: 15, fontWeight: 640, color: 'var(--text)' }}>{t('integrations.connectWithOauth', null, 'Connect with OAuth')}</div>
            <div style={{ fontSize: 11.5, color: 'var(--text2)', marginTop: 2 }}>
              {t('integrations.oauthSub', null, 'Secure, one-click authentication')}
            </div>
          </div>
          <svg width="14" height="14" viewBox="0 0 14 14" fill="none" style={{ marginRight: 4 }}>
            <path d="M5 2h7v7M12 2L2 12" stroke="var(--text)" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round"/>
          </svg>
          <span style={{ color: 'var(--text3)', fontSize: 17 }}>›</span>
        </a>

        {envVars?.length > 0 && (
          <div style={{
            background: 'var(--glass)', borderRadius: 12, padding: '14px 16px', marginBottom: 16,
          }}>
            <div style={{ fontSize: 10, fontWeight: 640, color: 'var(--text3)', textTransform: 'uppercase', marginBottom: 8, letterSpacing: '.08em' }}>
              {t('integrations.envVars', null, 'Environment variables (Vercel)')}
            </div>
            {envVars.map(v => (
              <div key={v} style={{
                fontSize: 13, fontWeight: 600, color: 'var(--text2)',
                fontFamily: 'monospace', padding: '3px 0',
              }}>
                {v}
              </div>
            ))}
          </div>
        )}

        <div style={{ fontSize: 11.5, color: 'var(--text3)', textAlign: 'center', display: 'flex', alignItems: 'center', justifyContent: 'center', gap: 6 }}>
          <svg width="12" height="12" viewBox="0 0 12 12" fill="none">
            <circle cx="6" cy="6" r="5" stroke="#6f6f6f" strokeWidth="1"/>
            <path d="M6 4v2.5M6 8h.005" stroke="#6f6f6f" strokeWidth="1" strokeLinecap="round"/>
          </svg>
          {t('integrations.popupHint', null, 'Ensure popups are enabled in your browser for authentication')}
        </div>
      </div>
    </div>
  )
}

export default function IntegrationsTab() {
  const { t } = useI18n()
  // Dalla memoria: tornando su Integrazioni l'elenco c'e' gia', senza la riga «Loading…».
  const [data, setData] = useState(() => inMemoria('/api/integrations'))
  const [loading, setLoading] = useState(() => !inMemoria('/api/integrations'))
  const [selected, setSelected] = useState(null)
  const chiavi = useChiavi()

  useEffect(() => {
    leggi('/api/integrations', { onUpdate: setData })
      .then(j => { if (j) setData(j) })
      .catch(() => {})
      .finally(() => setLoading(false))
  }, [])

  if (loading) {
    return <div style={{ color: 'var(--text3)', padding: 40, fontSize: 15, fontWeight: 600 }}>{t('integrations.loading', null, 'Loading integrations...')}</div>
  }

  if (!data) {
    return <div style={{ color: '#ef4444', padding: 40 }}>{t('integrations.error', null, 'Error loading integrations')}</div>
  }

  const { active, available } = data

  const sectionHeader = (label, count, color) => (
    <div style={{
      display: 'flex', alignItems: 'center', gap: 10,
      margin: '0 0 16px',
    }}>
      <div style={{
        width: 3, height: 18, borderRadius: 6,
        background: color,
      }} />
      <span style={{
        fontSize: 13, fontWeight: 950, color,
        textTransform: 'uppercase', letterSpacing: '.14em',
      }}>
        {label} ({count})
      </span>
    </div>
  )

  return (
    <div>
      {NANGO_PROVIDERS.length > 0 && (
        <div style={{ marginBottom: 36 }}>
          {sectionHeader(t('integrations.connectViaOauth', null, 'Collega via OAuth'), NANGO_PROVIDERS.length + 5, 'var(--text2)')}
          {/* 3 card per riga (responsive: scende a 2/1 su schermi stretti). Ogni
              card è in colonna: logo+titolo+desc in alto, controllo di connessione
              su una RIGA dedicata sotto → niente testi sovrapposti. */}
          <div className="m-stack" style={{ display: 'grid', gridTemplateColumns: 'repeat(3, minmax(0, 1fr))', gap: 14 }}>
            {NANGO_PROVIDERS.map(p => (
              <OAuthCard key={p.integrationId} domain={p.domain} name={p.name} desc={t(p.descKey, null, p.desc)}>
                {p.integrationId === 'facebook'
                  ? <MetaConnectButton />
                  : <NangoConnectButton integrationId={p.integrationId} label={t('integrations.connectBtn', null, 'Collega')} />}
                <ComeSiFa id={p.integrationId === 'facebook' ? 'meta' : p.integrationId === 'klaviyo-oauth' ? 'klaviyo' : p.integrationId} />
              </OAuthCard>
            ))}

            {/* Google: un solo accesso copre Analytics, Search Console e Ads. Il sito di Search Console si sceglie dalla scheda di Analytics. */}
            <OAuthCard domain="analytics.google.com" name={t('integrations.ga4GscName', null, 'Google Analytics 4 e Search Console')} desc={t('integrations.ga4GscDesc', null, 'Sessioni, conversioni, sorgenti di traffico e ricerche su Google')}>
              <GoogleConnectButton service="ga4" />
              <ComeSiFa id="google" />
            </OAuthCard>
            <SchedaCalendario Guscio={OAuthCard} />
            <OAuthCard domain="ads.google.com" name="Google Ads" desc={t('integrations.adsDesc', null, 'Spesa, conversioni, campagne')}>
              <GoogleConnectButton service="ads" />
              <ComeSiFa id="ads" />
            </OAuthCard>
            <OAuthCard domain="tiktok.com" name="TikTok Ads" desc={t('integrations.descTikTok', null, 'Ads · spesa, acquisti, campagne, video')}>
              <TikTokConnectButton />
              <ComeSiFa id="tiktok" />
            </OAuthCard>

            {/* Omnisend: niente OAuth → API key diretta (salvata su companies). */}
            <OmnisendKeyCard t={t} />
          </div>
        </div>
      )}

      {/* Le integrazioni a chiave, con la guida «come si fa», sono per TUTTI i clienti (Marino, 19 nov 2026). */}
      <div style={{ marginBottom: 36 }}>
        {sectionHeader(t('chiavi.sezione', null, 'Collega con una chiave'), 4, 'var(--text2)')}
        <p style={{ fontSize: 13, color: 'var(--text3)', margin: '-6px 0 16px', maxWidth: 760, lineHeight: 1.5 }}>{t('chiavi.sezioneSub', null, 'Sono gli account con cui gli agent scrivono, generano le immagini e leggono la posta. Li crei tu, a tuo nome: il consumo lo paghi direttamente al fornitore e puoi revocare la chiave quando vuoi.')}</p>
        <div className="m-stack" style={{ display: 'grid', gridTemplateColumns: 'repeat(2, minmax(0, 1fr))', gap: 14, alignItems: 'start' }}>
          <SchedaChiave servizio="openai" Guscio={OAuthCard} domain="openai.com" name="ChatGPT (API OpenAI)" descKey="chiavi.descOpenai" desc="Testi delle inserzioni, lettura delle creatività e generazione delle immagini" stato={chiavi.servizi.openai} admin={chiavi.admin} pronto={chiavi.pronto} dopo={chiavi.leggi} />
          <SchedaChiave servizio="anthropic" Guscio={OAuthCard} domain="claude.ai" name="Claude (API Anthropic)" descKey="chiavi.descAnthropic" desc="Il cervello degli agent della Squadra" stato={chiavi.servizi.anthropic} admin={chiavi.admin} pronto={chiavi.pronto} dopo={chiavi.leggi} />
          <SchedaChiave servizio="higgsfield" Guscio={OAuthCard} domain="higgsfield.ai" name="Higgsfield" descKey="chiavi.descHiggsfield" desc="Scene e immagini delle creatività a partire dalle foto del prodotto" stato={chiavi.servizi.higgsfield} admin={chiavi.admin} pronto={chiavi.pronto} dopo={chiavi.leggi} />
          <SchedaChiave servizio="posta" Guscio={OAuthCard} domain="gmail.com" name={t('chiavi.nomePosta', null, 'Gmail / casella di posta')} descKey="chiavi.descPosta" desc="Gli agent leggono le email dei clienti e preparano le risposte in bozza: parte solo ciò che approvi" stato={chiavi.servizi.posta} admin={chiavi.admin} pronto={chiavi.pronto} dopo={chiavi.leggi} />
        </div>
      </div>

      {/* Blocchi "Connected"/"Available" (stato env-based) SOLO per STMN
          (ownerWorkspace). I clienti vedono solo "Collega via OAuth" sopra. */}
      {data.ownerWorkspace && active.length > 0 && (
        <div style={{ marginBottom: 36 }}>
          {sectionHeader(t('integrations.connected', null, 'Connected'), active.length, '#22c55e')}
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(340px, 1fr))', gap: 14 }}>
            {active.map(i => (
              <ConnectedCard key={i.id} integration={i} />
            ))}
          </div>
        </div>
      )}

      {data.ownerWorkspace && available.length > 0 && (
        <div style={{ marginBottom: 36 }}>
          {sectionHeader(t('integrations.available', null, 'Available'), available.length, '#8b5cf6')}
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(340px, 1fr))', gap: 14 }}>
            {available.map(i => (
              <AvailableCard key={i.id} integration={i} onConnect={setSelected} />
            ))}
          </div>
        </div>
      )}

      <ConnectModal integration={selected} onClose={() => setSelected(null)} />
    </div>
  )
}

// Omnisend non ha OAuth (solo API key) → niente Nango: il cliente incolla la
// key, che salviamo su companies.omnisend_api_key (il resolver la usa).
function OmnisendKeyCard({ t }) {
  const [key, setKey] = useState('')
  const [saving, setSaving] = useState(false)
  const [saved, setSaved] = useState(false)
  const save = async () => {
    if (!key.trim()) return
    setSaving(true); setSaved(false)
    try {
      const r = await fetch('/api/onboarding', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ step: 'omnisend', values: { omnisend_api_key: key.trim() } }),
      })
      const j = await r.json()
      if (!j.error) { setSaved(true); setKey('') }
    } catch {} finally { setSaving(false) }
  }
  return (
    <div style={{ background: 'var(--glass)', border: '1px solid var(--border)', borderRadius: 16, padding: '18px 22px', display: 'flex', flexDirection: 'column', gap: 10 }}>
      <div style={{ display: 'flex', alignItems: 'center', gap: 14 }}>
        <BrandLogo domain="omnisend.com" size={38} />
        <div style={{ flex: 1, minWidth: 0 }}>
          <div style={{ fontSize: 15, fontWeight: 640, color: 'var(--text)' }}>Omnisend</div>
          <div style={{ fontSize: 11.5, color: 'var(--text3)', marginTop: 2 }}>{t('integrations.omnisendKeyDesc', null, 'Incolla la tua API key (Store settings → Integrations & API).')}</div>
        </div>
      </div>
      <div style={{ display: 'flex', gap: 8 }}>
        <input type="password" value={key} onChange={e => setKey(e.target.value)} placeholder={t('integrations.omnisendKeyPh', null, 'API key Omnisend')}
          style={{ flex: 1, background: 'rgba(0,0,0,0.35)', border: '1px solid var(--border)', color: 'var(--text)', borderRadius: 12, padding: '9px 12px', fontSize: 13, outline: 'none' }} />
        <button onClick={save} disabled={saving || !key.trim()} style={{ border: saved ? '1px solid rgba(48,209,88,0.40)' : '1px solid var(--border)', background: saved ? 'rgba(48,209,88,0.15)' : 'var(--glass)', color: saved ? 'var(--green)' : 'var(--text)', borderRadius: 12, padding: '9px 16px', fontSize: 13, fontWeight: 640, cursor: saving ? 'wait' : 'pointer' }}>
          {saving ? '…' : saved ? '✓' : t('integrations.connectBtn', null, 'Collega')}
        </button>
      </div>
      {saved && <div style={{ fontSize: 11.5, color: '#86efac' }}>{t('integrations.omnisendSaved', null, 'API key salvata. Apri la tab Email Marketing.')}</div>}
    </div>
  )
}
