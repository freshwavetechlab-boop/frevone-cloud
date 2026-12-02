import { createContext, useContext, useEffect, useState, type ReactNode } from 'react'
import { getPublicClientBrand } from '../services/settingsService'

type TenantBrand = { name: string; logoDataUrl: string }
const TenantBrandContext = createContext<TenantBrand | null>(null)
export const useTenantBrand = () => useContext(TenantBrandContext)

export default function TenantBrandProvider({ children }: { children: ReactNode }) {
  const [brand, setBrand] = useState<TenantBrand | null>(null)
  useEffect(() => {
    let active = true
    void getPublicClientBrand().then(value => { if (active) setBrand(value) })
    return () => { active = false }
  }, [])
  return <TenantBrandContext.Provider value={brand}>{children}</TenantBrandContext.Provider>
}
