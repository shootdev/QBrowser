import { afterEach, beforeEach, describe, expect, it } from 'bun:test'
import { faviconSources, resetFaviconCache } from './favicon'

const globals = globalThis as { chrome?: unknown }
const originalFetch = globalThis.fetch
const DEFAULT_ICON = [1, 2, 3]
const CACHED =
  'chrome-extension://neo/_favicon/?pageUrl=https%3A%2F%2Fx.com&size=32'

function stubFetch(handler: (url: string) => Promise<Response>) {
  globalThis.fetch = Object.assign(handler, {
    preconnect: originalFetch.preconnect,
  }) as typeof fetch
}

/** The browser's favicon endpoint: known pages get their icon, anything else the default. */
function browserWithIcons(icons: Record<string, number[]>) {
  globals.chrome = {
    runtime: {
      id: 'neo',
      getURL: (path: string) => `chrome-extension://neo${path}`,
    },
  }
  stubFetch(async (input) => {
    const page = new URL(input).searchParams.get('pageUrl') ?? ''
    return new Response(new Uint8Array(icons[page] ?? DEFAULT_ICON))
  })
}

beforeEach(() => resetFaviconCache())

afterEach(() => {
  delete globals.chrome
  globalThis.fetch = originalFetch
})

describe('faviconSources', () => {
  it('starts with the browser cache when it holds the site’s icon', async () => {
    browserWithIcons({ 'https://x.com': [9, 9] })
    expect(await faviconSources('x.com', 32)).toEqual([CACHED])
  })

  it('has nothing when the cache only holds the default icon', async () => {
    browserWithIcons({})
    expect(await faviconSources('https://x.com/home', 32)).toEqual([])
  })

  it('has nothing when the cache cannot be read', async () => {
    browserWithIcons({})
    stubFetch(async () => {
      throw new Error('blocked')
    })
    expect(await faviconSources('x.com', 32)).toEqual([])
  })

  it('never reaches a third-party icon service, even outside the extension', async () => {
    stubFetch(async () => {
      throw new Error('a third-party lookup is not allowed')
    })
    expect(await faviconSources('x.com', 32)).toEqual([])
  })

  it('has nothing for an empty site', async () => {
    expect(await faviconSources('', 32)).toEqual([])
  })
})
