import { notFound, redirect } from 'next/navigation'
import App from '../page'
import { TAB_DI_SLUG, SLUG_TOLTI } from '../../lib/tabUrl'

// /task, /weekly, … → la stessa app, aperta sulla tab scritta nell'indirizzo.
// Uno slug che non e' una tab e' un 404 vero, non una dashboard travestita.
export default function Sezione({ params }) {
  const slug = String(params?.sezione || '').toLowerCase()
  if (SLUG_TOLTI.includes(slug)) redirect('/dashboard')
  if (!TAB_DI_SLUG[slug]) notFound()
  return <App />
}
