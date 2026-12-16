/** Why a linked provider shows "Deprecated", in the badge's tooltip and its screen-reader text */
export function deprecatedReason(displayName: string): string {
  return `This server no longer offers ${displayName}, so you can't sign in with ${displayName} any more. Unlinking takes the provider off this list.`
}
