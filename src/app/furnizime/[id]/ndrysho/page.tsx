'use client'

import { useCallback, useEffect, useState } from 'react'
import { useRole } from '@/contexts/RoleContext'
import AccessDenied from '@/components/AccessDenied'
import ErrorState from '@/components/ui/ErrorState'
import SupplyEditForm, { type SupplyToEdit } from '@/components/furnizime/SupplyEditForm'

/** "Edito furnizimin" (admin only): only the supply's own lines, like "Edito Faturën". */
export default function NdryshoFurnizimPage({ params }: { params: { id: string } }) {
  const { role } = useRole()
  const [supply, setSupply] = useState<SupplyToEdit | null>(null)
  const [error, setError] = useState<string | null>(null)

  const load = useCallback(async () => {
    setError(null)
    try {
      const res = await fetch(`/api/supplies/${encodeURIComponent(params.id)}`, { cache: 'no-store' })
      if (res.status === 401) {
        window.location.href = '/login'
        return
      }
      const body = await res.json().catch(() => ({}))
      if (!res.ok) {
        setError(body.error || 'Furnizimi nuk u ngarkua')
        return
      }
      setSupply(body as SupplyToEdit)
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
  return <SupplyEditForm key={supply.id} supply={supply} />
}
