import { useState } from "react";
import { Link } from "react-router-dom";
import { Dot } from "lucide-react";
import { formatDate } from "../utils/content";
import { getAuthorName, getExcerpt, getFeaturedImage, getPrimaryCategory } from "../utils/wp";
import "../styles/components/article-card.css";

const DEFAULT_IMAGE = "/flash.png"; // Put flash.png inside public/

function ArticleCard({ post, variant = "default" }) {
  const [failedImageId, setFailedImageId] = useState(null);
  const featuredImage = getFeaturedImage(post);
  const imageSrc = failedImageId === post.id
    ? DEFAULT_IMAGE
    : featuredImage || DEFAULT_IMAGE;

  const category = getPrimaryCategory(post);

  return (
    <article className={`article-card ${variant}`}>
      <Link to={`/article/${post.slug}`} className="article-link">
        <div className="article-media">
          <img
            src={imageSrc}
            alt={post.title || "Article image"}
            loading="lazy"
            decoding="async"
            width="768"
            height="432"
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