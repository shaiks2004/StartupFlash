import assert from 'node:assert/strict'
import test from 'node:test'
import {
  createFrontendWorker,
  getApiOrigin,
  getArticleImageUrl,
  getCanonicalUrl
} from './worker.js'

class MockHTMLRewriter {
  static operations = []

  constructor() {
    this.handlers = []
    MockHTMLRewriter.operations = []
  }

  on(selector, handlers) {
    this.handlers.push({ selector, handler: handlers.element })
    return this
  }

  transform(response) {
    for (const { selector, handler } of this.handlers) {
      const state = {
        attributes: {},
        appended: '',
        innerContent: '',
        removed: false,
        setAttribute(name, value) {
          this.attributes[name] = value
        },
        setInnerContent(value) {
          this.innerContent = value
        },
        remove() {
          this.removed = true
        },
        append(value) {
          this.appended += value
        }
      }
      handler(state)
      MockHTMLRewriter.operations.push({ selector, ...state })
    }
    return response
  }
}

test('validates the configured API origin and refuses non-HTTPS targets', () => {
  assert.equal(getApiOrigin('https://api.startupflash.in'), 'https://api.startupflash.in')
  assert.throws(() => getApiOrigin('http://api.startupflash.in'), /HTTPS origin/)
  assert.throws(() => getApiOrigin('https://user:pass@api.startupflash.in'), /HTTPS origin/)
})

test('article metadata uses the canonical site and the backend media proxy', () => {
  const article = {
    seo: { canonicalUrl: 'https://attacker.example/story' },
    featuredImage: { mediaUrl: '/api/v1/media/attachments/42' }
  }
  assert.equal(
    getCanonicalUrl(article, 'sample-story'),
    'https://startupflash.in/article/sample-story'
  )
  assert.equal(
    getArticleImageUrl(article, 'https://api.startupflash.in'),
    'https://api.startupflash.in/api/v1/media/attachments/42'
  )
  assert.equal(
    getArticleImageUrl(
      { featuredImage: { mediaUrl: '/api/v1/media/assets/85c4c65f-db65-4ec0-9b6f-80fae2a729da' } },
      'https://api.startupflash.in'
    ),
    'https://api.startupflash.in/api/v1/media/assets/85c4c65f-db65-4ec0-9b6f-80fae2a729da'
  )
  assert.equal(
    getArticleImageUrl({ featuredImage: null }, 'https://api.startupflash.in'),
    ''
  )
})

test('sitemap is fetched from the API and returned with XML caching headers', async () => {
  let upstreamUrl
  const worker = createFrontendWorker({
    fetchImpl: async (url) => {
      upstreamUrl = String(url)
      return new Response('<urlset/>', {
        headers: { 'Content-Type': 'application/xml' }
      })
    }
  })
  const response = await worker.fetch(
    new Request('https://startupflash.in/sitemap.xml'),
    {
      API_ORIGIN: 'https://api.startupflash.in',
      ASSETS: { fetch: async () => assert.fail('Sitemap must not use static assets') }
    }
  )
  assert.equal(upstreamUrl, 'https://api.startupflash.in/api/v1/sitemap.xml')
  assert.equal(response.status, 200)
  assert.match(response.headers.get('content-type'), /application\/xml/)
  assert.match(response.headers.get('cache-control'), /s-maxage=300/)
  assert.equal(await response.text(), '<urlset/>')
})

test('robots.txt delegates directly to static assets without hitting article or sitemap handlers', async () => {
  let assetRequestedPath = null
  const worker = createFrontendWorker({
    fetchImpl: async () => assert.fail('robots.txt must not call upstream API')
  })
  const response = await worker.fetch(
    new Request('https://startupflash.in/robots.txt'),
    {
      API_ORIGIN: 'https://api.startupflash.in',
      ASSETS: {
        fetch: async (req) => {
          assetRequestedPath = new URL(req.url).pathname
          return new Response('User-agent: *\nAllow: /\n', {
            status: 200,
            headers: { 'Content-Type': 'text/plain; charset=utf-8' }
          })
        }
      }
    }
  )
  assert.equal(assetRequestedPath, '/robots.txt')
  assert.equal(response.status, 200)
  assert.match(response.headers.get('content-type'), /^text\/plain/i)
  assert.match(await response.text(), /User-agent: \*/)
})

test('article document receives escaped SEO metadata and does not invent an image', async () => {
  const requests = []
  const worker = createFrontendWorker({
    HTMLRewriterImpl: MockHTMLRewriter,
    fetchImpl: async (url) => {
      requests.push(String(url))
      return Response.json({
        data: {
          title: 'A <script> story',
          excerpt: 'A safe description',
          publishedAt: '2026-01-01T00:00:00.000Z',
          author: { displayName: 'StartupFlash Author' },
          featuredImage: null,
          seo: {
            description: 'SEO description',
            canonicalUrl: 'https://startupflash.in/article/sample-story',
            openGraph: { title: 'Open graph title', description: 'Open graph description' },
            robotsDirectives: ['noindex', 'nofollow']
          }
        }
      })
    }
  })
  const response = await worker.fetch(
    new Request('https://startupflash.in/article/sample-story', {
      headers: { Accept: 'text/html' }
    }),
    {
      API_ORIGIN: 'https://api.startupflash.in',
      ASSETS: { fetch: async () => new Response('<html><head></head></html>', {
        headers: { 'Content-Type': 'text/html' }
      }) }
    }
  )
  assert.equal(response.status, 200)
  assert.match(response.headers.get('cache-control'), /s-maxage=300/)
  assert.deepEqual(requests, [
    'https://api.startupflash.in/api/v1/articles/sample-story'
  ])
  const operations = MockHTMLRewriter.operations
  assert.equal(
    operations.find((item) => item.selector === 'title').innerContent,
    'A <script> story | StartupFlash'
  )
  assert.equal(
    operations.find((item) => item.selector === 'meta[property="og:url"]')
      .attributes.content,
    'https://startupflash.in/article/sample-story'
  )
  assert.equal(
    operations.find((item) => item.selector === 'meta[name="robots"]')
      .attributes.content,
    'noindex, nofollow'
  )
  assert.equal(
    operations.find((item) => item.selector === 'meta[property="og:image"]').removed,
    true
  )
  assert.match(
    operations.find((item) => item.selector === 'head').appended,
    /\\u003cscript\\u003e/
  )
})
