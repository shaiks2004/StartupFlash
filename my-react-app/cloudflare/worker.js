const DEFAULT_API_ORIGIN = 'https://api.startupflash.in'
const CANONICAL_ORIGIN = 'https://startupflash.in'
const SITEMAP_CACHE_CONTROL = 'public, max-age=300, s-maxage=300, stale-while-revalidate=600'
const ARTICLE_CACHE_CONTROL = 'public, max-age=60, s-maxage=300, stale-while-revalidate=600'

function getApiOrigin(value) {
  const parsed = new URL(value || DEFAULT_API_ORIGIN)
  if (parsed.protocol !== 'https:'
    || !parsed.hostname
    || parsed.username
    || parsed.password
    || !['', '/'].includes(parsed.pathname)
    || parsed.search
    || parsed.hash) {
    throw new Error('API_ORIGIN must be an HTTPS origin')
  }
  return parsed.origin
}

function escapeHtml(value) {
  return String(value)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;')
}

function hasInvalidSlugCharacter(slug) {
  for (const character of slug) {
    const code = character.charCodeAt(0)
    if (character === '/' || character === '\\' || character === '?'
      || character === '#' || code <= 0x1f || code === 0x7f) {
      return true
    }
  }
  return false
}

function getCanonicalUrl(article, slug) {
  const fallback = `${CANONICAL_ORIGIN}/article/${encodeURIComponent(slug)}`
  const candidate = article.seo?.canonicalUrl
  if (typeof candidate !== 'string') return fallback
  try {
    const parsed = new URL(candidate)
    return parsed.origin === CANONICAL_ORIGIN
      && parsed.pathname === new URL(fallback).pathname
      && !parsed.username
      && !parsed.password
      ? parsed.href
      : fallback
  } catch {
    return fallback
  }
}

function getArticleImageUrl(article, apiOrigin) {
  const mediaUrl = article.featuredImage?.mediaUrl
  if (typeof mediaUrl === 'string'
    && /^\/api\/v1\/media\/(?:attachments\/[1-9]\d{0,18}|assets\/[0-9a-f-]{36})$/i.test(mediaUrl)) {
    return new URL(mediaUrl, apiOrigin).href
  }

  const publicUrl = article.seo?.openGraph?.imageUrl
  if (typeof publicUrl === 'string') {
    try {
      const parsed = new URL(publicUrl)
      if (parsed.protocol === 'https:' && !parsed.username && !parsed.password) {
        return parsed.href
      }
    } catch {
      return ''
    }
  }
  return ''
}

function articleJsonLd(article, canonical, imageUrl) {
  return {
    '@context': 'https://schema.org',
    '@type': 'NewsArticle',
    headline: article.title,
    ...(imageUrl ? { image: [imageUrl] } : {}),
    datePublished: article.publishedAt || undefined,
    dateModified: article.modifiedAt || article.publishedAt || undefined,
    author: {
      '@type': 'Person',
      name: article.author?.displayName || 'StartupFlash Editorial'
    },
    publisher: {
      '@type': 'Organization',
      name: 'StartupFlash',
      logo: {
        '@type': 'ImageObject',
        url: `${CANONICAL_ORIGIN}/Logo.jpeg`
      }
    },
    mainEntityOfPage: canonical
  }
}

function transformArticleHtml(response, article, slug, apiOrigin, HTMLRewriterImpl) {
  const canonical = getCanonicalUrl(article, slug)
  const title = `${article.title} | StartupFlash`
  const description = article.seo?.description || article.excerpt || ''
  const openGraphTitle = article.seo?.openGraph?.title || title
  const openGraphDescription = article.seo?.openGraph?.description || description
  const imageUrl = getArticleImageUrl(article, apiOrigin)
  const directives = Array.isArray(article.seo?.robotsDirectives)
    ? article.seo.robotsDirectives.filter((item) => typeof item === 'string')
    : []
  const jsonLd = JSON.stringify(articleJsonLd(article, canonical, imageUrl))
    .replace(/</g, '\\u003c')
    .replace(/>/g, '\\u003e')
    .replace(/&/g, '\\u0026')

  let rewriter = new HTMLRewriterImpl()
    .on('title', {
      element(element) {
        element.setInnerContent(title)
      }
    })
    .on('meta[name="description"]', {
      element(element) {
        element.setAttribute('content', description)
      }
    })
    .on('meta[property="og:type"]', {
      element(element) {
        element.setAttribute('content', 'article')
      }
    })
    .on('meta[property="og:title"]', {
      element(element) {
        element.setAttribute('content', openGraphTitle)
      }
    })
    .on('meta[property="og:description"]', {
      element(element) {
        element.setAttribute('content', openGraphDescription)
      }
    })
    .on('meta[property="og:url"]', {
      element(element) {
        element.setAttribute('content', canonical)
      }
    })
    .on('meta[name="twitter:title"]', {
      element(element) {
        element.setAttribute('content', title)
      }
    })
    .on('meta[name="twitter:description"]', {
      element(element) {
        element.setAttribute('content', description)
      }
    })
    .on('meta[name="robots"]', {
      element(element) {
        if (directives.length) element.setAttribute('content', directives.join(', '))
      }
    })
    .on('link[rel="canonical"]', {
      element(element) {
        element.setAttribute('href', canonical)
      }
    })
    .on('meta[property="og:image"]', {
      element(element) {
        if (imageUrl) element.setAttribute('content', imageUrl)
        else element.remove()
      }
    })
    .on('meta[name="twitter:image"]', {
      element(element) {
        if (imageUrl) element.setAttribute('content', imageUrl)
        else element.remove()
      }
    })
    .on('head', {
      element(element) {
        const articleTags = [
          `<meta property="article:author" content="${escapeHtml(article.author?.displayName || 'StartupFlash Editorial')}">`,
          ...(article.publishedAt
            ? [`<meta property="article:published_time" content="${escapeHtml(article.publishedAt)}">`]
            : []),
          ...(article.modifiedAt
            ? [`<meta property="article:modified_time" content="${escapeHtml(article.modifiedAt)}">`]
            : []),
          `<script type="application/ld+json">${jsonLd}</script>`
        ]
        element.append(articleTags.join(''), { html: true })
      }
    })

  const transformed = rewriter.transform(response)
  const headers = new Headers(transformed.headers)
  headers.set('Cache-Control', ARTICLE_CACHE_CONTROL)
  headers.delete('Content-Length')
  return new Response(transformed.body, {
    status: response.status,
    statusText: response.statusText,
    headers
  })
}

function createFrontendWorker({
  fetchImpl = fetch,
  HTMLRewriterImpl = globalThis.HTMLRewriter
} = {}) {
  return {
    async fetch(request, env) {
      const url = new URL(request.url)
      if (url.pathname === '/sitemap.xml') {
        if (request.method !== 'GET' && request.method !== 'HEAD') {
          return new Response('Method not allowed', { status: 405 })
        }
        try {
          const apiOrigin = getApiOrigin(env.API_ORIGIN)
          const upstream = await fetchImpl(new URL('/api/v1/sitemap.xml', apiOrigin), {
            method: request.method,
            headers: { Accept: 'application/xml' },
            signal: AbortSignal.timeout(8000)
          })
          if (!upstream.ok) throw new Error('Sitemap API request failed')
          const headers = new Headers(upstream.headers)
          headers.set('Content-Type', 'application/xml; charset=utf-8')
          headers.set('Cache-Control', SITEMAP_CACHE_CONTROL)
          return new Response(request.method === 'HEAD' ? null : upstream.body, {
            status: 200,
            headers
          })
        } catch {
          return new Response('Sitemap temporarily unavailable', {
            status: 503,
            headers: {
              'Content-Type': 'text/plain; charset=utf-8',
              'Cache-Control': 'no-store'
            }
          })
        }
      }

      const articleMatch = /^\/article\/([^/]+)$/.exec(url.pathname)
      if (articleMatch && request.method === 'GET'
        && request.headers.get('accept')?.includes('text/html')) {
        const assetResponse = await env.ASSETS.fetch(request)
        try {
          const apiOrigin = getApiOrigin(env.API_ORIGIN)
          const slug = decodeURIComponent(articleMatch[1])
          if (!slug || slug === '.' || slug === '..' || hasInvalidSlugCharacter(slug)) {
            return assetResponse
          }
          const apiUrl = new URL(`/api/v1/articles/${encodeURIComponent(slug)}`, apiOrigin)
          const upstream = await fetchImpl(apiUrl, {
            headers: { Accept: 'application/json' },
            signal: AbortSignal.timeout(8000)
          })
          if (upstream.status === 404) {
            return new Response(assetResponse.body, {
              status: 404,
              headers: assetResponse.headers
            })
          }
          if (!upstream.ok) throw new Error('Article API request failed')
          const payload = await upstream.json()
          if (!payload?.data || typeof payload.data.title !== 'string') {
            throw new Error('Article API response is invalid')
          }
          if (typeof HTMLRewriterImpl !== 'function') {
            throw new Error('HTMLRewriter is unavailable')
          }
          return transformArticleHtml(
            assetResponse,
            payload.data,
            slug,
            apiOrigin,
            HTMLRewriterImpl
          )
        } catch {
          return new Response('Article temporarily unavailable', {
            status: 503,
            headers: {
              'Content-Type': 'text/plain; charset=utf-8',
              'Cache-Control': 'no-store'
            }
          })
        }
      }

      return env.ASSETS.fetch(request)
    }
  }
}

export {
  createFrontendWorker,
  getApiOrigin,
  getArticleImageUrl,
  getCanonicalUrl
}
export default createFrontendWorker()
