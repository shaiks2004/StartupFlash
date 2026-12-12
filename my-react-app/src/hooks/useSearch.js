import { useEffect, useMemo, useState } from "react"
import { searchArticles } from "../services/api"

export const useSearch = (query, params = {}) => {
  const searchTerm = typeof query === "string" ? query.trim() : ""
  const { enabled = true, ...searchParams } = params
  const paramsKey = JSON.stringify(searchParams)
  const options = useMemo(() => JSON.parse(paramsKey), [paramsKey])
  const searchKey = `${searchTerm}:${paramsKey}`
  const [results, setResults] = useState([])
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState("")
  const [pageState, setPageState] = useState({ key: searchKey, page: 1 })
  const [pagination, setPagination] = useState(null)
  const page = pageState.key === searchKey ? pageState.page : 1

  useEffect(() => {
    let isMounted = true

    const fetchResults = async () => {
      if (!enabled || !searchTerm) {
        setResults([])
        setPagination(null)
        setLoading(false)
        return
      }

      try {
        setLoading(true)
        setError("")
        const response = await searchArticles(searchTerm, { ...options, page })
        if (isMounted) {
          setResults((previous) => page === 1
            ? response.data
            : [...previous, ...response.data])
          setPagination(response.pagination)
        }
      } catch (err) {
        if (isMounted) {
          setError(err.message || "Failed to search")
        }
      } finally {
        if (isMounted) {
          setLoading(false)
        }
      }
    }

    fetchResults()

    return () => {
      isMounted = false
    }
  }, [searchTerm, paramsKey, page, options, enabled])

  const loadMore = () => {
    if (!loading && pagination?.hasMore) {
      setPageState((previous) => ({
        key: searchKey,
        page: (previous.key === searchKey ? previous.page : 1) + 1
      }))
    }
  }

  return {
    results,
    loading,
    error,
    pagination,
    hasMore: Boolean(pagination?.hasMore),
    loadMore
  }
}
