import { Link } from "react-router-dom"
import { ArrowUpRight } from "lucide-react"
import { usePosts } from "../hooks/usePosts"
import ArticleCard from "./ArticleCard"
import LoadingSkeleton from "./LoadingSkeleton"

function CategorySection({ title, slug }) {
  const { posts, loading, error } = usePosts({
    category: slug,
    limit: 4
  })

  return (
    <section className="category-section">
      <div className="section-header">
        <div>
          <p>SECTION</p>
          <h2>{title}</h2>
        </div>
        <Link
          to={`/category/${encodeURIComponent(slug)}`}
          className="section-link"
          aria-label={`View all ${title} stories`}
        >
          View all <ArrowUpRight size={14} aria-hidden="true" />
        </Link>
      </div>

      {loading && <LoadingSkeleton lines={2} />}
      {error && <p className="error-text">{error}</p>}

      <div className="category-grid">
        {posts.map((post) => (
          <ArticleCard key={post.id} post={post} />
        ))}
      </div>
    </section>
  )
}

export default CategorySection
