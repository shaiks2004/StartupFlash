import { useState } from "react"
import { Link } from "react-router-dom"
import { ArrowUpRight, Dot } from "lucide-react"
import { formatDate } from "../utils/content"
import {
  getAuthorName,
  getCategorySlugs,
  getExcerpt,
  getFeaturedImageMeta,
  getPrimaryCategory,
  getReadTime
} from "../utils/wp"
import ResponsiveImage from "./ResponsiveImage"
import "../styles/components/hero-editorial.css"

function HeroEditorial({ hero, topStories = [] }) {
  const [heroImageFailed, setHeroImageFailed] = useState(false)

  if (!hero) {
    return null
  }

  const heroMeta = getFeaturedImageMeta(hero)
  const heroImage = heroImageFailed ? "" : heroMeta.src
  const heroCategory = getPrimaryCategory(hero)
  const heroCategorySlug = getCategorySlugs(hero)[0]
  const heroReadTime = getReadTime(hero.contentHtml || hero.excerpt || "")

  return (
    <section className="editorial-hero">
      <div className="editorial-main">
        <Link to={`/article/${hero.slug}`} className="editorial-image">
          {heroImage ? (
            <ResponsiveImage
              src={heroImage}
              alt={heroMeta.alt || hero.title || "Top story image"}
              variants={heroMeta.variants}
              sizes="(max-width: 900px) calc(100vw - 36px), (max-width: 1024px) calc(50vw - 36px), 380px"
              width={heroMeta.width || 1600}
              height={heroMeta.height || 900}
              loading="eager"
              fetchPriority="high"
              decoding="async"
              onError={() => setHeroImageFailed(true)}
            />
          ) : (
            <div className="image-placeholder" />
          )}
        </Link>

        <div className="editorial-content">
          <div className="editorial-tags">
            {heroCategorySlug ? (
              <Link to={`/category/${encodeURIComponent(heroCategorySlug)}`}>
                {heroCategory}
              </Link>
            ) : (
              <span>{heroCategory}</span>
            )}
            <span>Latest</span>
          </div>
          <h1>
            <Link to={`/article/${hero.slug}`}>
              {hero.title || "Untitled story"}
            </Link>
          </h1>
          <p>{getExcerpt(hero) || "A curated analysis from StartupFlash."}</p>
          <div className="editorial-meta">
            <strong>{getAuthorName(hero)}</strong>
            <span><Dot size={14} aria-hidden="true" /></span>
            <span>{formatDate(hero.publishedAt)}</span>
            <span>{heroReadTime}</span>
          </div>
        </div>
      </div>

      <div className="top-stories">
        <div className="top-stories-header">
          <h3>Top Stories</h3>
          <a href="#editorial-feed" className="section-link">
            All <ArrowUpRight size={14} aria-hidden="true" />
          </a>
        </div>

        {topStories.map((story, index) => (
          <Link
            key={story.id}
            to={`/article/${story.slug}`}
            className="story-item"
          >
            <div className="story-number">{String(index + 1).padStart(2, "0")}</div>
            <div className="story-content">
              <span className="story-category">
                {getPrimaryCategory(story)}
              </span>
              <h4>{story.title || "Untitled story"}</h4>
              <div className="story-meta">
                {getAuthorName(story)} <Dot size={12} aria-hidden="true" /> {getReadTime(
                  story.contentHtml || story.excerpt || ""
                )}
              </div>
            </div>
          </Link>
        ))}
      </div>
    </section>
  )
}

export default HeroEditorial
