import { describe, expect, it } from 'bun:test'
import { createClaimCache } from './recorder-claim'

const makeClock = () => {
  let current = 1_000
  return {
    now: () => current,
    advance: (ms: number) => {
      current += ms
    },
  }
}

describe('recorder claim cache', () => {
  it('answers a claimed tab and reuses the cached set for the positive TTL', async () => {
    const clock = makeClock()
    let reads = 0
    const cache = createClaimCache({
      listLiveTabIds: async () => {
        reads += 1
        return new Set([7])
      },
      now: clock.now,
    })

    expect(await cache.isClaimed(7)).toBe(true)
    clock.advance(1_500)
    expect(await cache.isClaimed(7)).toBe(true)
    expect(reads).toBe(1)
  })

  it('shortens the cached answer after a miss so the next poll sees a fresh claim', async () => {
    const clock = makeClock()
    let ids = new Set<number>()
    let reads = 0
    const cache = createClaimCache({
      listLiveTabIds: async () => {
        reads += 1
        return new Set(ids)
      },
      now: clock.now,
    })

    expect(await cache.isClaimed(9)).toBe(false)
    // The agent claims tab 9 while the negative answer is still cached.
    ids = new Set([9])
    clock.advance(500)
    expect(await cache.isClaimed(9)).toBe(true)
    expect(reads).toBe(2)
  })

  it('refresh bypasses a warm cache so a just-created tab is not missed', async () => {
    const clock = makeClock()
    let ids = new Set([1])
    const cache = createClaimCache({
      listLiveTabIds: async () => new Set(ids),
      now: clock.now,
    })

    expect(await cache.isClaimed(1)).toBe(true)
    ids = new Set([1, 2])
    expect(await cache.refresh()).toEqual(new Set([1, 2]))
    clock.advance(1)
    expect(await cache.isClaimed(2)).toBe(true)
  })

  it('coalesces concurrent reads into one live-sessions call', async () => {
    let reads = 0
    let release: (ids: Set<number>) => void = () => {}
    const cache = createClaimCache({
      listLiveTabIds: () => {
        reads += 1
        return new Promise<Set<number>>((resolve) => {
          release = resolve
        })
      },
    })

    const first = cache.isClaimed(3)
    const second = cache.isClaimed(4)
    await Promise.resolve()
    release(new Set([3]))
    expect(await first).toBe(true)
    expect(await second).toBe(false)
    expect(reads).toBe(1)
  })

  it('clear drops the cached set', async () => {
    const clock = makeClock()
    let reads = 0
    const cache = createClaimCache({
      listLiveTabIds: async () => {
        reads += 1
        return new Set([5])
      },
      now: clock.now,
    })

    expect(await cache.isClaimed(5)).toBe(true)
    cache.clear()
    expect(await cache.isClaimed(5)).toBe(true)
    expect(reads).toBe(2)
  })
})
