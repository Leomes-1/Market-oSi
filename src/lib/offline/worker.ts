type Message = { type: 'save-pos'; user: string } | { type: 'clear-pos' }

/**
 * Registers the service worker (public/sw.js) and sends it one message.
 * Resolves when it is done, or when there is no worker to ask. Production
 * builds only: `next dev` serves files that change under the same name.
 */
export async function tellWorker(message: Message): Promise<void> {
  if (process.env.NODE_ENV !== 'production' || !('serviceWorker' in navigator)) return
  try {
    await navigator.serviceWorker.register('/sw.js', { updateViaCache: 'none' })
    const { active } = await navigator.serviceWorker.ready
    if (!active) return
    await new Promise<void>((resolve) => {
      const { port1, port2 } = new MessageChannel()
      port1.onmessage = () => resolve()
      setTimeout(resolve, 5_000)
      active.postMessage(message, [port2])
    })
  } catch {
    // Offline, or blocked by the browser: the saved copy, if any, stays.
  }
}
