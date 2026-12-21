import assert from "node:assert/strict"
import { readFile } from "node:fs/promises"
import path from "node:path"
import test from "node:test"
import { fileURLToPath } from "node:url"
import React from "react"
import { renderToString } from "react-dom/server"
import { Route, Routes } from "react-router-dom"
import { StaticRouter } from "react-router-dom/server.js"
import { createServer as createViteServer } from "vite"

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const APP_ROOT = path.resolve(__dirname, "..")

function extractH1s(html) {
  return [...html.matchAll(/<h1(?:\s[^>]*)?>([\s\S]*?)<\/h1>/gi)].map((m) =>
    m[1].replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim()
  )
}

function extractLinks(html) {
  return [...html.matchAll(/<a\b[^>]*\bhref="([^"]+)"[^>]*>([\s\S]*?)<\/a>/gi)].map((m) => ({
    href: m[1],
    text: m[2].replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim()
  }))
}

test("rendered HTML verifies titles, descriptions, canonicals, robots, H1s, and crawlable links across public routes", async () => {
  const vite = await createViteServer({
    root: APP_ROOT,
    logLevel: "silent",
    server: { middlewareMode: true, hmr: false },
    ssr: { noExternal: ["react-helmet-async"] },
    appType: "custom"
  })

  try {
    const [
      { HelmetProvider },
      { default: MainLayout },
      { default: Home },
      { default: AboutUs },
      { default: Contact },
      { default: CategoryPage },
      { default: Policies },
      { default: Advertise },
      { default: GetFeatured },
      { default: SearchPage },
      { default: NotFound },
      { default: LoginPage },
      { default: HeroEditorial },
      { default: CategorySection },
      { AuthProvider }
    ] = await Promise.all([
      vite.ssrLoadModule("react-helmet-async"),
      vite.ssrLoadModule("/src/layouts/MainLayout.jsx"),
      vite.ssrLoadModule("/src/pages/Home.jsx"),
      vite.ssrLoadModule("/src/components/aboutus.jsx"),
      vite.ssrLoadModule("/src/pages/Contact.jsx"),
      vite.ssrLoadModule("/src/pages/CategoryPage.jsx"),
      vite.ssrLoadModule("/src/pages/Policies.jsx"),
      vite.ssrLoadModule("/src/pages/Advertise.jsx"),
      vite.ssrLoadModule("/src/pages/GetFeatured.jsx"),
      vite.ssrLoadModule("/src/pages/SearchPage.jsx"),
      vite.ssrLoadModule("/src/pages/NotFound.jsx"),
      vite.ssrLoadModule("/src/pages/LoginPage.jsx"),
      vite.ssrLoadModule("/src/components/HeroEditorial.jsx"),
      vite.ssrLoadModule("/src/components/CategorySection.jsx"),
      vite.ssrLoadModule("/src/contexts/AuthContext.jsx")
    ])

    function renderRoute(url) {
      const helmetContext = {}
      const bodyHtml = renderToString(
        React.createElement(
          HelmetProvider,
          { context: helmetContext },
          React.createElement(
            StaticRouter,
            { location: url },
            React.createElement(
              AuthProvider,
              null,
              React.createElement(
                Routes,
                null,
                React.createElement(
                  Route,
                  { element: React.createElement(MainLayout) },
                  React.createElement(Route, { path: "/", element: React.createElement(Home) }),
                  React.createElement(Route, { path: "/about-us", element: React.createElement(AboutUs) }),
                  React.createElement(Route, { path: "/contact", element: React.createElement(Contact) }),
                  React.createElement(Route, { path: "/category/:categorySlug", element: React.createElement(CategoryPage) }),
                  React.createElement(Route, { path: "/editorial-policy", element: React.createElement(Policies) }),
                  React.createElement(Route, { path: "/privacy", element: React.createElement(Policies) }),
                  React.createElement(Route, { path: "/disclaimer", element: React.createElement(Policies) }),
                  React.createElement(Route, { path: "/terms", element: React.createElement(Policies) }),
                  React.createElement(Route, { path: "/advertise", element: React.createElement(Advertise) }),
                  React.createElement(Route, { path: "/get-featured", element: React.createElement(GetFeatured) }),
                  React.createElement(Route, { path: "/search", element: React.createElement(SearchPage) }),
                  React.createElement(Route, { path: "/login", element: React.createElement(LoginPage) }),
                  React.createElement(Route, { path: "*", element: React.createElement(NotFound) })
                )
              )
            )
          )
        )
      )

      const { helmet } = helmetContext
      return {
        bodyHtml,
        headHtml: [
          helmet?.title?.toString() || "",
          helmet?.meta?.toString() || "",
          helmet?.link?.toString() || "",
          helmet?.script?.toString() || ""
        ].join("\n"),
        h1s: extractH1s(bodyHtml),
        links: extractLinks(bodyHtml)
      }
    }

    const indexableCases = [
      {
        path: "/",
        title: "StartupFlash | Startup News & Funding Intelligence",
        canonical: "https://startupflash.in/",
        h1Pattern: /StartupFlash/
      },
      {
        path: "/about-us",
        title: "About Us | StartupFlash",
        canonical: "https://startupflash.in/about-us",
        h1Pattern: /About StartupFlash/
      },
      {
        path: "/contact",
        title: "Contact Us | StartupFlash",
        canonical: "https://startupflash.in/contact",
        h1Pattern: /Contact StartupFlash/
      },
      {
        path: "/category/founders",
        title: "Founders | StartupFlash",
        canonical: "https://startupflash.in/category/founders",
        h1Pattern: /^Founders$/
      },
      {
        path: "/category/funding",
        title: "Funding | StartupFlash",
        canonical: "https://startupflash.in/category/funding",
        h1Pattern: /^Funding$/
      },
      {
        path: "/editorial-policy",
        title: "Editorial Policy | StartupFlash",
        canonical: "https://startupflash.in/editorial-policy",
        h1Pattern: /^Editorial Policy$/
      },
      {
        path: "/privacy",
        title: "Privacy Policy | StartupFlash",
        canonical: "https://startupflash.in/privacy",
        h1Pattern: /^Privacy Policy$/
      },
      {
        path: "/disclaimer",
        title: "Disclaimer | StartupFlash",
        canonical: "https://startupflash.in/disclaimer",
        h1Pattern: /^Disclaimer$/
      },
      {
        path: "/terms",
        title: "Terms & Conditions | StartupFlash",
        canonical: "https://startupflash.in/terms",
        h1Pattern: /^Terms &amp; Conditions$|^Terms & Conditions$/
      },
      {
        path: "/advertise",
        title: "Advertise With Us | StartupFlash",
        canonical: "https://startupflash.in/advertise",
        h1Pattern: /Reach readers/
      },
      {
        path: "/get-featured",
        title: "Get Featured | StartupFlash",
        canonical: "https://startupflash.in/get-featured",
        h1Pattern: /Get Featured/
      }
    ]

    const seenTitles = new Set()
    const seenDescriptions = new Set()

    for (const item of indexableCases) {
      const rendered = renderRoute(item.path)

      const titleMatch = /<title[^>]*>([\s\S]*?)<\/title>/i.exec(rendered.headHtml)
      assert.ok(titleMatch, `Missing <title> on ${item.path}`)
      const renderedTitle = titleMatch[1].replace(/&amp;/g, "&")
      assert.equal(renderedTitle, item.title, `Unexpected title on ${item.path}`)
      assert.ok(!seenTitles.has(renderedTitle), `Duplicate title on ${item.path}: ${renderedTitle}`)
      seenTitles.add(renderedTitle)

      const descMatch = /<meta[^>]+name="description"[^>]+content="([^"]*)"/i.exec(rendered.headHtml)
      assert.ok(descMatch && descMatch[1].length >= 40, `Missing/short description on ${item.path}`)
      assert.ok(!seenDescriptions.has(descMatch[1]), `Duplicate description on ${item.path}`)
      seenDescriptions.add(descMatch[1])

      assert.match(
        rendered.headHtml,
        new RegExp(`<link[^>]+rel="canonical"[^>]+href="${item.canonical.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}"`, "i"),
        `Missing self-referencing canonical on ${item.path}`
      )
      assert.doesNotMatch(rendered.headHtml, /content="noindex/i, `Unexpected noindex on ${item.path}`)
      assert.equal(rendered.h1s.length, 1, `Expected exactly 1 H1 on ${item.path}, found ${rendered.h1s.length}`)
      assert.match(rendered.h1s[0], item.h1Pattern, `Unexpected H1 on ${item.path}: ${rendered.h1s[0]}`)
    }

    // Home rendered navigation links check (header + footer crawlable anchors)
    const homeRendered = renderRoute("/")
    const hrefs = new Set(homeRendered.links.map((link) => link.href))
    for (const requiredHref of [
      "/",
      "/category/funding",
      "/category/founders",
      "/category/companies",
      "/about-us",
      "/contact",
      "/editorial-policy",
      "/privacy",
      "/disclaimer",
      "/terms",
      "/advertise",
      "/get-featured"
    ]) {
      assert.ok(hrefs.has(requiredHref), `Homepage rendered HTML missing link to ${requiredHref}`)
    }

    // Ensure duplicate alias routes are redirected cleanly in App.jsx
    const appSource = await readFile(path.join(APP_ROOT, "src/App.jsx"), "utf8")
    for (const alias of ["/aboutus", "/cookies", "/founders", "/funding"]) {
      assert.match(
        appSource,
        new RegExp(`path="${alias}"\\s+element=\\{<Navigate`),
        `Expected Navigate redirect in App.jsx for alias ${alias}`
      )
    }

    // Ensure CategorySection links to canonical /category/:slug and HeroEditorial links cleanly
    const heroHtml = renderToString(
      React.createElement(
        StaticRouter,
        { location: "/" },
        React.createElement(HeroEditorial, {
          hero: {
            id: "1",
            slug: "sample-round",
            title: "Sample Series A Round",
            excerpt: "Funding roundup",
            publishedAt: "2026-04-01T00:00:00.000Z",
            categories: [{ id: "c1", name: "Funding", slug: "funding" }],
            author: { displayName: "Editorial Team" }
          },
          topStories: []
        })
      )
    )
    assert.match(heroHtml, /href="\/category\/funding"/)
    assert.match(heroHtml, /href="\/article\/sample-round"/)

    const sectionHtml = renderToString(
      React.createElement(
        StaticRouter,
        { location: "/" },
        React.createElement(CategorySection, { title: "Founders", slug: "founders" })
      )
    )
    assert.match(sectionHtml, /href="\/category\/founders"/)
    assert.doesNotMatch(sectionHtml, /href="\/founders"/)

    // Non-indexable routes verify noindex in rendered head
    for (const nonIndexable of ["/login", "/search", "/non-existent-route-404"]) {
      const rendered = renderRoute(nonIndexable)
      assert.match(rendered.headHtml, /name="robots"[^>]+content="noindex/i, `Missing noindex on ${nonIndexable}`)
    }
  } finally {
    await vite.close()
  }
})
