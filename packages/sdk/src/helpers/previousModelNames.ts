import { easName } from '@seedprotocol/eas'

/**
 * A model's earlier names (ADR 0043): every name in `lists`, without those that are the same name
 * on EAS as `modelName` or as one already listed.
 */
export function mergePreviousNames(
  modelName: string,
  ...lists: Array<readonly string[] | null | undefined>
): string[] {
  const seen = new Set([easName(modelName)])
  const names: string[] = []
  for (const name of lists.flatMap((list) => list ?? [])) {
    const onEas = easName(name)
    if (seen.has(onEas)) continue
    seen.add(onEas)
    names.push(name)
  }
  return names
}

/** True when `names` has a name that is `name` on EAS. */
export const includesModelName = (names: readonly string[] | null | undefined, name: string): boolean =>
  !!names?.some((candidate) => easName(candidate) === easName(name))
