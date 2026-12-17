import type { EntityManager } from 'typeorm'
import { CredentialAccount } from './account-entities.js'

// All link changes run under the shared account guard. A grant belongs to the
// Apple identity, so removing one of several accounts must not revoke it.
export async function releaseAppleGrant(db: EntityManager, credentialId: string) {
  if (!await db.getRepository(CredentialAccount).existsBy({ credentialId })) {
    await db.createQueryBuilder().update('apple_credential_grants').set({ revoke_after: () => 'UTC_TIMESTAMP(3)' }).where({ credential_id: credentialId }).execute()
  }
}

export async function retainAppleGrant(db: EntityManager, credentialId: string) {
  await db.createQueryBuilder().update('apple_credential_grants').set({ revoke_after: null }).where({ credential_id: credentialId }).execute()
}
