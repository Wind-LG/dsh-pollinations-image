/**
 * Resolve `sharp` from the plugin's own tree or from an installed DSH profile.
 * The plugin has no declared runtime deps so it can be dropped in as a local
 * `file:` package; DSH desktop/web profiles already ship sharp.
 */
import { createRequire } from 'node:module'
import { existsSync, readdirSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'

let cached

export async function loadSharp() {
  if (cached) return cached
  try {
    const m = await import('sharp')
    cached = m.default ?? m
    return cached
  } catch (primaryError) {
    const profilesRoot = join(process.env.DSH_HOME || join(homedir(), '.dsh'), 'profiles')
    const candidates = []
    if (existsSync(profilesRoot)) {
      for (const entry of readdirSync(profilesRoot)) {
        candidates.push(join(profilesRoot, entry, 'package.json'))
      }
    }
    for (const manifest of candidates) {
      if (!existsSync(manifest) || !existsSync(join(manifest, '..', 'node_modules', 'sharp'))) continue
      try {
        cached = createRequire(manifest)('sharp')
        return cached
      } catch {
        // try next profile
      }
    }
    throw new Error('dsh-pollinations-image: 需要 sharp（DSH profile 自带），无法加载: ' + primaryError.message)
  }
}
