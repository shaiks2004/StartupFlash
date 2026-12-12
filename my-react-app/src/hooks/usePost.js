import { useEffect, useState } from "react"
import { getArticleBySlug } from "../services/api"

export const usePost = ({ slug }) => {
  const [post, setPost] = useState(null)
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState("")

  useEffect(() => {
    let isMounted = true

    const fetchPost = async () => {
      try {
        setLoading(true)
        setError("")

        const data = await getArticleBySlug(slug)

        if (isMounted) {
          setPost(data)
        }
      } catch (err) {
        if (isMounted) {
          setError(err.message || "Failed to load post")
        }
      } finally {
        if (isMounted) {
          setLoading(false)
        }
      }
    }

    if (slug) {
      fetchPost()
    }

    return () => {
      isMounted = false
    }
  }, [slug])

  return { post, loading, error }
}
