import { buildFormatSrcSet } from "../utils/wp"

function ResponsiveImage({
  src,
  alt = "",
  variants = [],
  sizes,
  width,
  height,
  loading = "lazy",
  decoding = "async",
  fetchPriority,
  className,
  onError
}) {
  if (!src) return null

  const avifSrcSet = buildFormatSrcSet(src, variants, "avif")
  const webpSrcSet = buildFormatSrcSet(src, variants, "webp")
  const priorityProps = fetchPriority ? { fetchpriority: fetchPriority } : {}
  const dimensions = {
    ...(width ? { width } : {}),
    ...(height ? { height } : {})
  }

  const imgElement = (
    <img
      src={src}
      alt={alt}
      loading={loading}
      decoding={decoding}
      className={className}
      onError={onError}
      {...dimensions}
      {...priorityProps}
    />
  )

  if (!avifSrcSet && !webpSrcSet) {
    return imgElement
  }

  return (
    <picture style={{ display: "contents" }}>
      {avifSrcSet && <source type="image/avif" srcSet={avifSrcSet} sizes={sizes} />}
      {webpSrcSet && <source type="image/webp" srcSet={webpSrcSet} sizes={sizes} />}
      {imgElement}
    </picture>
  )
}

export default ResponsiveImage
