/**
 * Coalesces the "which tabs belong to a live agent session" read that every
 * recorder gate shares. A claim lands the moment an agent opens a tab, so the
 * cache is short while nothing is claimed and longer once a set exists: any
 * member of that set keeps recording until its own `recorder-stop`.
 */
export interface ClaimCacheOptions {
  listLiveTabIds: () => Promise<Set<number>>
  now?: () => number
  positiveTtlMs?: number
  negativeTtlMs?: number
}

export interface ClaimCache {
  /** Fresh answer for a tab that was just created; bypasses the cache. */
  refresh: () => Promise<Set<number>>
  isClaimed: (tabId: number) => Promise<boolean>
  clear: () => void
}

export function createClaimCache({
  listLiveTabIds,
  now = Date.now,
  positiveTtlMs = 2000,
  negativeTtlMs = 400,
}: ClaimCacheOptions): ClaimCache {
  let entry: { at: number; ids: Set<number>; ttl: number } | null = null
  let inFlight: Promise<Set<number>> | null = null

  // Concurrent polls from many tabs share one live-sessions read.
  const read = async (force: boolean): Promise<Set<number>> => {
    if (!force && entry && now() - entry.at < entry.ttl) return entry.ids
    if (inFlight) return await inFlight
    inFlight = listLiveTabIds()
      .then((ids) => {
        entry = { at: now(), ids, ttl: positiveTtlMs }
        return ids
      })
      .finally(() => {
        inFlight = null
      })
    return await inFlight
  }

  return {
    refresh: () => read(true),
    async isClaimed(tabId: number): Promise<boolean> {
      const ids = await read(false)
      if (ids.has(tabId)) return true
      // A claim can land at any moment — an agent may be opening this tab
      // right now. Shorten the cached answer so the next poll sees it rather
      // than waiting out the full TTL.
      if (entry) entry.ttl = negativeTtlMs
      return false
    },
    clear() {
      entry = null
    },
  }
}
