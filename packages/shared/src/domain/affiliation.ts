type AffiliationCandidate = { id: string; parentId: string | null } | null

export function isAffiliatedCampus(
  campus: AffiliationCandidate,
  affiliated: ReadonlySet<string>,
): boolean {
  if (!campus) {
    return false
  }
  return affiliated.has(campus.id) || (campus.parentId !== null && affiliated.has(campus.parentId))
}
