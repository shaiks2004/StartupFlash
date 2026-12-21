export const SITE_ORIGIN = "https://startupflash.in"
export const DEFAULT_SOCIAL_IMAGE = `${SITE_ORIGIN}/Logo.jpeg`

export const ROUTE_REDIRECTS = {
  "/aboutus": "/about-us",
  "/about": "/about-us",
  "/cookies": "/privacy",
  "/flash-view": "/category/flash-view",
  "/metrics": "/category/metrics",
  "/funding": "/category/funding",
  "/founders": "/category/founders",
  "/companies": "/category/companies",
  "/library": "/category/library"
}

export const CATEGORY_SEO = {
  funding: {
    name: "Funding",
    description: "Latest startup funding rounds, venture capital deals, seed investments, and investor signals on StartupFlash."
  },
  founders: {
    name: "Founders",
    description: "Founder stories, operator interviews, and entrepreneurial playbooks covered by StartupFlash."
  },
  "startup-stories": {
    name: "Startup Stories",
    description: "Deep-dive startup stories, early-stage journeys, and company-building insights from StartupFlash."
  },
  companies: {
    name: "Companies",
    description: "Technology company coverage, product launches, acquisitions, and strategic business moves on StartupFlash."
  },
  ai: {
    name: "AI",
    description: "Artificial intelligence startups, product breakthroughs, and market trends reported by StartupFlash."
  },
  insights: {
    name: "Insights",
    description: "Market-shaping startup analysis, ecosystem perspectives, and sector insights from StartupFlash."
  },
  "flash-view": {
    name: "Flash View",
    description: "Quick, high-signal startup briefings and concise ecosystem updates from StartupFlash."
  },
  metrics: {
    name: "Metrics",
    description: "Startup growth benchmarks, financial metrics, and data-backed market trends on StartupFlash."
  },
  library: {
    name: "Library",
    description: "Curated guides, founder resources, and reference coverage from StartupFlash."
  }
}

export const HOME_JSON_LD = [
  {
    "@context": "https://schema.org",
    "@type": "Organization",
    name: "StartupFlash",
    alternateName: "Startup Flash",
    url: `${SITE_ORIGIN}/`,
    logo: {
      "@type": "ImageObject",
      url: DEFAULT_SOCIAL_IMAGE
    },
    sameAs: [
      "https://twitter.com/startup_flash",
      "https://www.linkedin.com/company/startupflash",
      "https://www.instagram.com/startup_flash/?hl=en"
    ]
  },
  {
    "@context": "https://schema.org",
    "@type": "WebSite",
    name: "StartupFlash",
    alternateName: "Startup Flash",
    url: `${SITE_ORIGIN}/`,
    potentialAction: {
      "@type": "SearchAction",
      target: `${SITE_ORIGIN}/search?q={search_term_string}`,
      "query-input": "required name=search_term_string"
    }
  }
]

export const PUBLIC_PAGE_SEO = {
  "/": {
    title: "StartupFlash | Startup News & Funding Intelligence",
    description: "StartupFlash delivers startup news, funding intelligence, founder stories, and market-shaping analysis across the Indian and global startup ecosystem.",
    canonicalPath: "/",
    robots: "index, follow",
    ogType: "website",
    jsonLd: HOME_JSON_LD
  },
  "/about-us": {
    title: "About Us | StartupFlash",
    description: "Learn how StartupFlash delivers clear, timely coverage of startups, business, funding rounds, founders, and emerging market trends.",
    canonicalPath: "/about-us",
    robots: "index, follow",
    ogType: "website"
  },
  "/contact": {
    title: "Contact Us | StartupFlash",
    description: "Contact StartupFlash with a startup news tip, editorial question, correction request, or partnership inquiry.",
    canonicalPath: "/contact",
    robots: "index, follow",
    ogType: "website"
  },
  "/editorial-policy": {
    title: "Editorial Policy | StartupFlash",
    description: "Read the StartupFlash editorial policy detailing our reporting standards, source verification, corrections process, and newsroom independence.",
    canonicalPath: "/editorial-policy",
    robots: "index, follow",
    ogType: "website"
  },
  "/privacy": {
    title: "Privacy Policy | StartupFlash",
    description: "Read the StartupFlash privacy policy explaining how subscriber, contact, cookie, and analytics data is collected and protected.",
    canonicalPath: "/privacy",
    robots: "index, follow",
    ogType: "website"
  },
  "/disclaimer": {
    title: "Disclaimer | StartupFlash",
    description: "Read the StartupFlash disclaimer covering informational startup journalism, non-advisory content, and third-party external links.",
    canonicalPath: "/disclaimer",
    robots: "index, follow",
    ogType: "website"
  },
  "/terms": {
    title: "Terms & Conditions | StartupFlash",
    description: "Read the StartupFlash terms and conditions governing website access, content ownership, and reader responsibilities.",
    canonicalPath: "/terms",
    robots: "index, follow",
    ogType: "website"
  },
  "/advertise": {
    title: "Advertise With Us | StartupFlash",
    description: "Explore sponsored coverage, newsletter partnerships, and custom brand campaigns with StartupFlash.",
    canonicalPath: "/advertise",
    robots: "index, follow",
    ogType: "website"
  },
  "/get-featured": {
    title: "Get Featured | StartupFlash",
    description: "Submit your startup story, funding milestone, founder journey, or product launch for editorial review on StartupFlash.",
    canonicalPath: "/get-featured",
    robots: "index, follow",
    ogType: "website"
  }
}

export function normalizePathname(pathname = "/") {
  if (typeof pathname !== "string" || !pathname) return "/"
  const clean = pathname.split(/[?#]/)[0] || "/"
  if (clean.length > 1 && clean.endsWith("/")) {
    return clean.slice(0, -1)
  }
  return clean
}

export function getRedirectTarget(pathname) {
  const normalized = normalizePathname(pathname)
  return ROUTE_REDIRECTS[normalized] || null
}

export function formatCategoryLabel(slug = "") {
  if (CATEGORY_SEO[slug]?.name) {
    return CATEGORY_SEO[slug].name
  }
  if (!slug) return "Category"
  return slug
    .split("-")
    .filter(Boolean)
    .map((part) => part.charAt(0).toUpperCase() + part.slice(1))
    .join(" ")
}

export function getCategorySeoMeta(slug, matchedCategory = null, { isMissing = false } = {}) {
  const normalizedSlug = String(slug || "").trim()
  const label = matchedCategory?.name || formatCategoryLabel(normalizedSlug)
  const curatedDescription = CATEGORY_SEO[normalizedSlug]?.description
  const description = (matchedCategory?.description && matchedCategory.description.trim())
    || curatedDescription
    || `Latest ${label} stories, startup updates, and analysis from StartupFlash.`
  const canonicalPath = `/category/${encodeURIComponent(normalizedSlug)}`

  return {
    status: 200,
    title: `${label} | StartupFlash`,
    description,
    canonicalPath,
    canonicalUrl: `${SITE_ORIGIN}${canonicalPath}`,
    robots: isMissing ? "noindex, follow" : "index, follow",
    ogType: "website",
    isIndexable: !isMissing
  }
}

export function getRouteSeoMeta(pathname) {
  const normalized = normalizePathname(pathname)

  const publicEntry = PUBLIC_PAGE_SEO[normalized]
  if (publicEntry) {
    return {
      status: 200,
      ...publicEntry,
      canonicalUrl: `${SITE_ORIGIN}${publicEntry.canonicalPath}`,
      isIndexable: true
    }
  }

  const categoryMatch = /^\/category\/([^/]+)$/.exec(normalized)
  if (categoryMatch) {
    let decodedSlug
    try {
      decodedSlug = decodeURIComponent(categoryMatch[1])
    } catch {
      decodedSlug = null
    }
    if (decodedSlug && !decodedSlug.includes("/") && decodedSlug !== "." && decodedSlug !== "..") {
      return getCategorySeoMeta(decodedSlug)
    }
  }

  if (normalized === "/search") {
    return {
      status: 200,
      title: "Search | StartupFlash",
      description: "Search StartupFlash startup stories, founders, and funding news.",
      canonicalPath: "/search",
      canonicalUrl: `${SITE_ORIGIN}/search`,
      robots: "noindex, follow",
      ogType: "website",
      isIndexable: false
    }
  }

  if (normalized === "/login") {
    return {
      status: 200,
      title: "Contributor Sign In | StartupFlash",
      description: "Sign in to the StartupFlash contributor and editorial workspace.",
      canonicalPath: null,
      canonicalUrl: null,
      robots: "noindex, nofollow",
      ogType: "website",
      isIndexable: false
    }
  }

  if (normalized === "/accept-invitation") {
    return {
      status: 200,
      title: "Accept Invitation | StartupFlash",
      description: "Activate your invited StartupFlash contributor account.",
      canonicalPath: null,
      canonicalUrl: null,
      robots: "noindex, nofollow",
      ogType: "website",
      isIndexable: false
    }
  }

  if (normalized === "/admin"
    || normalized.startsWith("/admin/")
    || normalized === "/workspace"
    || normalized.startsWith("/workspace/")) {
    return {
      status: 200,
      title: "StartupFlash CMS",
      description: "StartupFlash editorial management workspace.",
      canonicalPath: null,
      canonicalUrl: null,
      robots: "noindex, nofollow",
      ogType: "website",
      isIndexable: false
    }
  }

  return {
    status: 404,
    title: "404 | StartupFlash",
    description: "The requested StartupFlash page could not be found.",
    canonicalPath: null,
    canonicalUrl: null,
    robots: "noindex, nofollow",
    ogType: "website",
    isIndexable: false
  }
}
