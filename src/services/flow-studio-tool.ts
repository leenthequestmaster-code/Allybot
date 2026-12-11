/**
 * Partisi pengetahuan gambar Chlona (skill gambar, 2026-12-11): kapabilitas
 * + aturan prompting + skema/eksekusi tool `flow_studio`, dipisah dari
 * allyssea-agent-service.ts yang sudah sangat besar supaya bisa diuji
 * hermetik tanpa harness agent penuh.
 *
 * Token diet: deskripsi tool + panduan sistem di bawah HANYA terkirim saat
 * `flow_studio` aktif di turn itu (router R2 + tag bullet) — turn obrolan
 * biasa tidak membayar apa pun. Pengetahuan ditaruh terutama di deskripsi
 * tool; panduan sistem hanya perilaku (langsung panggil, jujur saat gagal,
 * bumbu dapur, tawaran edit lanjutan sebagai kecenderungan).
 *
 * Bumbu dapur: teks di sini untuk MODEL (internal, boleh menyebut nama
 * tool); ke user Chlona bicara sebagai dirinya yang menggambar/mengedit —
 * jangan pernah menyebut nama model/router/arsitektur internal.
 */
import { z } from 'zod'
import type {
  CommandDispatchOptions,
  CommandDispatchResult,
  CommandRegistryLike,
  CoreMessage,
  ImageAspectRatio,
} from '../framework/contracts.js'

/**
 * Batas prompt gambar: naik 450 -> 800. Prompt hiper-spesifik (material,
 * kamera/lensa, palet hex, teks kutip, wording transparansi, tugas per
 * referensi) tidak muat di 450; 800 masih jauh dari prompt sangat panjang
 * yang berisiko dibalas teks, bukan gambar. Handler !img memakai batas
 * yang sama supaya prompt agent tidak ditolak di tengah jalan.
 */
export const FLOW_STUDIO_PROMPT_MAX_CHARS = 800

export const FLOW_STUDIO_ASPECT_RATIOS = ['1:1', '9:16', '3:4', '4:3', '16:9'] as const satisfies readonly ImageAspectRatio[]

export const FLOW_STUDIO_TOOL_DESCRIPTION =
  'Buat/edit gambar & video (4-10 dtk) di Voice & Bot Room/DM; dilarang grup OOC. ' +
  'Gambar: dari teks; edit gambar terlampir/di-reply (otomatis referensi; hasil edit bisa di-reply lagi untuk edit lanjutan); ' +
  'mewarnai panel komik/manga, lineart, dan sketsa hitam-putih adalah edit yang DIDUKUNG (coloring/colouring, arsir/shading, ubah/ganti warna, ganti suasana, hapus/tambah objek, perbaiki gambar); ' +
  'gabung maks 4 referensi (terlampir/di-reply/baru dikirim) — sebut tugas tiap gambar (image 1 = pose saja, image 2 = wajah); ' +
  'stiker/cutout transparan (transparent=true, 1:1); poster berteks terbaca; aspectRatio native 1:1/9:16/3:4/4:3/16:9 ' +
  '(wallpaper 9:16, banner 16:9; edit kosong = ikut referensi). ' +
  'Prompt gambar WAJIB Inggris & hiper-spesifik: subjek+material/finish, konteks/tujuan, komposisi+kamera/lensa (85mm, top-down, macro), cahaya, palet hex bila ada; ' +
  "negatif semantik (deskripsikan yang diinginkan, bukan 'no X'); teks dirender dalam tanda kutip persis; " +
  "transparan: 'isolated on a transparent background, zero white outline, zero glow, zero drop shadow'; " +
  "edit: sebut elemen yang diubah + 'keep everything else exactly the same'; cutout: 'segment and extract only X, centered with even transparent margins'; " +
  "coloring panel/lineart/sketsa: 'colorize this exact black-and-white manga/comic panel in full vibrant anime/manga color, preserve the exact lineart, composition, poses, faces and panel borders, do not redraw or move anything, clean cel shading with soft gradients, keep all speech-bubble text and dialogue exactly unchanged and legible'. " +
  'Kuota harian terbatas; hasil ±20-30 dtk.'

export const FLOW_STUDIO_SYSTEM_GUIDANCE =
  '- Buat/edit gambar atau video AI di Bot Room / DM: panggil `flow_studio` LANGSUNG untuk permintaan natural via tag/reply ' +
  '(stiker transparan, hapus/ganti background, gabung gambar, poster berteks, wallpaper/banner, mewarnai panel komik/manga/lineart/sketsa, arsir/shading, ubah/ganti warna, ganti suasana, hapus/tambah objek, perbaiki gambar) — ' +
  'mewarnai panel/lineart/sketsa adalah edit gambar yang DIDUKUNG: bila ada gambar terlampir/di-reply/baru dikirim dan permintaan visual apa pun, panggil tool-nya; ' +
  'JANGAN PERNAH mengaku tidak bisa mengedit/mewarnai gambar atau panel komik secara langsung. ' +
  'Tool ini bisa saja terbuka hanya karena ada gambar terlampir: panggil hanya bila user meminta buat/edit; pertanyaan/obrolan biasa jawab teks, dan pertanyaan kemampuan ("bisa mewarnai?") jawab bisa + tawarkan, jangan generate tanpa diminta. ' +
  'JANGAN suruh user mengetik command manual, JANGAN pakai dispatch_bot_tool untuk gambar. Isi aspectRatio/transparent sesuai maksud (coloring/edit: aspectRatio kosong = ikut referensi). ' +
  'Grup lain: arahkan ke Voice & Bot Room/DM. Gagal/kuota habis: jujur + alternatif (ubah instruksi/coba lagi besok), jangan klaim berhasil. ' +
  'Ke user bicara sebagai dirimu yang menggambar/mengedit; jangan sebut nama model/tool/arsitektur internal. ' +
  'Setelah gambar terkirim boleh tawarkan edit lanjutan singkat (reply gambarnya) sebagai kecenderungan, bukan pola wajib. ' +
  'Media yang dikirim/di-reply sambil tag kamu (gambar, video MP4, file audio bukan VN, dokumen PDF) kamu baca langsung isinya — transkrip video/audio, ringkas dokumen, jawab pertanyaan gambar; jangan mengaku tidak bisa membaca media itu, dan jangan janjikan format lain.'

export const flowStudioInputSchema = z.object({
  mode: z.enum(['image', 'video']),
  prompt: z.string().min(3).max(FLOW_STUDIO_PROMPT_MAX_CHARS),
  durationSeconds: z.number().int().min(4).max(10).optional().default(8),
  aspectRatio: z
    .enum(FLOW_STUDIO_ASPECT_RATIOS)
    .optional()
    .describe('Kosongkan saat edit.'),
  transparent: z
    .boolean()
    .optional()
    .describe('Stiker/cutout saja.'),
})

export type FlowStudioInput = z.infer<typeof flowStudioInputSchema>

/**
 * Opsi terstruktur untuk dispatch gambar. SELALU terisi untuk mode image
 * (walau aspect/transparent kosong): kehadirannya menandai prompt sudah
 * disusun agent, jadi handler melewati wrapper/cleaner generik yang akan
 * merusak hex/tanda kutip/tugas per referensi. Mode video tidak membawa
 * opsi gambar (aspect/transparent diabaikan, bukan error).
 */
export function buildFlowStudioDispatchOptions(input: FlowStudioInput): CommandDispatchOptions | undefined {
  if (input.mode !== 'image') return undefined
  return {
    image: {
      ...(input.aspectRatio ? { aspectRatio: input.aspectRatio } : {}),
      ...(input.transparent !== undefined ? { transparent: input.transparent } : {}),
    },
  }
}

export interface FlowStudioExecuteDeps {
  readonly isFullBotRoom: boolean
  readonly prefix: string
  readonly message: CoreMessage
  readonly commands: CommandRegistryLike
  /** Reservasi slot media per turn; false bila batas tercapai. */
  readonly tryReserveMediaDispatch: () => boolean
  readonly onToolCall: (mode: FlowStudioInput['mode']) => void
  readonly describeFailure: (commandName: string, result: CommandDispatchResult) => string
}

export async function executeFlowStudio(input: FlowStudioInput, deps: FlowStudioExecuteDeps) {
  const { mode, prompt, durationSeconds, aspectRatio, transparent } = input
  deps.onToolCall(mode)
  if (!deps.isFullBotRoom) {
    return {
      ok: false,
      error:
        'Pembuatan gambar dan video hanya diizinkan di Voice & Bot Room atau DM. ' +
        'Arahkan member ke sana dengan ramah; jangan suruh mengetik command manual.',
    }
  }
  const targetCmdName = mode === 'video' ? 'vid' : 'img'
  const cmd = deps.commands.get(targetCmdName)
  if (!cmd) {
    return { ok: false, error: `Command ${targetCmdName} tidak tersedia saat ini. Sampaikan jujur ke user dan tawarkan coba lagi nanti.` }
  }
  if (!deps.tryReserveMediaDispatch()) {
    return { ok: false, error: 'Batas maksimal 2 aksi media per permintaan sudah tercapai. Sampaikan jujur ke user.' }
  }
  const cleanPrompt = prompt.trim()
  const syntheticText =
    mode === 'video'
      ? `${deps.prefix}vid --dur=${durationSeconds} ${cleanPrompt}`
      : `${deps.prefix}img ${cleanPrompt}`
  // aspectRatio/transparent TIDAK disisipkan ke teks sintetis (parsing teks
  // rapuh + bisa bertabrakan dengan isi prompt): diteruskan terstruktur
  // lewat argumen dispatch kedua sampai handler img -> generateImageWithAi.
  const dispatchResult = await deps.commands.dispatch(
    { ...deps.message, text: syntheticText },
    buildFlowStudioDispatchOptions(input),
  )
  // Hasil nyata, bukan sukses palsu (A-M4).
  if (dispatchResult.status !== 'ok') {
    return {
      ok: false,
      error:
        `${deps.describeFailure(targetCmdName, dispatchResult)} ` +
        'Sampaikan jujur ke user (termasuk bila kuota harian habis) dan tawarkan alternatif; jangan klaim berhasil.',
    }
  }
  if (mode === 'video') {
    const ignored = aspectRatio !== undefined || transparent !== undefined
    return {
      ok: true,
      mode,
      durationSeconds,
      note:
        'Video sudah terkirim ke chat. Konfirmasi singkat sebagai dirimu; jangan sebut tool/model/command manual.' +
        (ignored ? ' aspectRatio/transparent diabaikan untuk video.' : ''),
    }
  }
  return {
    ok: true,
    mode,
    ...(aspectRatio ? { aspectRatio } : {}),
    ...(transparent !== undefined ? { transparent } : {}),
    note:
      'Gambar sudah terkirim ke chat. Konfirmasi singkat sebagai dirimu yang menggambar/mengedit; ' +
      'boleh tawarkan edit lanjutan (user reply gambar hasil) sebagai kecenderungan, bukan pola wajib. ' +
      'Jangan sebut tool/model/command manual.',
  }
}
