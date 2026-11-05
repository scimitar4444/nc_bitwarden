/** Only an explicitly personal, editable draft may receive a scanned secret. */
export function canCaptureTotp({ item, type, organizationId, collectionIds, headless = false }) {
  if (Number(type) !== 1 || headless || organizationId !== '' || !Array.isArray(collectionIds) || collectionIds.length) return false
  if (!item) return true
  if (typeof item !== 'object' || Array.isArray(item)) return false
  if (item.decryptionFailed || item.edit === false || item.Edit === false
    || item.viewPassword === false || item.ViewPassword === false) return false
  const owners = Object.entries(item).filter(([key]) => key.toLowerCase() === 'organizationid')
  const collections = Object.entries(item).filter(([key]) => key.toLowerCase() === 'collectionids')
  // An unsaved personal-folder placeholder need not contain ownership metadata.
  return ((!item.id && !item.Id) || owners.length > 0)
    && owners.every(([, value]) => value === null || value === '')
    && collections.every(([, value]) => value === null || (Array.isArray(value) && value.length === 0))
}
