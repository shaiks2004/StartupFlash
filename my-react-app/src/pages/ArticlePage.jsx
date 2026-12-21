import { useMemo, useState } from "react"
import { Link, useParams } from "react-router-dom"
import { Helmet } from "react-helmet-async"
import { ArrowLeft, Dot, Link as LinkIcon } from "lucide-react"
import DOMPurify from "dompurify"
import { usePost } from "../hooks/usePost"
import { usePosts } from "../hooks/usePosts"
import {
  buildContentWithToc,
  extractHeroImageFromContent,
  formatDate,
  insertInlineAdAfterFirstParagraph
} from "../utils/content"
import {
  getAuthorName,
  getCategorySlugs,
  getFeaturedImageMeta,
  getReadTime,
  getTrustedImageUrl,
  stripHtml
} from "../utils/wp"
import { getPageUrl, SITE_URL } from "../utils/site"
import ProgressBar from "../components/ProgressBar"
import LoadingSkeleton from "../components/LoadingSkeleton"
import AdBanner from "../components/AdBanner"
import RelatedArticlesSection from "../components/RelatedArticlesSection"
import ResponsiveImage from "../components/ResponsiveImage"
import "../styles/pages/article.css"
import "../styles/components/card-utilities.css"
import "../styles/components/ad-banner-slot.css"

const CANONICAL_ORIGIN = SITE_URL

function getArticleCanonical(article) {
  const fallback = `${CANONICAL_ORIGIN}/article/${encodeURIComponent(article.slug)}`
  const value = article.seo?.canonicalUrl
  if (typeof value !== "string" || Array.from(value).some((character) => {
    const code = character.charCodeAt(0)
    return code <= 0x20 || code === 0x7f
  })) {
    return fallback
  }

  try {
    const candidate = new URL(value)
    const expected = new URL(fallback)
    if (candidate.protocol === "https:"
      && candidate.origin === expected.origin
      && candidate.pathname === expected.pathname
      && !candidate.search
      && !candidate.hash
      && !candidate.username
      && !candidate.password) {
      return candidate.href
    }
  } catch {
    return fallback
  }

  return fallback
}

function ArticlePage() {
  const { slug } = useParams()
  const { post, loading, error } = usePost({ slug })
  const [heroFailed, setHeroFailed] = useState(false)

  const sanitized = useMemo(() => {
    const { content, hero } = extractHeroImageFromContent(
      post?.contentHtml || ""
    )
    const withAd = insertInlineAdAfterFirstParagraph(content)
    const clean = DOMPurify.sanitize(withAd, { USE_PROFILES: { html: true } })
    const parsed = new DOMParser().parseFromString(clean, "text/html")

    parsed.querySelectorAll("style").forEach((style) => style.remove())
    parsed.querySelectorAll("[style]").forEach((element) => {
      element.removeAttribute("style")
    })
    parsed.querySelectorAll("img").forEach((image) => {
      const source = getTrustedImageUrl(image.getAttribute("src"))
      if (source) {
        image.setAttribute("src", source)
        image.setAttribute("loading", "lazy")
        image.setAttribute("decoding", "async")
      } else {
        image.removeAttribute("src")
      }
      image.removeAttribute("srcset")
    })
    parsed.querySelectorAll("source").forEach((source) => {
      source.removeAttribute("src")
      source.removeAttribute("srcset")
    })
    parsed.querySelectorAll("video[poster]").forEach((video) => {
      video.removeAttribute("poster")
    })

    return {
      ...buildContentWithToc(parsed.body.innerHTML),
      hero: hero ? { ...hero, src: getTrustedImageUrl(hero.src) || "" } : null
    }
  }, [post])

  const primaryCategorySlug = getCategorySlugs(post)[0]
  const { posts: relatedPosts } = usePosts({
    category: primaryCategorySlug,
    limit: 6,
    enabled: Boolean(primaryCategorySlug)
  })

  if (loading) {
    return <LoadingSkeleton lines={6} />
  }

  if (error || !post) {
    return <p className="error-text">Unable to load article.</p>
  }

  const readTime = getReadTime(post.contentHtml || "")
  const canonical = getArticleCanonical(post)
  const articleTitle = stripHtml(post.seo?.title || post.title || "Untitled story")
  const description = stripHtml(post.seo?.description || post.excerpt || "")
  const openGraphTitle = stripHtml(post.seo?.openGraph?.title || articleTitle)
  const openGraphDescription = stripHtml(
    post.seo?.openGraph?.description || description
  )
  const encodedShareUrl = encodeURIComponent(canonical)
  const encodedShareTitle = encodeURIComponent(articleTitle)
  const whatsappMessage = encodeURIComponent(`${articleTitle}\n${canonical}`)
  const heroMeta = getFeaturedImageMeta(post)
  const heroImage = heroFailed
    ? ""
    : heroMeta.src
      || getTrustedImageUrl(post.seo?.openGraph?.imageUrl)
      || getTrustedImageUrl(sanitized.hero?.src)
  const heroVariants = heroImage === heroMeta.src ? heroMeta.variants : []
  const robotsDirectives = post.seo?.robotsDirectives || []
  const fallbackRelated = relatedPosts.filter((item) => item.id !== post.id).slice(0, 4)
  const jsonLd = {
    "@context": "https://schema.org",
    "@type": "NewsArticle",
    headline: articleTitle,
    image: heroImage ? [heroImage] : undefined,
    datePublished: post.publishedAt,
    dateModified: post.modifiedAt || post.publishedAt,
    author: {
      "@type": "Person",
      name: getAuthorName(post)
    },
    publisher: {
      "@type": "Organization",
      name: "StartupFlash",
      logo: {
        "@type": "ImageObject",
        url: getPageUrl("/Logo.jpeg")
      }
    },
    mainEntityOfPage: canonical || undefined
  }

  const handleCopy = () => {
    if (typeof navigator !== "undefined" && navigator.clipboard) {
      navigator.clipboard.writeText(canonical)
    }
  }

  return (
    <article className="article-page">
      <Helmet>
        <title>{articleTitle} | StartupFlash</title>
        <meta name="description" content={description} />
        <meta property="og:type" content="article" />
        <meta property="og:site_name" content="StartupFlash" />
        <meta property="og:title" content={openGraphTitle} />
        <meta property="og:description" content={openGraphDescription} />
        {heroImage && <meta property="og:image" content={heroImage} />}
        <meta
          name="robots"
          content={robotsDirectives.length > 0 ? robotsDirectives.join(", ") : "index, follow"}
        />
        {canonical && <meta property="og:url" content={canonical} />}
        <meta name="twitter:card" content="summary_large_image" />
        <meta name="twitter:title" content={articleTitle} />
        <meta name="twitter:description" content={description} />
        {heroImage && <meta name="twitter:image" content={heroImage} />}
        {post.publishedAt && (
          <meta property="article:published_time" content={post.publishedAt} />
        )}
        {post.modifiedAt && (
          <meta property="article:modified_time" content={post.modifiedAt} />
        )}
        <meta
          property="article:author"
          content={getAuthorName(post)}
        />
        {canonical && <link rel="canonical" href={canonical} />}
        <script type="application/ld+json">
          {JSON.stringify(jsonLd)}
        </script>
      </Helmet>

      <ProgressBar />

      <header className="article-hero">
        <div className="article-breadcrumbs">
          <Link to="/" className="back-link">
            <ArrowLeft size={14} aria-hidden="true" /> Back to home
          </Link>
          {Array.isArray(post.categories) && post.categories.length > 0 && (
            <nav className="article-categories" aria-label="Article categories">
              {post.categories
                .filter((category) => category?.slug && category?.name)
                .map((category) => (
                  <Link
                    key={category.id || category.slug}
                    to={`/category/${encodeURIComponent(category.slug)}`}
                    className="article-category-link"
                  >
                    {category.name}
                  </Link>
                ))}
            </nav>
          )}
        </div>
        <h1>{post.title || "Untitled story"}</h1>
        <div className="article-meta">
          <span>{getAuthorName(post)}</span>
          <span><Dot size={14} aria-hidden="true" /></span>
          <span>{formatDate(post.publishedAt)}</span>
          <span><Dot size={14} aria-hidden="true" /></span>
          <span>{readTime}</span>
        </div>
        {heroImage && (
          <ResponsiveImage
            src={heroImage}
            alt={sanitized.hero?.alt || heroMeta.alt || post.title || "Article hero image"}
            variants={heroVariants}
            sizes="(max-width: 1320px) calc(100vw - 36px), 1320px"
            width={heroMeta.width || 1600}
            height={heroMeta.height || 900}
            loading="eager"
            fetchPriority="high"
            decoding="async"
            onError={() => setHeroFailed(true)}
          />
        )}
      </header>

      <div className="article-share-mobile">
        <span>Share</span>
        <button onClick={handleCopy} type="button"><LinkIcon size={12} aria-hidden="true" /> Copy link</button>
        <a
          href={`https://twitter.com/intent/tweet?url=${encodedShareUrl}&text=${encodedShareTitle}`}
          target="_blank"
          rel="noreferrer"
        >
          X / Twitter
        </a>
        <a
          href={`https://www.linkedin.com/sharing/share-offsite/?url=${encodedShareUrl}`}
          target="_blank"
          rel="noreferrer"
        >
          LinkedIn
        </a>
        <a
          href={`https://api.whatsapp.com/send?text=${whatsappMessage}`}
          target="_blank"
          rel="noreferrer"
        >
          WhatsApp
        </a>
      </div>

      <AdBanner variant="leaderboard" />

      {sanitized.headings.length > 0 && (
        <aside className="article-toc">
          <h3>On this page</h3>
          <ul>
            {sanitized.headings.map((heading) => (
              <li key={heading.id} className={heading.level}>
                <a href={`#${heading.id}`}>{heading.text}</a>
              </li>
            ))}
          </ul>
        </aside>
      )}

      <div className="article-layout">
        <aside className="article-share-sidebar">
          <span>Share</span>
          <button onClick={handleCopy} type="button">Copy link</button>
          <a
            href={`https://twitter.com/intent/tweet?url=${encodedShareUrl}&text=${encodedShareTitle}`}
            target="_blank"
            rel="noreferrer"
          >
            X / Twitter
          </a>
          <a
            href={`https://www.linkedin.com/sharing/share-offsite/?url=${encodedShareUrl}`}
            target="_blank"
            rel="noreferrer"
          >
            LinkedIn
          </a>
          <a
            href={`https://api.whatsapp.com/send?text=${whatsappMessage}`}
            target="_blank"
            rel="noreferrer"
          >
            WhatsApp
          </a>
        </aside>

        <section
          className="article-content"
          dangerouslySetInnerHTML={{ __html: sanitized.content }}
        />

        <aside className="article-rail-ad">
          <AdBanner variant="rectangle" />
        </aside>
      </div>

      <div className="article-author">
        <div>
          <p>Written by</p>
          <h4>{getAuthorName(post)}</h4>
        </div>
        <div className="article-author-links">
          <span>StartupFlash Editorial</span>
          <nav aria-label="Editorial standards">
            <Link to="/editorial-policy">Editorial Policy</Link>
            <Link to="/about-us">About Us</Link>
          </nav>
        </div>
      </div>

      <RelatedArticlesSection
        slug={post.slug}
        currentPostId={post.id}
        fallbackPosts={fallbackRelated}
      />
    </article>
  )
}

export default ArticlePage
