/** Master-backed optional values may be blank, but a selected value must be active. */
export function requisitionDropdownError(value: unknown, options: string[], label: string): string {
  const selected = String(value ?? '').trim()
  if (!selected) return ''
  if (options.some(option => option.trim().toLocaleLowerCase() === selected.toLocaleLowerCase())) return ''
  return options.length
    ? `Select an active ${label.toLowerCase()} for this client, or clear this optional field.`
    : `No active ${label.toLowerCase()} values are available for this client. Clear this optional field to save.`
}
