import { createContext, useContext } from 'react'

export type ClientMetadata = { id: number; logoDataUrl?: string; activeEmployeeCount?: number }
export type ClientMetadataMap = ReadonlyMap<number, ClientMetadata>
export const emptyClientMetadata: ClientMetadataMap = new Map()
export const ClientMetadataContext = createContext<ClientMetadataMap>(emptyClientMetadata)
export const useClientMetadata = () => useContext(ClientMetadataContext)

/** Presentation only: module flags and explicit local values keep precedence. */
export function enrichClientChoice<T extends { value: string | number; kind?: string; clientId?: number; count?: number; logoDataUrl?: string }>(choice: T, directory: ClientMetadataMap): T {
  if (choice.kind !== 'client' && !choice.clientId) return choice
  const id = choice.clientId ?? Number(choice.value), metadata = directory.get(id)
  if (!metadata) return choice
  return { ...choice, ...(choice.count == null && metadata.activeEmployeeCount != null ? { count: metadata.activeEmployeeCount } : {}), ...(choice.logoDataUrl == null && metadata.logoDataUrl != null ? { logoDataUrl: metadata.logoDataUrl } : {}) }
}
