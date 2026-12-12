import { getTrustedPublicMediaUrl } from "./media-url"
import {
  getWordPressMediaDeliveryUrl,
  resolveMediaDeliveryUrl
} from "../services/api"

export const stripHtml = (html = "") =>
  html.replace(/<[^>]*>/g, " ").replace(/\s+/g, " ").trim()

export const getFeaturedImage = (article) => {
  const featuredImage = article?.featuredImage?.mediaUrl
  const deliveredFeaturedImage = resolveMediaDeliveryUrl(featuredImage)
  if (deliveredFeaturedImage) return deliveredFeaturedImage

  const publicFeaturedImage = article?.featuredImage?.publicUrl
  const trustedFeaturedImage = getTrustedPublicMediaUrl(publicFeaturedImage)
  if (trustedFeaturedImage) return trustedFeaturedImage

  const contentImage = article?.contentHtml?.match(
    /<img[^>]+src=["']([^"']+)["']/i
  )?.[1]
  return getWordPressMediaDeliveryUrl(contentImage)
    || getTrustedPublicMediaUrl(contentImage)
    || ""
}

export const getTrustedImageUrl = (value) =>
  resolveMediaDeliveryUrl(value)
  || getWordPressMediaDeliveryUrl(value)
  || getTrustedPublicMediaUrl(value)

export const getAuthorName = (article) =>
  article?.author?.displayName || "StartupFlash"

export const getCategoryNames = (article) =>
  Array.isArray(article?.categories)
    ? article.categories.map((category) => category?.name).filter(Boolean)
    : []

export const getCategorySlugs = (article) =>
  Array.isArray(article?.categories)
    ? article.categories.map((category) => category?.slug).filter(Boolean)
    : []

export const getCategoryIds = (article) =>
  Array.isArray(article?.categories)
    ? article.categories.map((category) => category?.id).filter(Boolean)
    : []

export const getPrimaryCategory = (article) =>
  getCategoryNames(article)[0] || "Startup"

export const getExcerpt = (article) =>
  stripHtml(article?.excerpt || "")

export const getReadTime = (content = "") => {
  const words = stripHtml(content).split(" ").filter(Boolean).length
  const minutes = Math.max(1, Math.round(words / 220))
  return `${minutes} min`
}

export const normalizePost = (article) => ({
  id: article?.id,
  slug: article?.slug,
  title: article?.title || "",
  excerpt: getExcerpt(article),
  content: article?.contentHtml || "",
  date: article?.publishedAt,
  author: getAuthorName(article),
  category: getPrimaryCategory(article),
  categories: getCategoryNames(article),
  image: getFeaturedImage(article),
  raw: article
})
