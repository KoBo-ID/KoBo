export function isAffiliatedCampus(campus: { id: string; parentId: string | null } | null, affiliated: ReadonlySet<string>): boolean {
  if (!campus) return false
  return affiliated.has(campus.id) || (campus.parentId !== null && affiliated.has(campus.parentId))
}
