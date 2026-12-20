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
  return resolveMediaDeliveryUrl(contentImage)
    || getWordPressMediaDeliveryUrl(contentImage)
    || getTrustedPublicMediaUrl(contentImage)
    || ""
}

export const buildMediaVariantUrl = (baseUrl, width, format, version) => {
  if (typeof baseUrl !== "string" || !baseUrl) return null
  if (!/\/api\/v1\/media\/(?:attachments\/[1-9]\d{0,18}|by-path\?path=[^#]+)$/.test(baseUrl)) {
    return null
  }
  const params = new URLSearchParams()
  params.set("w", String(width))
  params.set("fmt", String(format))
  if (version) params.set("v", String(version))
  const separator = baseUrl.includes("?") ? "&" : "?"
  return `${baseUrl}${separator}${params.toString()}`
}

export const buildFormatSrcSet = (baseUrl, variants = [], format = "webp") => {
  if (!baseUrl || !Array.isArray(variants) || variants.length === 0) return ""
  const entries = variants
    .filter((variant) =>
      variant
      && variant.format === format
      && Number.isInteger(Number(variant.width))
      && Number(variant.width) > 0
    )
    .sort((a, b) => Number(a.width) - Number(b.width))
    .map((variant) => {
      const url = buildMediaVariantUrl(baseUrl, variant.width, variant.format, variant.version)
      return url ? `${url} ${variant.width}w` : null
    })
    .filter(Boolean)
  return entries.join(", ")
}

export const getFeaturedImageMeta = (article) => {
  const src = getFeaturedImage(article)
  const responsiveEnabled = import.meta.env?.VITE_RESPONSIVE_IMAGES !== "false"
  const variants = responsiveEnabled && Array.isArray(article?.featuredImage?.variants)
    ? article.featuredImage.variants
    : []
  const width = Number.isInteger(Number(article?.featuredImage?.width))
    && Number(article.featuredImage.width) > 0
    ? Number(article.featuredImage.width)
    : null
  const height = Number.isInteger(Number(article?.featuredImage?.height))
    && Number(article.featuredImage.height) > 0
    ? Number(article.featuredImage.height)
    : null

  return {
    src,
    variants,
    width,
    height,
    alt: article?.featuredImage?.altText || article?.title || ""
  }
}

export const getTrustedImageUrl = (value) =>
  resolveMediaDeliveryUrl(value)
  || getWordPressMediaDeliveryUrl(value)
  || getTrustedPublicMediaUrl(value)

export const normalizeRichMediaUrls = (html = "") => {
  if (!html || typeof window === "undefined" || typeof DOMParser === "undefined") {
    return html || ""
  }
  const parser = new DOMParser()
  const doc = parser.parseFromString(html, "text/html")
  doc.querySelectorAll("img").forEach((img) => {
    const rawSrc = img.getAttribute("src")
    const resolved = getTrustedImageUrl(rawSrc)
    if (resolved) {
      img.setAttribute("src", resolved)
    }
  })
  return doc.body.innerHTML
}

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
