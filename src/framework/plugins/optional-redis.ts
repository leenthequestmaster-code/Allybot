import type { RedisService } from '../../redis.js'
import type { CommandContext } from '../contracts.js'

export function getOptionalRedis(commandContext: CommandContext): RedisService | undefined {
  try {
    if (typeof commandContext.services?.has === 'function' && !commandContext.services.has('redis')) {
      return undefined
    }
    return commandContext.services?.get<RedisService>('redis')
  } catch {
    return undefined
  }
}
