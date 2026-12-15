import { useState } from "react";
import { Link } from "react-router-dom";
import { Dot } from "lucide-react";
import { formatDate } from "../utils/content";
import { getAuthorName, getExcerpt, getFeaturedImageMeta, getPrimaryCategory } from "../utils/wp";
import ResponsiveImage from "./ResponsiveImage";
import "../styles/components/article-card.css";

const DEFAULT_IMAGE = "/flash.png"; // Put flash.png inside public/

const SLOT_CONFIG = {
  compact: {
    sizes: "(max-width: 1024px) calc(100vw - 32px), 112px",
    defaultWidth: 112,
    defaultHeight: 92
  },
  featured: {
    sizes: "(max-width: 1024px) calc(100vw - 32px), 880px",
    defaultWidth: 1200,
    defaultHeight: 675
  },
  default: {
    sizes: "(max-width: 768px) calc(100vw - 32px), 670px",
    defaultWidth: 768,
    defaultHeight: 432
  }
};

function ArticleCard({ post, variant = "default", priority = false }) {
  const [failedImageId, setFailedImageId] = useState(null);
  const featuredMeta = getFeaturedImageMeta(post);
  const useFallback = failedImageId === post.id || !featuredMeta.src;
  const imageSrc = useFallback ? DEFAULT_IMAGE : featuredMeta.src;
  const slot = SLOT_CONFIG[variant] || SLOT_CONFIG.default;
  const width = variant === "compact"
    ? slot.defaultWidth
    : (featuredMeta.width || slot.defaultWidth);
  const height = variant === "compact"
    ? slot.defaultHeight
    : (featuredMeta.height || slot.defaultHeight);

  const category = getPrimaryCategory(post);

  return (
    <article className={`article-card ${variant}`}>
      <Link to={`/article/${post.slug}`} className="article-link">
        <div className="article-media">
          <ResponsiveImage
            src={imageSrc}
            alt={featuredMeta.alt || post.title || "Article image"}
            variants={useFallback ? [] : featuredMeta.variants}
            sizes={slot.sizes}
            width={width}
            height={height}
            loading={priority ? "eager" : "lazy"}
            fetchPriority={priority ? "high" : undefined}
            decoding="async"
            onError={() => setFailedImageId(post.id)}
          />
        </div>

        <div className="article-body">
          <span className="article-category">
            {category || "Startup"}
          </span>

          <h3 className="article-title">{post.title || "Untitled story"}</h3>

          <p className="article-excerpt">
            {getExcerpt(post) ||
              "Read the latest startup and technology insights from StartupFlash."}
          </p>

          <div className="article-meta">
            <span>{getAuthorName(post)}</span>

            <span>
              <Dot size={14} aria-hidden="true" />
            </span>

            <span>{formatDate(post.publishedAt)}</span>
          </div>
        </div>
      </Link>
    </article>
  );
}

export default ArticleCard;