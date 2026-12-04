import type { BackendInvocation } from '@t-box/app-contracts'
import type { CreativeServices } from '@t-box/server-foundation/creative-services'
import type { ConfigurationService } from '../admin/service.js'
import type { PlatformService } from '../platform/service.js'
import { randomUUID } from 'node:crypto'
import sharp from 'sharp'
import { DatabaseChatProvider } from '../admin/runtime.js'
import { applicationActor } from '../application-platform/actor-context.js'
import { publicRunError } from '../chat/errors.js'
import { ErrorCode } from '../error-codes.js'
import { ApplicationFiles } from '../resources/application-files.js'
import { downloadImage } from '../resources/image-output.js'

/** Creates a narrow capability port bound to the authenticated invocation, never browser-supplied identity. */
export function creativeServices(platform: Pick<PlatformService, 'applications' | 'resources' | 'billing' | 'providerConcurrency' | 'images'>, configuration: ConfigurationService | undefined, appId: string, r: BackendInvocation): CreativeServices {
  const actor = applicationActor.getStore()
  if (!actor || r.appId !== appId || platform.applications.subject(actor.user.id, appId) !== r.subject) {
    throw ErrorCode.AUTH_REQUIRED()
  }
  if (!configuration) {
    throw ErrorCode.AI_NOT_CONFIGURED()
  }
  const files = new ApplicationFiles(platform.applications, platform.resources)
  return {
    async text(input, signal) {
      const model = await new DatabaseChatProvider(configuration, platform.billing, platform.providerConcurrency).forRun({ supportsVision: input.supportsVision })
      let output = ''
      await model.next({ history: [{ role: 'user', content: input.content }], instructions: input.instructions, tools: [], signal, onDelta: (value) => {
        output += value
      }, localDate: new Date().toISOString().slice(0, 10), execution: { operationId: randomUUID(), userId: actor.user.id, agentId: r.appId, purpose: 'response' } })
      return output
    },
    original: (id) => files.read(actor, r.appId, id),
    readAuthorized: async (id, authorize) => (await platform.resources.readForApplication(id, authorize)).bytes,
    download: downloadImage,
    async normalize(bytes, size, format) {
      const image = sharp(bytes, { limitInputPixels: 40_000_000 }).rotate().resize({ width: size, height: size, fit: 'inside', withoutEnlargement: true })
      return format === 'png' ? image.png().toBuffer() : image.webp({ quality: 80 }).toBuffer()
    },
    upload: (name, bytes) => files.upload(actor, r.appId, name, bytes),
    async image(prompt, resourceIds, signal) {
      const result = await platform.images.forRun(actor, signal)({ prompt, resourceIds, tier: '1k' }, true)
      const id = result.resources[0]!.id
      await files.grantCreatedResource(actor, r.appId, r.generation, id)
      return id
    },
    failure: (error) => ErrorCode.INTERNAL_CREATIVE_OUTPUT_FAILED(publicRunError(error).message),
    invalid: (message) => ErrorCode.INTERNAL_CREATIVE_OUTPUT_FAILED(message),
    imageRequired: () => ErrorCode.IMAGE_REQUIRED(),
  }
}
