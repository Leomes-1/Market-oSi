'use client'

import { useEffect } from 'react'
import { usePathname } from 'next/navigation'
import { useRole } from '@/contexts/RoleContext'
import { getCatalog, setLoginExpiredHandler } from '@/lib/catalog'
import { startConnection } from '@/lib/offline/connection'
import { markNeedsLogin, resumeQueue, startQueue } from '@/lib/offline/queue'
import { tellWorker } from '@/lib/offline/worker'

/** Runs the offline machinery for the signed-in user; renders nothing. */
export default function OfflineRuntime() {
  const { role, user } = useRole()
  const pathname = usePathname()
  const userId = user?.userId
  const canSell = role === 'admin' || role === 'cashier'

  // On the POS an expired login must not throw the cart away.
  useEffect(() => {
    setLoginExpiredHandler(() => {
      if (pathname === '/shitjet') markNeedsLogin()
      else window.location.href = '/login'
    })
  }, [pathname])

  useEffect(() => {
    if (!userId || !role) return
    startConnection()
    startQueue()
    void resumeQueue()
    if (canSell) {
      // From any page, so the till works offline even if the POS itself
      // wasn't opened on this device today.
      void tellWorker({ type: 'save-pos', user: `${userId}:${role}` })
      void getCatalog()
    } else {
      void tellWorker({ type: 'clear-pos' })
    }
  }, [userId, role, canSell])

  return null
}
