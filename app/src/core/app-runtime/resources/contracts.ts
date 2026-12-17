export interface ApplicationPackage {
  appId: string
  releaseId: string
  entryUrl: string
  digest: string
}
export interface ResourceProgress { completed: number, total: number, bytes: number }
export interface ResourceLocation { bundle?: Map<string, Blob>, entryUrl: string, origin: string, source: 'local' | 'network' | 'development' }
export interface PackageInspection {
  state: 'ready' | 'missing' | 'damaged' | 'unsupported'
  bytes?: number
  localRepair?: boolean
  bundled?: boolean
  redundant?: number
}
export interface ResourceAdapter {
  inspect?(pkg: ApplicationPackage, trim?: boolean): Promise<PackageInspection>
  readonly localLaunch?: boolean
  prepare(pkg: ApplicationPackage, progress?: (value: ResourceProgress) => void, repair?: boolean): Promise<'ready' | 'unsupported'>
  open(pkg: ApplicationPackage, source?: 'local' | 'network'): Promise<ResourceLocation>
  remove(pkg: ApplicationPackage): Promise<void>
}
export interface ResourceJournal {
  prepared: ApplicationPackage[]
  healthy: Record<string, { current: ApplicationPackage, previous?: ApplicationPackage }>
  quarantined: string[]
}
export interface JournalStorage { read(): ResourceJournal | undefined, write(value: ResourceJournal): void }
