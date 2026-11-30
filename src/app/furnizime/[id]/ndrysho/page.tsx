'use client'

import { useCallback, useEffect, useState } from 'react'
import { useRole } from '@/contexts/RoleContext'
import AccessDenied from '@/components/AccessDenied'
import ErrorState from '@/components/ui/ErrorState'
import SupplyForm, { type EditingSupply } from '@/components/furnizime/SupplyForm'

interface SupplyResponse {
  id: number
  furnitorId: number | null
  furnitor: { id: number; emri: string } | null
  data: string
  shenime: string | null
  meTvsh: boolean
  nrFatures: string | null
  items: Array<{ productId: number; sasia: number; cmimiBlerjes: number; cmimiShitjes: number | null }>
}

/** "Ndrysho furnizimin" (admin only): the Shto Furnizim form, prefilled from the supply. */
export default function NdryshoFurnizimPage({ params }: { params: { id: string } }) {
  const { role } = useRole()
  const [supply, setSupply] = useState<EditingSupply | null>(null)
  const [error, setError] = useState<string | null>(null)

  const load = useCallback(async () => {
    setError(null)
    try {
      const res = await fetch(`/api/supplies/${encodeURIComponent(params.id)}`)
      if (res.status === 401) {
        window.location.href = '/login'
        return
      }
      const body = await res.json().catch(() => ({}))
      if (!res.ok) {
        setError(body.error || 'Furnizimi nuk u ngarkua')
        return
      }
      const s = body as SupplyResponse
      setSupply({
        id: s.id,
        furnitorId: s.furnitorId,
        furnitorEmri: s.furnitor?.emri ?? null,
        data: s.data,
        shenime: s.shenime,
        meTvsh: s.meTvsh,
        nrFatures: s.nrFatures,
        items: s.items.map((i) => ({
          productId: i.productId,
          sasia: i.sasia,
          cmimiBlerjes: i.cmimiBlerjes,
          cmimiShitjes: i.cmimiShitjes,
        })),
      })
    } catch {
      setError('Furnizimi nuk u ngarkua')
    }
  }, [params.id])

  useEffect(() => {
    if (role === 'admin') void load()
  }, [role, load])

  if (role !== 'admin') return <AccessDenied />
  if (error) {
    return (
      <div className="p-4 sm:p-6 lg:p-8">
        <ErrorState message={error} onRetry={load} />
      </div>
    )
  }
  if (!supply) return <div className="p-10 text-center text-slate-400 text-sm">Duke ngarkuar...</div>
  return <SupplyForm editing={supply} />
}
