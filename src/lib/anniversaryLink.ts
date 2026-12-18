const ANNIVERSARY_URL = 'https://lmc-anniversario1.vibepreview.app'
const SOURCE_PAGE = 'https://luxosa.it/sedi/messina-cavour'

// Il referrer del browser tra domini diversi porta solo l'origine (luxosa.it),
// quindi la pagina di provenienza viaggia esplicita nei parametri.
export function getAnniversaryUrl(): string {
  const url = new URL(ANNIVERSARY_URL)
  url.searchParams.set('utm_source', 'luxosa-sito')
  url.searchParams.set('utm_medium', 'popup')
  url.searchParams.set('utm_campaign', 'anniversario')
  url.searchParams.set('utm_content', 'sedi-messina-cavour')
  url.searchParams.set('source_page', SOURCE_PAGE)
  return url.toString()
}
