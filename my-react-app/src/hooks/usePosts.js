import { useEffect, useMemo, useState } from "react"
import { getArticles } from "../services/api"

const DEFAULT_LIMIT = 9

export const usePosts = (params = {}) => {
  const {
    enabled = true,
    page: initialPage = 1,
    limit = DEFAULT_LIMIT,
    ...filterParams
  } = params
  const filtersKey = JSON.stringify(filterParams)
  const queryBase = useMemo(() => JSON.parse(filtersKey), [filtersKey])

  const [posts, setPosts] = useState([])
  const [pageState, setPageState] = useState({ key: filtersKey, page: initialPage })
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState("")
  const [hasMore, setHasMore] = useState(true)
  const [pagination, setPagination] = useState(null)

  const paramsKey = `${filtersKey}:${limit}`
  const page = pageState.key === paramsKey ? pageState.page : initialPage

  const queryParams = useMemo(
    () => ({ ...queryBase, page, limit }),
    [queryBase, page, limit]
  )

  useEffect(() => {
    let isMounted = true

    const fetchPosts = async () => {
      if (!enabled) {
        setPosts([])
        setHasMore(false)
        setPagination(null)
        setLoading(false)
        return
      }
      try {
        setLoading(true)
        setError("")

        const response = await getArticles(queryParams)

        if (!isMounted) {
          return
        }

        if (page === initialPage) {
          setPosts(response.data)
        } else {
          setPosts((prev) => [...prev, ...response.data])
        }

        setPagination(response.pagination)
        setHasMore(response.pagination.hasMore)
      } catch (err) {
        if (isMounted) {
          setError(err.message || "Failed to load posts")
        }
      } finally {
        if (isMounted) {
          setLoading(false)
        }
      }
    }

    fetchPosts()

    return () => {
      isMounted = false
    }
  }, [queryParams, page, initialPage, enabled])

  const loadMore = () => {
    if (!loading && hasMore) {
      setPageState((previous) => ({
        key: paramsKey,
        page: (previous.key === paramsKey ? previous.page : initialPage) + 1
      }))
    }
  }

  const reset = () => {
    setPageState({ key: paramsKey, page: initialPage })
  }

  return { posts, loading, error, hasMore, loadMore, reset, page, pagination }
}
