export const SITE_URL = "https://startupflash.in"

export const getPageUrl = (pathname = "/") => {
  const normalizedPath = pathname.startsWith("/") ? pathname : `/${pathname}`
  return `${SITE_URL}${normalizedPath}`
}
