'use client'

import { useSyncExternalStore } from 'react'
import toast from 'react-hot-toast'

/**
 * Can the server be reached? `navigator.onLine` alone can't tell (a router
 * with no internet still counts as online), so a request that fails or gets no
 * answer marks the device offline too, and it stays offline until /api/ping
 * answers. That way only the first sale of an outage waits for the timeout.
 */

const PING_EVERY_MS = 10_000
const PING_TIMEOUT_MS = 4_000

let offline = false
let started = false
let timer: ReturnType<typeof setTimeout> | null = null
const listeners = new Set<() => void>()

/** fetch that gives up after `ms`; rejects like any network failure. */
export async function fetchWithin(ms: number, url: string, init: RequestInit = {}): Promise<Response> {
  const controller = new AbortController()
  const t = setTimeout(() => controller.abort(), ms)
  try {
    return await fetch(url, { ...init, signal: controller.signal })
  } finally {
    clearTimeout(t)
  }
}

export function isOffline(): boolean {
  return offline
}

export function markOffline() {
  schedulePing()
  if (offline) return
  offline = true
  listeners.forEach((l) => l())
}

export function markOnline() {
  if (timer) clearTimeout(timer)
  timer = null
  if (!offline) return
  offline = false
  listeners.forEach((l) => l())
}

/** Asks the server now. Any answer below 500 means it is there. */
export async function checkConnection(): Promise<boolean> {
  try {
    const res = await fetchWithin(PING_TIMEOUT_MS, '/api/ping', { cache: 'no-store' })
    if (res.status < 500) {
      markOnline()
      return true
    }
  } catch {
    // No answer.
  }
  markOffline()
  return false
}

function schedulePing() {
  if (timer) return
  timer = setTimeout(() => {
    timer = null
    void checkConnection()
  }, PING_EVERY_MS)
}

/** Starts listening; called once from the app's layout. */
export function startConnection() {
  if (started) return
  started = true
  window.addEventListener('offline', markOffline)
  window.addEventListener('online', () => void checkConnection())
  if (!navigator.onLine) markOffline()
}

export function subscribeConnection(l: () => void) {
  listeners.add(l)
  return () => {
    listeners.delete(l)
  }
}

export function useOffline(): boolean {
  return useSyncExternalStore(subscribeConnection, isOffline, () => false)
}

/**
 * Guard for anything that must not run offline (editing, deleting, supplies,
 * personal use). Says why and returns false when there is no connection.
 */
export function requireOnline(what: string): boolean {
  if (!offline) return true
  toast.error(`${what}: kërkon internet. Provo përsëri kur të kthehet lidhja.`, { id: 'kerkon-internet' })
  return false
}
