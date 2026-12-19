export const REGISTER_KIND: 'semalume.register'
export const REGISTRY_KIND: 'semalume.registry'
export const SUPPORTED_SCHEMA_MAJOR: '1'

export class RegisterError extends Error {
  name: string
  constructor(message: string)
}

export function validateRegister(value: unknown): any
export function resolveLocation(location: string, baseUrl?: string | null): string
export function sourceSpecFor(register: any, sourceName: string): any
export function sectionForKind(kind: string): string
export function resolveBinding(
  register: any,
  kind: string,
  key: string,
): { kind: string; key: string; id: string; version: string | null; sourceName: string | null; sourceSpec: any }
export function resolveSource(
  register: any,
  binding: { sourceName?: string | null; sourceSpec?: any },
  registerUrl: string,
): { kind: 'registry'; indexUrl: string; mirrors: string[] } | { kind: 'bundle'; manifestUrl: string; baseUrl: string | null }
export function resolveDefaultSource(
  register: any,
  registerUrl: string,
): { kind: 'registry'; indexUrl: string; mirrors: string[] } | { kind: 'bundle'; manifestUrl: string; baseUrl: string | null }
export function parseVersion(text: string): [number, number, number] | null
export function compareSemver(left: string, right: string): number
export function versionSatisfies(version: string, constraint: string): boolean
export function selectArtifact(index: any, kind: string, id: string, versionConstraint?: string | null): any
export function latestArtifacts(index: any, kind: string): any[]
export function rebaseUrl(rawUrl: string, origin?: string | null): string
export function sha256Hex(bytes: ArrayBuffer | Uint8Array): Promise<string>
export function verifyDigest(bytes: ArrayBuffer | Uint8Array, expected: string, label?: string): Promise<string>
export function languageFileRefs(
  entry: any,
  origin?: string | null,
): {
  id: string
  version: string
  embedded: string[]
  grammar: { url: string; sha256: string }
  semantics: { url: string; sha256: string }
}
export function themeFileRef(entry: any, origin?: string | null): { id: string; version: string; url: string; sha256: string }
export function vocabularyRef(
  registry: any,
  origin?: string | null,
): { url: string; sha256: string; version: string | null } | null
