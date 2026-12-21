import { getRedirectTarget, getRouteSeoMeta } from '../src/utils/seo.js'

const DEFAULT_API_ORIGIN = 'https://api.startupflash.in'
const CANONICAL_ORIGIN = 'https://startupflash.in'
const CANONICAL_HOST = 'startupflash.in'
const WWW_HOST = 'www.startupflash.in'
const SITEMAP_CACHE_CONTROL = 'public, max-age=300, s-maxage=300, stale-while-revalidate=600'
const ARTICLE_CACHE_CONTROL = 'public, max-age=60, s-maxage=300, stale-while-revalidate=600'
const PAGE_CACHE_CONTROL = 'public, max-age=60, s-maxage=300, stale-while-revalidate=600'
const STATIC_ASSET_EXT_RE = /\.(?:png|jpe?g|webp|gif|svg|ico|css|m?js|map|txt|xml|json|woff2?|ttf|eot|php)$/i

function isHtmlNavigationRequest(request, pathname) {
  if (request.method !== 'GET') return false
  if (STATIC_ASSET_EXT_RE.test(pathname)) return false
  if (pathname === '/api' || pathname.startsWith('/api/')) return false

  const accept = request.headers.get('accept')
  if (!accept || !accept.trim()) return true

  const normalized = accept.toLowerCase()
  if (normalized.includes('text/html') || normalized.includes('application/xhtml+xml')) {
    return true
  }
  if (normalized.includes('application/json')
    || normalized.includes('text/css')
    || normalized.includes('javascript')
    || normalized.includes('image/')
    || normalized.includes('font/')
    || normalized.includes('audio/')
    || normalized.includes('video/')) {
    return false
  }
  return normalized.includes('*/*')
}

function isHtmlResponse(response) {
  const contentType = response.headers.get('content-type')
  return !contentType || contentType.toLowerCase().includes('text/html')
}

function getWwwRedirectUrl(requestUrl) {
  if (requestUrl.hostname.toLowerCase() !== WWW_HOST) {
    return null
  }
  const target = new URL(requestUrl.href)
  target.protocol = 'https:'
  target.host = CANONICAL_HOST
  return target.href
}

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

function escapeJsonLd(value) {
  return JSON.stringify(value)
    .replace(/</g, '\\u003c')
    .replace(/>/g, '\\u003e')
    .replace(/&/g, '\\u0026')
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
  const jsonLd = escapeJsonLd(articleJsonLd(article, canonical, imageUrl))

  const rewriter = new HTMLRewriterImpl()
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

function transformPageHtml(response, seo, HTMLRewriterImpl) {
  let rewriter = new HTMLRewriterImpl()
    .on('title', {
      element(element) {
        element.setInnerContent(seo.title)
      }
    })
    .on('meta[name="description"]', {
      element(element) {
        element.setAttribute('content', seo.description)
      }
    })
    .on('meta[name="robots"]', {
      element(element) {
        element.setAttribute('content', seo.robots)
      }
    })
    .on('link[rel="canonical"]', {
      element(element) {
        if (seo.canonicalUrl) element.setAttribute('href', seo.canonicalUrl)
        else element.remove()
      }
    })
    .on('meta[property="og:type"]', {
      element(element) {
        element.setAttribute('content', seo.ogType || 'website')
      }
    })
    .on('meta[property="og:title"]', {
      element(element) {
        element.setAttribute('content', seo.title)
      }
    })
    .on('meta[property="og:description"]', {
      element(element) {
        element.setAttribute('content', seo.description)
      }
    })
    .on('meta[property="og:url"]', {
      element(element) {
        if (seo.canonicalUrl) element.setAttribute('content', seo.canonicalUrl)
        else element.remove()
      }
    })
    .on('meta[name="twitter:title"]', {
      element(element) {
        element.setAttribute('content', seo.title)
      }
    })
    .on('meta[name="twitter:description"]', {
      element(element) {
        element.setAttribute('content', seo.description)
      }
    })

  if (Array.isArray(seo.jsonLd) && seo.jsonLd.length > 0) {
    const jsonLd = escapeJsonLd(seo.jsonLd)
    rewriter = rewriter.on('head', {
      element(element) {
        element.append(`<script type="application/ld+json">${jsonLd}</script>`, { html: true })
      }
    })
  }

  const transformed = rewriter.transform(response)
  const headers = new Headers(transformed.headers)
  headers.set('Cache-Control', seo.isIndexable ? PAGE_CACHE_CONTROL : 'no-store')
  headers.delete('Content-Length')
  return new Response(transformed.body, {
    status: seo.status === 404 ? 404 : response.status,
    statusText: seo.status === 404 ? 'Not Found' : response.statusText,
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
      const wwwRedirect = getWwwRedirectUrl(url)
      if (wwwRedirect) {
        return new Response(null, {
          status: 301,
          headers: {
            Location: wwwRedirect,
            'Cache-Control': 'public, max-age=3600'
          }
        })
      }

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

      if ((request.method === 'GET' || request.method === 'HEAD')
        && !STATIC_ASSET_EXT_RE.test(url.pathname)) {
        const redirectTarget = getRedirectTarget(url.pathname)
        if (redirectTarget) {
          return new Response(null, {
            status: 301,
            headers: {
              Location: new URL(redirectTarget, url.origin).href,
              'Cache-Control': 'public, max-age=3600'
            }
          })
        }
      }

      const htmlEligible = isHtmlNavigationRequest(request, url.pathname)
      const articleMatch = /^\/article\/([^/]+)\/?$/.exec(url.pathname)
      if (articleMatch && htmlEligible) {
        const assetResponse = await env.ASSETS.fetch(request)
        if (!isHtmlResponse(assetResponse)) {
          return assetResponse
        }
        try {
          const apiOrigin = getApiOrigin(env.API_ORIGIN)
          const slug = decodeURIComponent(articleMatch[1])
          if (!slug || slug === '.' || slug === '..' || hasInvalidSlugCharacter(slug)) {
            return typeof HTMLRewriterImpl === 'function'
              ? transformPageHtml(assetResponse, getRouteSeoMeta('/404'), HTMLRewriterImpl)
              : new Response(assetResponse.body, { status: 404, headers: assetResponse.headers })
          }
          const apiUrl = new URL(`/api/v1/articles/${encodeURIComponent(slug)}`, apiOrigin)
          const upstream = await fetchImpl(apiUrl, {
            headers: { Accept: 'application/json' },
            signal: AbortSignal.timeout(8000)
          })
          if (upstream.status === 404) {
            return typeof HTMLRewriterImpl === 'function'
              ? transformPageHtml(assetResponse, getRouteSeoMeta('/404'), HTMLRewriterImpl)
              : new Response(assetResponse.body, { status: 404, headers: assetResponse.headers })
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

      if (htmlEligible) {
        const assetResponse = await env.ASSETS.fetch(request)
        if (!isHtmlResponse(assetResponse) || typeof HTMLRewriterImpl !== 'function') {
          return assetResponse
        }
        const seo = getRouteSeoMeta(url.pathname)
        return transformPageHtml(assetResponse, seo, HTMLRewriterImpl)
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
