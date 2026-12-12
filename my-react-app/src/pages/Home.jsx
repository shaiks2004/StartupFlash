import { useMemo } from "react"
import { Helmet } from "react-helmet-async"
import { usePosts } from "../hooks/usePosts"
import { useCategories } from "../hooks/useCategories"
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

function Home() {
  const { posts, loading, error, hasMore, loadMore } = usePosts({ limit: 12 })
  const { categories } = useCategories()

  const hero = posts?.[0]
  const topStories = posts?.slice(1, 4) || []

  const tickerItems = useMemo(
    () => posts.map((post) => post.title || "").filter(Boolean),
    [posts]
  )

  return (
    <div className="home">
      <Helmet>
        <title>StartupFlash | Startup News & Funding Intelligence</title>
        <meta
          name="description"
          content="StartupFlash delivers premium startup journalism, funding signals, and founder stories."
        />
      </Helmet>

      <Ticker items={tickerItems} />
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
