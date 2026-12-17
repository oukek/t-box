import { resourceStorageSettings } from '../config.js'
import { ossResourceBackend, OssResourceStorage } from './oss.js'
import { LocalResourceStorage, ResourceStorageRegistry } from './storage.js'

export function runtimeResourceStorage(root: string) {
  const options = resourceStorageSettings()
  const local = { id: 'local', storage: new LocalResourceStorage(root) }
  if (!options) {
    const restricted = { id: 'private-local', storage: local.storage }
    return new ResourceStorageRegistry('local', [local, restricted], restricted.id)
  }
  const id = ossResourceBackend(options)
  const remote = { id, storage: new OssResourceStorage(options) }
  const restricted = { id: `private-${id}`, storage: new OssResourceStorage({ ...options, private: true }) }
  return new ResourceStorageRegistry(id, process.env.NODE_ENV === 'production' ? [remote, restricted] : [local, remote, restricted], restricted.id)
}
