import { useMemo } from "react"
import { Helmet } from "react-helmet-async"
import { usePosts } from "../hooks/usePosts"
import { useCategories } from "../hooks/useCategories"
import { DEFAULT_SOCIAL_IMAGE, getRouteSeoMeta } from "../utils/seo"
import Ticker from "../components/Ticker"
import HeroEditorial from "../components/HeroEditorial"
import TheFeed from "../components/TheFeed"
import CategorySection from "../components/CategorySection"
import Newsletter from "../components/Newsletter"
import LoadingSkeleton from "../components/LoadingSkeleton"
import AdBanner from "../components/AdBanner"
import "../styles/pages/home.css"
import "../styles/components/card-utilities.css"
import "../styles/components/ad-banner-slot.css"

const HOME_SEO = getRouteSeoMeta("/")

function Home() {
  const { posts, loading, error, hasMore, loadMore } = usePosts({ limit: 12 })
  const { categories } = useCategories()
  const seo = HOME_SEO

  const hero = posts?.[0]
  const topStories = posts?.slice(1, 4) || []

  const tickerItems = useMemo(
    () => posts.map((post) => post.title || "").filter(Boolean),
    [posts]
  )

  return (
    <div className="home">
      <Helmet>
        <title>{seo.title}</title>
        <meta name="description" content={seo.description} />
        <meta name="robots" content={seo.robots} />
        <link rel="canonical" href={seo.canonicalUrl} />
        <meta property="og:type" content={seo.ogType} />
        <meta property="og:title" content={seo.title} />
        <meta property="og:description" content={seo.description} />
        <meta property="og:url" content={seo.canonicalUrl} />
        <meta property="og:image" content={DEFAULT_SOCIAL_IMAGE} />
        <meta name="twitter:title" content={seo.title} />
        <meta name="twitter:description" content={seo.description} />
        <script type="application/ld+json">
          {JSON.stringify(seo.jsonLd)}
        </script>
      </Helmet>

      <Ticker items={tickerItems} />
      {!hero && (
        <h1 className="sr-only">
          StartupFlash — Startup News, Funding Intelligence &amp; Founder Stories
        </h1>
      )}
      {loading && !hero ? (
        <LoadingSkeleton lines={4} />
      ) : (
        <HeroEditorial hero={hero} topStories={topStories} />
      )}
      {!loading && error && !hero && (
        <p className="error-text">Unable to load latest stories right now.</p>
      )}
      {!loading && !error && !hero && (
        <p className="error-text">No featured stories are available yet.</p>
      )}
      <TheFeed
        posts={posts}
        loading={loading}
        error={error}
        hasMore={hasMore}
        onLoadMore={loadMore}
      />

      {categories.map((category) => (
        <CategorySection
          key={category.id || category.slug}
          title={category.name}
          slug={category.slug}
        />
      ))}
      <AdBanner variant="leaderboard" />
      <Newsletter />
    </div>
  )
}

export default Home
