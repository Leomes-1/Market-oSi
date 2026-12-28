'use client'

import { createContext, useContext } from 'react'
import { Role } from '@/lib/roles'

/** The signed-in person, as recorded on the sales they make. */
export interface RoleUser {
  userId: string
  email: string
}

interface RoleContextValue {
  role: Role | null
  user: RoleUser | null
}

const RoleContext = createContext<RoleContextValue>({ role: null, user: null })

export function RoleProvider({
  role,
  user,
  children,
}: {
  role: Role | null
  user: RoleUser | null
  children: React.ReactNode
}) {
  return <RoleContext.Provider value={{ role, user }}>{children}</RoleContext.Provider>
}

export function useRole() {
  return useContext(RoleContext)
}
