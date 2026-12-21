import { useMemo } from "react"
import { useLocation } from "react-router-dom"
import { Helmet } from "react-helmet-async"
import { useSearch } from "../hooks/useSearch"
import { getRouteSeoMeta } from "../utils/seo"
import ArticleCard from "../components/ArticleCard"
import LoadingSkeleton from "../components/LoadingSkeleton"
import "../styles/pages/search.css"
import "../styles/components/card-utilities.css"

const useQuery = () => {
  const { search } = useLocation()
  return useMemo(() => new URLSearchParams(search), [search])
}

function SearchPage() {
  const query = useQuery()
  const term = query.get("q") || ""
  const { results, loading, error, hasMore, loadMore } = useSearch(term, { limit: 12 })
  const seo = getRouteSeoMeta("/search")

  return (
    <section className="search-page">
      <Helmet>
        <title>{term ? `Search: ${term} | StartupFlash` : seo.title}</title>
        <meta name="description" content={seo.description} />
        <meta name="robots" content={seo.robots} />
        <link rel="canonical" href={seo.canonicalUrl} />
      </Helmet>

      <div className="page-header">
        <div>
          <p>SEARCH</p>
          <h1>{term ? `Results for "${term}"` : "Search"}</h1>
        </div>
      </div>

      {loading && <LoadingSkeleton lines={4} />}
      {error && <p className="error-text">{error}</p>}

      <div className="feed-grid">
        {results.map((post) => (
          <ArticleCard key={post.id} post={post} />
        ))}
      </div>

      {!loading && term && results.length === 0 && (
        <p className="error-text">No stories matched your search.</p>
      )}
      {hasMore && (
        <button className="load-more" onClick={loadMore} type="button">
          Load more
        </button>
      )}
    </section>
  )
}

export default SearchPage
