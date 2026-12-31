import type { InstalledModule, Requirement } from './types';

export const REQUIREMENTS: readonly Requirement[] = ['node', 'git', 'dotnet', 'python'];

/**
 * What published modules need, for versions whose manifest does not say so ("needs"). Optional
 * programs (Python for Artboard's image tools) are included: the user can always say "Not now".
 */
const KNOWN_NEEDS: Record<string, Requirement[]> = {
  git: ['git'],
  crew: ['git'],
  autopilot: ['git'],
  roslyn: ['dotnet', 'git'],
  artboard: ['python'],
};

/** Programs a module needs on this computer. */
export function moduleNeeds(mod: Pick<InstalledModule, 'id' | 'manifest'>): Requirement[] {
  return mod.manifest.needs ?? KNOWN_NEEDS[mod.id] ?? [];
}
