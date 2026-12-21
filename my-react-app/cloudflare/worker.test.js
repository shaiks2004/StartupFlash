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

test('redirects duplicate legacy alias routes to canonical URLs with HTTP 301', async () => {
  const worker = createFrontendWorker({
    HTMLRewriterImpl: MockHTMLRewriter
  })
  const cases = [
    ['https://startupflash.in/aboutus', 'https://startupflash.in/about-us'],
    ['https://startupflash.in/about/', 'https://startupflash.in/about-us'],
    ['https://startupflash.in/cookies', 'https://startupflash.in/privacy'],
    ['https://startupflash.in/founders', 'https://startupflash.in/category/founders'],
    ['https://startupflash.in/funding', 'https://startupflash.in/category/funding']
  ]

  for (const [source, expectedLocation] of cases) {
    const response = await worker.fetch(
      new Request(source, { headers: { Accept: 'text/html' } }),
      {
        API_ORIGIN: 'https://api.startupflash.in',
        ASSETS: { fetch: async () => assert.fail(`Redirect route ${source} must not fetch assets`) }
      }
    )
    assert.equal(response.status, 301)
    assert.equal(response.headers.get('location'), expectedLocation)
  }
})

test('public, category, private, and 404 HTML routes receive exact Worker SEO metadata and status codes', async () => {
  const worker = createFrontendWorker({
    HTMLRewriterImpl: MockHTMLRewriter
  })
  const htmlAssets = {
    fetch: async () => new Response('<html><head><title></title></head><body></body></html>', {
      headers: { 'Content-Type': 'text/html; charset=utf-8' }
    })
  }

  const publicRoutes = [
    ['/', 'StartupFlash | Startup News & Funding Intelligence', 'https://startupflash.in/'],
    ['/about-us', 'About Us | StartupFlash', 'https://startupflash.in/about-us'],
    ['/contact', 'Contact Us | StartupFlash', 'https://startupflash.in/contact'],
    ['/editorial-policy', 'Editorial Policy | StartupFlash', 'https://startupflash.in/editorial-policy'],
    ['/privacy', 'Privacy Policy | StartupFlash', 'https://startupflash.in/privacy'],
    ['/disclaimer', 'Disclaimer | StartupFlash', 'https://startupflash.in/disclaimer'],
    ['/terms', 'Terms & Conditions | StartupFlash', 'https://startupflash.in/terms'],
    ['/category/founders', 'Founders | StartupFlash', 'https://startupflash.in/category/founders'],
    ['/category/funding', 'Funding | StartupFlash', 'https://startupflash.in/category/funding']
  ]

  for (const [path, expectedTitle, expectedCanonical] of publicRoutes) {
    const response = await worker.fetch(
      new Request(`https://startupflash.in${path}`, { headers: { Accept: 'text/html' } }),
      { API_ORIGIN: 'https://api.startupflash.in', ASSETS: htmlAssets }
    )
    assert.equal(response.status, 200)
    const ops = MockHTMLRewriter.operations
    assert.equal(ops.find((item) => item.selector === 'title').innerContent, expectedTitle)
    assert.equal(ops.find((item) => item.selector === 'meta[name="robots"]').attributes.content, 'index, follow')
    assert.equal(ops.find((item) => item.selector === 'link[rel="canonical"]').attributes.href, expectedCanonical)
    assert.ok(ops.find((item) => item.selector === 'meta[name="description"]').attributes.content.length > 20)
  }

  // Private / auth / search routes get noindex
  for (const privatePath of ['/login', '/accept-invitation', '/admin', '/workspace', '/search']) {
    const response = await worker.fetch(
      new Request(`https://startupflash.in${privatePath}`, { headers: { Accept: 'text/html' } }),
      { API_ORIGIN: 'https://api.startupflash.in', ASSETS: htmlAssets }
    )
    assert.equal(response.status, 200)
    const ops = MockHTMLRewriter.operations
    assert.match(ops.find((item) => item.selector === 'meta[name="robots"]').attributes.content, /noindex/)
  }

  // Unmatched unknown route gets 404 + noindex + canonical removal
  const notFoundRes = await worker.fetch(
    new Request('https://startupflash.in/this-page-does-not-exist', { headers: { Accept: 'text/html' } }),
    { API_ORIGIN: 'https://api.startupflash.in', ASSETS: htmlAssets }
  )
  assert.equal(notFoundRes.status, 404)
  const ops404 = MockHTMLRewriter.operations
  assert.equal(ops404.find((item) => item.selector === 'meta[name="robots"]').attributes.content, 'noindex, nofollow')
  assert.equal(ops404.find((item) => item.selector === 'link[rel="canonical"]').removed, true)
})

test('crawler HTML handling rewrites Accept: text/html, */*, and missing Accept without rewriting assets or API/JSON requests', async () => {
  const worker = createFrontendWorker({
    HTMLRewriterImpl: MockHTMLRewriter,
    fetchImpl: async () => Response.json({
      data: {
        title: 'Crawler Sample Story',
        excerpt: 'Story summary',
        publishedAt: '2026-04-01T00:00:00.000Z',
        author: { displayName: 'StartupFlash Author' },
        featuredImage: null,
        seo: {
          description: 'Story SEO description',
          canonicalUrl: 'https://startupflash.in/article/sample-story',
          robotsDirectives: ['index', 'follow']
        }
      }
    })
  })
  const htmlAssets = {
    fetch: async () => new Response('<html><head><title></title><link rel="canonical" href="https://startupflash.in/"></head><body></body></html>', {
      headers: { 'Content-Type': 'text/html; charset=utf-8' }
    })
  }

  for (const headers of [
    { Accept: 'text/html' },
    { Accept: '*/*' },
    {}
  ]) {
    MockHTMLRewriter.operations = []
    const res = await worker.fetch(
      new Request('https://startupflash.in/about-us', { headers }),
      { API_ORIGIN: 'https://api.startupflash.in', ASSETS: htmlAssets }
    )
    assert.equal(res.status, 200)
    assert.equal(
      MockHTMLRewriter.operations.find((item) => item.selector === 'title').innerContent,
      'About Us | StartupFlash'
    )
    assert.equal(
      MockHTMLRewriter.operations.find((item) => item.selector === 'link[rel="canonical"]').attributes.href,
      'https://startupflash.in/about-us'
    )
  }

  // Article route with Accept: */*
  MockHTMLRewriter.operations = []
  const articleRes = await worker.fetch(
    new Request('https://startupflash.in/article/sample-story', { headers: { Accept: '*/*' } }),
    { API_ORIGIN: 'https://api.startupflash.in', ASSETS: htmlAssets }
  )
  assert.equal(articleRes.status, 200)
  assert.equal(
    MockHTMLRewriter.operations.find((item) => item.selector === 'title').innerContent,
    'Crawler Sample Story | StartupFlash'
  )
  assert.equal(
    MockHTMLRewriter.operations.find((item) => item.selector === 'link[rel="canonical"]').attributes.href,
    'https://startupflash.in/article/sample-story'
  )

  // Unknown route with Accept: */* and missing Accept returns 404 + noindex
  for (const headers of [{ Accept: '*/*' }, {}]) {
    MockHTMLRewriter.operations = []
    const unknownRes = await worker.fetch(
      new Request('https://startupflash.in/unknown-crawler-route', { headers }),
      { API_ORIGIN: 'https://api.startupflash.in', ASSETS: htmlAssets }
    )
    assert.equal(unknownRes.status, 404)
    assert.equal(
      MockHTMLRewriter.operations.find((item) => item.selector === 'meta[name="robots"]').attributes.content,
      'noindex, nofollow'
    )
    assert.equal(
      MockHTMLRewriter.operations.find((item) => item.selector === 'link[rel="canonical"]').removed,
      true
    )
  }

  // Static JS, CSS, and API/JSON requests must NOT invoke HTMLRewriter
  for (const [url, headers, contentType, body] of [
    ['https://startupflash.in/assets/index-abc.js', { Accept: '*/*' }, 'application/javascript', 'console.log(1)'],
    ['https://startupflash.in/assets/index-abc.css', { Accept: 'text/css' }, 'text/css', 'body{}'],
    ['https://startupflash.in/api/v1/articles', { Accept: 'application/json' }, 'application/json', '{"data":[]}'],
    ['https://startupflash.in/api/v1/articles', { Accept: '*/*' }, 'application/json', '{"data":[]}'],
    ['https://startupflash.in/about-us', { Accept: 'application/json' }, 'application/json', '{"ok":true}']
  ]) {
    MockHTMLRewriter.operations = []
    const res = await worker.fetch(
      new Request(url, { headers }),
      {
        API_ORIGIN: 'https://api.startupflash.in',
        ASSETS: {
          fetch: async () => new Response(body, { status: 200, headers: { 'Content-Type': contentType } })
        }
      }
    )
    assert.equal(res.status, 200)
    assert.equal(MockHTMLRewriter.operations.length, 0, `HTMLRewriter must not run for ${url}`)
    assert.equal(await res.text(), body)
  }
})

test('redirects www.startupflash.in to canonical HTTPS apex without affecting apex, api, or unrelated hosts', async () => {
  const worker = createFrontendWorker({
    HTMLRewriterImpl: MockHTMLRewriter
  })
  const htmlAssets = {
    fetch: async () => new Response('<html><head><title></title></head><body></body></html>', {
      headers: { 'Content-Type': 'text/html; charset=utf-8' }
    })
  }

  const redirectCases = [
    ['https://www.startupflash.in/', 'https://startupflash.in/'],
    ['https://www.startupflash.in/about-us', 'https://startupflash.in/about-us'],
    ['https://www.startupflash.in/about-us?source=test', 'https://startupflash.in/about-us?source=test'],
    ['https://www.startupflash.in/article/example?utm_source=test', 'https://startupflash.in/article/example?utm_source=test']
  ]

  for (const [source, expectedLocation] of redirectCases) {
    const res = await worker.fetch(
      new Request(source, { headers: { Accept: 'text/html' } }),
      {
        API_ORIGIN: 'https://api.startupflash.in',
        ASSETS: { fetch: async () => assert.fail(`www redirect ${source} must run before ASSETS`) }
      }
    )
    assert.equal(res.status, 301)
    assert.equal(res.headers.get('location'), expectedLocation)
  }

  for (const nonRedirectUrl of [
    'https://startupflash.in/about-us',
    'https://api.startupflash.in/about-us',
    'https://example.com/about-us'
  ]) {
    const res = await worker.fetch(
      new Request(nonRedirectUrl, { headers: { Accept: 'text/html' } }),
      { API_ORIGIN: 'https://api.startupflash.in', ASSETS: htmlAssets }
    )
    assert.equal(res.status, 200)
    assert.equal(res.headers.get('location'), null)
  }
})
