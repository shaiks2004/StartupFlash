import { useMemo } from "react"
import { useAuth } from "./useAuth"
import { createCmsClient } from "../services/cms-api"

export function useCmsApi() {
  const { csrfToken, refreshSession } = useAuth()

  return useMemo(() => createCmsClient({
    getCsrfToken: () => csrfToken,
    refreshSession
  }), [csrfToken, refreshSession])
}
