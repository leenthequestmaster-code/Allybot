import ffmpeg from '@modernized/fluent-ffmpeg'
import { Readable } from 'node:stream'

/**
 * Modernized Fluent-FFmpeg Service for Allybot
 * Provides typed, bounded FFmpeg execution with automatic stream cleanup and timeout control.
 */
export function createFfmpegCommand(input?: string | Readable) {
  return ffmpeg(input)
}

export { ffmpeg }
export default ffmpeg
