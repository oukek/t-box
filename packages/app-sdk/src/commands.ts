import type { ApplicationCommand, CommandConflict } from '@t-box/app-contracts'
import type { AppTransport } from './index.js'
import { createApplicationRequestId } from '@t-box/app-contracts'

export interface Command extends ApplicationCommand {
  run(): void | Promise<void>
}

export function createCommands(call: AppTransport['call']) {
  const groups = new Map<string, Command[]>()
  return {
    async register(commands: readonly Command[]) {
      const registrationId = createApplicationRequestId()
      const group = commands.map(({ id, title, shortcut, run }) => ({ id, title, shortcut, run }))
      groups.set(registrationId, group)
      try {
        const conflicts = await call<CommandConflict[]>('commands.register', {
          registrationId,
          commands: group.map(({ id, title, shortcut }) => ({ id, title, shortcut })),
        })
        for (const conflict of conflicts) {
          const item = group.find((row) => row.id === conflict.id)
          if (item) {
            delete item.shortcut
          }
        }
        return {
          conflicts,
          async dispose() {
            if (groups.delete(registrationId)) {
              await call('commands.unregister', { registrationId })
            }
          },
        }
      } catch (error) {
        groups.delete(registrationId)
        throw error
      }
    },
    shortcut(shortcut: string) {
      if (shortcut !== 'Mod+K' && !Array.from(groups.values()).some((group) => group.some((item) => item.shortcut === shortcut))) {
        return false
      }
      void call('commands.shortcut', { shortcut }).catch(() => {})
      return true
    },
    run(data: unknown) {
      const { registrationId, id } = data as { registrationId: string, id: string }
      const command = groups.get(registrationId)?.find((row) => row.id === id)
      if (command) {
        void Promise.resolve(command.run()).catch((error) => console.error('Application command failed', error))
      }
    },
    clear: () => groups.clear(),
  }
}
