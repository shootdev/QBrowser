import { registerDiagnostics } from '@browseros/diagnostics/extension'
/**
 * @license
 * Copyright 2025 BrowserOS
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import { SessionStatus } from '@browseros/claw-api'
import { ClawApiClient } from '@browseros/claw-api-client'
import { defineBackground } from 'wxt/utils/define-background'
import { resolveBrowserOSServerBaseUrl } from '@/modules/api/browseros-ports'
import { type Attention, registerAttention } from '@/modules/attention/register'
import { createClaimCache, createRecordingsRelay } from '@/modules/recorder'
import type { TakeoverResolveMessage } from '@/modules/takeover/takeover.types'
import { createTakeoverBridge } from '@/modules/takeover/takeover-bridge'
import { registerExtensionUpdates } from '@/modules/updates/register'

/** Supplies Chrome's trusted tab/document identity to the durable recorder relay. */
export default defineBackground(() => {
  registerExtensionUpdates()
  registerDiagnostics('browseros-neo', resolveBrowserOSServerBaseUrl)
  const relay = createRecordingsRelay({
    resolveServerBaseUrl: resolveBrowserOSServerBaseUrl,
  })
  const requestResnapshot = (tabId: number) => {
    // Tabs can disappear between recovery detection and message delivery.
    try {
      void chrome.tabs
        .sendMessage(tabId, { type: 'recorder-resnapshot' })
        .catch(() => {})
    } catch {}
  }
  const requestStop = (tabId: number) => {
    // The tab's session has ended; stop recording it through the cleanup grace.
    try {
      void chrome.tabs
        .sendMessage(tabId, { type: 'recorder-stop' })
        .catch(() => {})
    } catch {}
  }

  relay.onTabRecoveredAfterLoss(requestResnapshot)
  relay.onTabRecordingRetired(requestStop)
  void relay.start().catch((error) => {
    console.warn('[browseros-claw replay] durable outbox startup failed', error)
  })

  // Recording is gated: a content script only records while its tab belongs to a live agent
  // session, so ordinary browsing never reaches the replay store. The cache coalesces the polls
  // every tab makes into one live-sessions read, and answers short while nothing is claimed so a
  // claim that lands a moment later is seen on the next fast poll instead of a full TTL later.
  const claims = createClaimCache({
    async listLiveTabIds() {
      const client = new ClawApiClient(await resolveBrowserOSServerBaseUrl(), {
        fetch,
      })
      const list = await client.listSessions({ status: SessionStatus.Live })
      const ids = new Set<number>()
      for (const session of list.items) {
        for (const tab of session.live?.browserTabs ?? [])
          ids.add(tab.browserTabId)
      }
      return ids
    },
  })

  chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
    const claimMessage = message as { type?: unknown }
    if (claimMessage.type !== 'recorder-claim-poll') return false
    const tabId = sender.tab?.id
    if (typeof tabId !== 'number') {
      sendResponse({ claimed: false })
      return false
    }
    void claims
      .isClaimed(tabId)
      .then((claimed) => sendResponse({ claimed }))
      .catch(() => sendResponse({ claimed: false }))
    return true
  })

  // Answers the in-page takeover bar: whether the sender's tab is the one a
  // parked agent is blocked on, and relays the human's Hand back.
  // Help alerts ride on every live-sessions read the takeover bar makes, and
  // look on their own when no page is polling.
  let attention: Attention | null = null
  const takeover = createTakeoverBridge({
    resolveServerBaseUrl: resolveBrowserOSServerBaseUrl,
    onLiveSessions: (sessions) => attention?.sync(sessions),
  })
  attention = registerAttention({
    resolveServerBaseUrl: resolveBrowserOSServerBaseUrl,
    liveSessions: takeover.liveSessions,
  })
  chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
    const takeoverMessage = message as { type?: unknown }
    if (takeoverMessage.type === 'takeover-poll') {
      const tabId = sender.tab?.id
      if (typeof tabId !== 'number') {
        sendResponse({ active: false })
        return false
      }
      void takeover
        .pollForTab(tabId)
        .then(sendResponse)
        .catch(() => sendResponse({ active: false }))
      return true
    }
    if (takeoverMessage.type === 'takeover-resolve') {
      const { sessionId, note } = message as TakeoverResolveMessage
      void takeover
        .resolve(sessionId, note)
        .then(() => sendResponse({ ok: true }))
        .catch(() => sendResponse({ ok: false }))
      return true
    }
    return false
  })

  chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
    const recorderMessage = message as {
      type?: unknown
      ndjson?: unknown
      hasGap?: unknown
    }
    const tabId = sender.tab?.id
    const documentId = sender.documentId
    if (
      recorderMessage.type !== 'recorder-events' ||
      typeof recorderMessage.ndjson !== 'string' ||
      typeof recorderMessage.hasGap !== 'boolean' ||
      typeof tabId !== 'number' ||
      typeof documentId !== 'string'
    ) {
      return false
    }
    void relay
      .post(tabId, documentId, recorderMessage.ndjson, recorderMessage.hasGap)
      .then(() => sendResponse({ persisted: true }))
      .catch(() => sendResponse({ persisted: false }))
    return true
  })
})
