import type { CreativeServices } from '@t-box/server-foundation/creative-services'
import type { EntityManager } from 'typeorm'
import type { LedgerServices } from './ai/ports.js'

import type { LedgerService } from './ledgers/service.js'
import type { Principal } from './ledgers/types.js'

export interface LedgerIdentityPort {
  authenticateHash(hash: string, db?: EntityManager): Promise<Principal>
  authenticate(token: string): Promise<Principal>
  limit(key: string, maximum?: number): void
}
export interface LedgerRecognitionPort {
  recordAnalysis?(actor: Principal, operationId: string, analysis: unknown): Promise<void>
  check(actor: Principal): Promise<void>
  normalize(bytes: Buffer): Promise<Buffer>
  upload(actor: Principal, name: string, bytes: Buffer): Promise<{ id: string, name: string, mimeType: string, size: number }>
  imageUrl(actor: Principal, resourceId: string): Promise<string>
  text(actor: Principal, input: Parameters<CreativeServices['text']>[0], operationId: string, signal: AbortSignal, outputTokenBudget?: number): Promise<string>
}

export interface LedgerRuntimeServices extends LedgerServices {
  recognition?: LedgerRecognitionPort
  ledgers: LedgerService
  identity: LedgerIdentityPort
  resources?: {
    writeApplicationAsset(
      id: string,
      bytes: Buffer,
      file: { name: string, mimeType: string },
    ): Promise<{ path: string, storageBackend: string }>
    readApplicationAsset(location: {
      path: string
      storageBackend: string
    }): Promise<Buffer>
    removeApplicationAsset(location: {
      path: string
      storageBackend: string
    }): Promise<void>
    createFile(
      actor: Principal,
      name: string,
      bytes: Buffer,
    ): Promise<{ id: string, name: string, mimeType: string, size: number }>
    create(
      actor: Principal,
      name: string,
      bytes: Buffer,
    ): Promise<{ id: string, name: string, mimeType: string, size: number }>
    get(
      actor: Principal,
      id: string,
    ): Promise<{ id: string, name: string, mimeType: string, size: number }>
    remove(actor: Principal, id: string): Promise<void>
    readForApplication(
      id: string,
      authorize: () => Promise<unknown>,
    ): Promise<{
      resource: { id: string, name: string, mimeType: string, size: number }
      bytes: Buffer
    }>
  }
  applications?: {
    assertActive(userId: string, appId: string): Promise<unknown>
  }
}
