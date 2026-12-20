import { useEffect, useState } from "react"
import { getRelatedArticles } from "../services/api"
import ArticleCard from "./ArticleCard"
import LoadingSkeleton from "./LoadingSkeleton"

function RelatedArticlesSection({
  slug,
  currentPostId,
  fallbackPosts = []
}) {
  const [items, setItems] = useState([])
  const [loading, setLoading] = useState(Boolean(slug))
  const [strategy, setStrategy] = useState("")

  useEffect(() => {
    if (!slug) return undefined
    let active = true
    Promise.resolve().then(() => {
      if (active) setLoading(true)
      getRelatedArticles(slug, { limit: 4 })
        .then((res) => {
          if (!active) return
          const filtered = (res?.data || [])
            .filter((item) => item && item.id !== currentPostId)
            .slice(0, 5)
          setItems(filtered)
          setStrategy(res?.meta?.strategy || "")
        })
        .catch(() => {
          if (!active) return
          setItems([])
          setStrategy("fallback")
        })
        .finally(() => {
          if (active) setLoading(false)
        })
    })
    return () => { active = false }
  }, [currentPostId, slug])

  const fallback = (Array.isArray(fallbackPosts) ? fallbackPosts : [])
    .filter((item) => item && item.id !== currentPostId)
    .slice(0, 4)
  const visiblePosts = items.length > 0 ? items : fallback

  return (
    <section
      className="related-articles"
      aria-label="Related stories"
      data-recommendation-strategy={strategy || undefined}
    >
      <div className="section-header">
        <div>
          <p>RELATED COVERAGE</p>
          <h2>Related stories</h2>
        </div>
      </div>

      {loading && visiblePosts.length === 0 ? (
        <div className="feed-grid" style={{ minHeight: "320px" }}>
          <LoadingSkeleton lines={3} />
          <LoadingSkeleton lines={3} />
          <LoadingSkeleton lines={3} />
        </div>
      ) : visiblePosts.length > 0 ? (
        <div className="feed-grid">
          {visiblePosts.map((item) => (
            <ArticleCard key={item.id} post={item} />
          ))}
        </div>
      ) : (
        <p className="error-text">No related stories available yet.</p>
      )}
    </section>
  )
}

export default RelatedArticlesSection
