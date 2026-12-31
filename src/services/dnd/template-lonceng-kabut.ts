import type { DndTemplateDefinition } from './types.js'

export const LONCENG_KABUT_TEMPLATE_ID = 'lonceng_kabut' as const
export const LONCENG_KABUT_TEMPLATE_VERSION = '0.3.2'
export const LONCENG_KABUT_RULES_VERSION = '0.3.2'

export const LONCENG_KABUT_TEMPLATE: DndTemplateDefinition = {
  templateId: LONCENG_KABUT_TEMPLATE_ID,
  templateVersion: LONCENG_KABUT_TEMPLATE_VERSION,
  rulesVersion: LONCENG_KABUT_RULES_VERSION,
  title: 'Lonceng Kabut',
  maxPlayers: 3,
  roles: {
    penjaga: {
      id: 'penjaga',
      defaultName: 'Penjaga',
      defaultDescription: 'Kuat dan tangguh; mampu melindungi kawan atau membantu uji Kuat.',
      initialHp: 12,
      kuat: 2,
      gesit: 0,
      akal: 0,
      abilityId: 'lindungi',
      abilityLabel: 'Lindungi',
      abilitySummary: 'Perisai 3 poin kehilangan HP berikutnya untuk diri/teman, ATAU +2 satu uji Kuat menyelamatkan orang/barang.',
    },
    pengintai: {
      id: 'pengintai',
      defaultName: 'Pengintai',
      defaultDescription: 'Cepat dan jeli; mampu membaca jalur serta membantu uji gerak.',
      initialHp: 10,
      kuat: 0,
      gesit: 2,
      akal: 0,
      abilityId: 'intai',
      abilityLabel: 'Intai',
      abilitySummary: 'Ungkap satu petunjuk jalur/bahaya relevan dan beri +2 pada satu uji gerak terkait, termasuk kabur.',
    },
    cendekiawan: {
      id: 'cendekiawan',
      defaultName: 'Cendekiawan',
      defaultDescription: 'Tajam bernalar; mampu menelaah benda atau tokoh untuk menemukan celah.',
      initialHp: 8,
      kuat: 0,
      gesit: 0,
      akal: 2,
      abilityId: 'telaah',
      abilityLabel: 'Telaah',
      abilitySummary: 'Ungkap satu petunjuk keaslian/motif/kelemahan dan beri +2 pada satu uji atau serangan terkait.',
    },
  },
  worldSecrets: {
    capAsli: 'cap asli bergambar dua ikan',
    capPalsu: 'cap palsu bergambar satu ikan',
    saksiRahasia: 'Tabib Mira pernah melihat pergantian cap',
    lokasiPiagam: 'piagam bebas upeti tersimpan di menara',
  },
  openings: {
    jembatan:
      'Kabut menutup ujung jembatan. Dua penjaga menahan gerobak obat yang terbenam di lumpur. Seorang ibu mengangkat botol ke arah lentera. "Anak saya butuh ini sebelum pagi." Di bawah pos sebuah perahu menggesek tiang. "Bayar upeti, baru boleh lewat!" Uang kalian tidak cukup.',
    pos:
      'Banu dan Tirsa mengangkat tombak jaga di depan pos jembatan. Pertarungan dimulai — 0 HP berarti lawan menyerah.',
    sel:
      'Rombongan terbangun di sel kayu bawah pos dengan 1 HP. Nelayan tua berjaga di balik terali.',
    alun_alun:
      'Di alun-alun, Ragas mengangkat surat bercap satu ikan. "Atas nama desa, besok upeti kita lipatgandakan." Penjaga menara meraih tali lonceng. Saat matahari muncul, rapat dimulai. Kalian butuh bukti dan saksi. Siapa yang akan melindungi warga setelah rapat?',
    rapat:
      'Lonceng fajar berbunyi. Rapat warga dimulai — semua persiapan ditutup. Setiap pemain hadir punya satu kesempatan bicara.',
    epilog:
      'Kabut mulai terangkat di atas jembatan dan alun-alun. Saat kabut terangkat, apa yang kamu lakukan?',
  },
  clues: {
    arus_dan_tong: {
      id: 'arus_dan_tong',
      publicSummary: 'Arus di bawah pos cukup tenang dan dua tong kosong masih terikat di dermaga.',
      appliesTo: ['menyelinap'],
    },
    jalan_mundur_pos: {
      id: 'jalan_mundur_pos',
      publicSummary: 'Terdapat celah di belakang pos yang memudahkan jalan mundur.',
      appliesTo: ['kabur'],
    },
    kait_sel: {
      id: 'kait_sel',
      publicSummary: 'Kait besi sel tampak aus dan bisa diraih dari dalam.',
      appliesTo: ['sel_buka_kunci'],
    },
    pijakan_menara: {
      id: 'pijakan_menara',
      publicSummary: 'Sisi tangga menara sebelah barat masih stabil untuk dipanjat.',
      appliesTo: ['salin_piagam'],
    },
    kecemasan_tirsa: {
      id: 'kecemasan_tirsa',
      publicSummary: 'Tirsa tampak cemas dan tertekan menjaga perintah pengiriman surat.',
      appliesTo: ['minta_izin'],
    },
    sikap_penjaga_banu: {
      id: 'sikap_penjaga_banu',
      publicSummary: 'Banu bertumpu berat pada langkah kanannya dan mudah goyah.',
      appliesTo: ['serang_banu', 'bujuk_mundur'],
    },
    sikap_penjaga_tirsa: {
      id: 'sikap_penjaga_tirsa',
      publicSummary: 'Tirsa ragu mempertahankan pos jika sudah tersisa sendirian.',
      appliesTo: ['serang_tirsa', 'bujuk_mundur'],
    },
    pencatat_takut: {
      id: 'pencatat_takut',
      publicSummary: 'Pencatat upeti takut ditinggal tanpa perlindungan sesudah rapat.',
      appliesTo: ['bujuk_pencatat'],
    },
    kejanggalan_cap: {
      id: 'kejanggalan_cap',
      publicSummary: 'Ada kejanggalan goresan pada cap dokumen yang perlu diverifikasi di rapat.',
      appliesTo: [],
    },
    tong_dermaga: {
      id: 'tong_dermaga',
      publicSummary: 'Dua tong kosong masih ada di dermaga dan dapat dipakai membuat rakit.',
      appliesTo: ['apungkan_peti'],
    },
  },
  npcs: {
    banu: { id: 'banu', name: 'Banu', sceneIds: ['jembatan', 'pos'] },
    tirsa: { id: 'tirsa', name: 'Tirsa', sceneIds: ['jembatan', 'pos'] },
    ibu_obat: { id: 'ibu_obat', name: 'Ibu Pembawa Obat', sceneIds: ['jembatan', 'alun_alun'] },
    nelayan: { id: 'nelayan', name: 'Nelayan Tua', sceneIds: ['sel', 'alun_alun'] },
    ragas: { id: 'ragas', name: 'Mandor Ragas', sceneIds: ['alun_alun', 'rapat', 'epilog'], invariantLocked: true },
    mira: { id: 'mira', name: 'Tabib Mira', sceneIds: ['alun_alun', 'rapat', 'epilog'] },
    pencatat: { id: 'pencatat', name: 'Pencatat Upeti', sceneIds: ['alun_alun', 'rapat'] },
    kepala_desa: { id: 'kepala_desa', name: 'Kepala Desa', sceneIds: ['alun_alun', 'rapat', 'epilog'] },
    lonceng: { id: 'lonceng', name: 'Lonceng Desa', sceneIds: ['alun_alun', 'rapat', 'epilog'], invariantLocked: true },
  },
  dmDialogs: {
    warga_cemas: {
      id: 'warga_cemas',
      npcId: 'ibu_obat',
      scene: 'jembatan',
      text: 'Ibu itu menggenggam botol erat-erat. "Sebelum fajar habis, tolong..."',
    },
    tirsa_melirik: {
      id: 'tirsa_melirik',
      npcId: 'tirsa',
      scene: 'jembatan',
      text: 'Tirsa melirik kabut dengan gelisah tanpa menurunkan tombaknya.',
    },
    ragas_tegas: {
      id: 'ragas_tegas',
      npcId: 'ragas',
      scene: 'alun_alun',
      text: 'Ragas mengetukkan tongkatnya. "Tunggu lonceng fajar berbunyi."',
    },
    mira_berjaga: {
      id: 'mira_berjaga',
      npcId: 'mira',
      scene: 'alun_alun',
      text: 'Tabib Mira menyimak dari balik jendela balai.',
    },
  },
  dmEvents: {
    warga_tunjuk_tong: {
      id: 'warga_tunjuk_tong',
      scene: 'jembatan',
      label: 'Warga menunjuk dua tong yang masih ada',
      previewPublic: 'Warga menunjuk dua tong kosong di dekat dermaga (hanya petunjuk, tidak menciptakan tong baru atau rakit otomatis).',
      outcomePublic: 'Seorang warga menunjuk ke bawah pos: dua tong kosong yang masih ada terlihat jelas di dekat dermaga.',
      requiresBoatReady: true,
    },
    lonceng_berangin: {
      id: 'lonceng_berangin',
      scene: 'alun_alun',
      label: 'Angin menggerakkan tali lonceng',
      previewPublic: 'Tali lonceng berayun tertiup angin (tanpa mengubah Fajar atau status lain).',
      outcomePublic: 'Angin dingin membuat tali lonceng menara berayun pelan di atas alun-alun.',
    },
  },
  opportunities: [
    // --- Babak I: Jembatan ---
    {
      id: 'menyelinap',
      scene: 'jembatan',
      label: 'Menyelinap ke perahu',
      kind: 'check',
      attribute: 'gesit',
      baseTarget: 12,
      oncePerGroup: true,
      prerequisites: [],
      costsPublic: 'Satu percobaan untuk kelompok saat dadu dilempar; gagal menambah 1 Curiga (di 2/2 penjaga menyerang).',
      previewPublic: 'Berhasil, perahu siap (peti obat belum ikut). Jika gagal, Curiga bertambah 1; saat 2/2 penjaga menyerang.',
      repeatRule: 'once_group',
      branches: [
        { id: 'success', outcomePublic: 'Perahu berhasil disiapkan tanpa terlihat. Peti obat tidak muat bersama rombongan.', allowedEffects: ['set_boat_ready'] },
        { id: 'failure', outcomePublic: 'Dayung berbunyi! Banu menjatuhkan kuitansi palsu dan rombongan mengambilnya. Curiga +1.', allowedEffects: ['add_curiga', 'grant_kuitansi', 'maybe_start_combat'] },
      ],
      followUps: ['apungkan_peti', 'berangkat_sungai', 'pos'],
    },
    {
      id: 'minta_izin',
      scene: 'jembatan',
      label: 'Minta izin membawa obat',
      kind: 'check',
      attribute: 'akal',
      baseTarget: 12,
      oncePerGroup: true,
      prerequisites: [],
      costsPublic: 'Satu percobaan untuk kelompok; gagal menutup negosiasi biasa dan menambah 1 Curiga (di 2/2 penjaga menyerang).',
      previewPublic: 'Berhasil, Tirsa membuka pilihan lewat jembatan bersama obat dengan syarat janji mengantar surat tersegel ke kepala desa. Gagal, negosiasi biasa tertutup dan Curiga +1.',
      repeatRule: 'once_group',
      branches: [
        { id: 'success', outcomePublic: 'Tirsa membuka rute izin bersama obat dengan syarat mengantar surat tersegel kepada kepala desa.', allowedEffects: ['open_route_izin_tirsa'] },
        { id: 'failure', outcomePublic: 'Negosiasi biasa tertutup. Curiga +1.', allowedEffects: ['add_curiga', 'maybe_start_combat'] },
      ],
      followUps: ['berangkat_izin_tirsa', 'pos'],
    },
    {
      id: 'angkat_gerobak',
      scene: 'jembatan',
      label: 'Angkat gerobak',
      kind: 'check',
      attribute: 'kuat',
      baseTarget: 12,
      oncePerGroup: true,
      prerequisites: [],
      costsPublic: 'Satu percobaan untuk kelompok; gagal mematahkan roda (titian tertutup) dan menambah 1 Curiga (di 2/2 penjaga menyerang).',
      previewPublic: 'Berhasil, warga menawarkan titian bersama obat dengan imbalan janji membantu nanti. Gagal, roda patah sehingga titian tertutup dan Curiga +1.',
      repeatRule: 'once_group',
      branches: [
        { id: 'success', outcomePublic: 'Warga menawarkan jalur titian bersama obat dengan imbalan janji membantu nanti (utang warga).', allowedEffects: ['open_route_titian'] },
        { id: 'failure', outcomePublic: 'Roda gerobak patah dan jalur titian tertutup. Warga tetap bisa memanggul peti lewat jalur lain. Curiga +1.', allowedEffects: ['add_curiga', 'maybe_start_combat'] },
      ],
      followUps: ['berangkat_titian', 'pos'],
    },
    {
      id: 'periksa_dermaga',
      scene: 'jembatan',
      label: 'Periksa dermaga',
      kind: 'free',
      prerequisites: ['boat_ready'],
      costsPublic: 'Gratis, tidak menghabiskan giliran.',
      previewPublic: 'Memeriksa kondisi tong di dekat perahu tanpa menghabiskan giliran.',
      repeatRule: 'repeatable',
      branches: [
        { id: 'certain', outcomePublic: 'Pemeriksaan dermaga selesai.', allowedEffects: ['reveal_barrels_if_intact'] },
      ],
      followUps: ['apungkan_peti'],
    },
    {
      id: 'apungkan_peti',
      scene: 'jembatan',
      label: 'Apungkan peti (buat rakit)',
      kind: 'check',
      attribute: 'kuat',
      baseTarget: 12,
      oncePerGroup: true,
      prerequisites: ['boat_ready', 'barrels_known', 'barrels_not_lost'],
      costsPublic: 'Satu percobaan untuk kelompok; gagal membuat tong hanyut dan menambah 1 Curiga (di 2/2 penjaga menyerang).',
      previewPublic: 'Berhasil, rakit terikat sehingga obat bisa ikut lewat sungai. Gagal, tong hanyut (perahu tetap siap) dan Curiga +1.',
      repeatRule: 'once_group',
      branches: [
        { id: 'success', outcomePublic: 'Rakit terikat kuat. Peti obat kini bisa ikut lewat sungai.', allowedEffects: ['set_raft_ready'] },
        { id: 'failure', outcomePublic: 'Tong hanyut terbawa arus, tetapi perahu tetap siap. Curiga +1.', allowedEffects: ['lose_barrels', 'add_curiga', 'maybe_start_combat'] },
      ],
      followUps: ['berangkat_sungai', 'pos'],
    },
    {
      id: 'tunjukkan_kuitansi_tenang',
      scene: 'jembatan',
      label: 'Tunjukkan kuitansi',
      kind: 'certain',
      oncePerGroup: true,
      prerequisites: ['has_kuitansi'],
      costsPublic: 'Memakai 1 aksi utama; membuka rute kuitansi (belum berpindah, perlu suara di giliran berikutnya).',
      previewPublic: 'Aksi pasti untuk membuka rute lewat memakai kuitansi tanpa langsung pindah atau dikenali Ragas. Rute dipilih lewat suara kelompok.',
      repeatRule: 'once_group',
      branches: [
        { id: 'certain', outcomePublic: 'Kuitansi ditunjukkan. Rute kuitansi terbuka untuk dipilih lewat suara kelompok.', allowedEffects: ['open_route_kuitansi'] },
      ],
      followUps: ['berangkat_kuitansi'],
    },
    {
      id: 'berangkat_sungai',
      scene: 'jembatan',
      label: 'Berangkat lewat sungai',
      kind: 'vote_route',
      prerequisites: ['boat_ready'],
      costsPublic: 'Butuh suara mayoritas mutlak (termasuk hak bertindak dulu bagi yang belum mendapat giliran).',
      previewPublic: 'Berangkat lewat perahu sungai menuju desa (tanpa utang, tidak dikenali Ragas).',
      repeatRule: 'repeatable',
      branches: [
        { id: 'certain', outcomePublic: 'Rombongan meninggalkan jembatan lewat sungai.', allowedEffects: ['finish_act_1'] },
      ],
      followUps: ['alun_alun'],
    },
    {
      id: 'berangkat_izin_tirsa',
      scene: 'jembatan',
      label: 'Berangkat lewat izin Tirsa',
      kind: 'vote_route',
      prerequisites: ['route_izin_tirsa'],
      costsPublic: 'Butuh suara mayoritas mutlak. Menerima surat tersegel dan janji mengantar ke kepala desa.',
      previewPublic: 'Masuk desa bersama obat dengan menerima surat dan janji kepada Tirsa. Belum dikenali Ragas.',
      repeatRule: 'repeatable',
      branches: [
        { id: 'certain', outcomePublic: 'Rombongan masuk desa lewat izin Tirsa membawa surat tersegel dan obat.', allowedEffects: ['grant_letter_and_promise', 'finish_act_1'] },
      ],
      followUps: ['alun_alun'],
    },
    {
      id: 'berangkat_titian',
      scene: 'jembatan',
      label: 'Berangkat lewat titian',
      kind: 'vote_route',
      prerequisites: ['route_titian'],
      costsPublic: 'Butuh suara mayoritas mutlak. Mencatat utang bantuan kepada warga.',
      previewPublic: 'Masuk desa lewat titian bersama obat dengan utang bantuan kepada warga. Belum dikenali Ragas.',
      repeatRule: 'repeatable',
      branches: [
        { id: 'certain', outcomePublic: 'Rombongan masuk desa lewat titian bersama obat (utang warga tercatat).', allowedEffects: ['set_debt_warga', 'finish_act_1'] },
      ],
      followUps: ['alun_alun'],
    },
    {
      id: 'berangkat_kuitansi',
      scene: 'jembatan',
      label: 'Berangkat lewat jalur kuitansi',
      kind: 'vote_route',
      prerequisites: ['route_kuitansi'],
      costsPublic: 'Butuh suara mayoritas mutlak. Ragas akan mengenali rombongan (Fajar mulai 1/4).',
      previewPublic: 'Masuk desa bersama obat dengan menunjukkan kuitansi. Kuitansi tetap dipegang, tetapi Ragas mengenali rombongan.',
      repeatRule: 'repeatable',
      branches: [
        { id: 'certain', outcomePublic: 'Rombongan melewati pos dengan kuitansi. Ragas kini mengenali rombongan.', allowedEffects: ['set_recognized', 'finish_act_1'] },
      ],
      followUps: ['alun_alun'],
    },
    {
      id: 'serang_pembuka',
      scene: 'jembatan',
      label: 'Serang penjaga lebih dulu',
      kind: 'vote_attack',
      prerequisites: [],
      targets: ['banu', 'tirsa'],
      costsPublic: 'Butuh suara mayoritas mutlak sebelum konfirmasi lempar. Jika dikunci, laga pos dimulai.',
      previewPublic: 'Mengusulkan serangan pembuka ke penjaga pos (pertarungan dimulai hanya setelah lemparan dikunci).',
      repeatRule: 'repeatable',
      branches: [
        { id: 'certain', outcomePublic: 'Serangan pembuka dikunci dan laga pos dimulai.', allowedEffects: ['start_combat'] },
      ],
      followUps: ['pos'],
    },
    // --- Babak I: Pos ---
    {
      id: 'serang',
      scene: 'pos',
      label: 'Serang',
      kind: 'combat',
      baseTarget: 12,
      prerequisites: ['enemy_active'],
      targets: ['banu', 'tirsa'],
      costsPublic: 'Memakai 1 aksi utama.',
      previewPublic: 'd20 + 2 atribut unggulan melawan pertahanan 12. Kena: 3 kerusakan (0 HP = menyerah).',
      repeatRule: 'combat_only',
      branches: [
        { id: 'success', outcomePublic: 'Serangan mengenai lawan (3 kerusakan).', allowedEffects: ['damage_enemy', 'check_combat_end'] },
        { id: 'failure', outcomePublic: 'Serangan meleset.', allowedEffects: ['advance_combat'] },
      ],
      followUps: ['pos', 'alun_alun'],
    },
    {
      id: 'bertahan',
      scene: 'pos',
      label: 'Bertahan',
      kind: 'certain',
      prerequisites: [],
      costsPublic: 'Memakai 1 aksi utama.',
      previewPublic: 'Pertahanan naik 10 ke 12 sampai giliranmu berikutnya dan kurangi 2 kerusakan dari pukulan pertama yang kena.',
      repeatRule: 'combat_only',
      branches: [
        { id: 'certain', outcomePublic: 'Kamu mengambil sikap bertahan.', allowedEffects: ['set_defending'] },
      ],
      followUps: ['pos'],
    },
    {
      id: 'kabur',
      scene: 'pos',
      label: 'Kabur',
      kind: 'check',
      attribute: 'gesit',
      baseTarget: 12,
      prerequisites: [],
      costsPublic: 'Memakai 1 aksi utama.',
      previewPublic: 'Gesit 12. Berhasil keluar ke tempat aman sampai laga selesai. Gagal menghabiskan aksi.',
      repeatRule: 'combat_only',
      branches: [
        { id: 'success', outcomePublic: 'Kamu berhasil kabur ke tempat aman.', allowedEffects: ['set_fled', 'check_combat_end'] },
        { id: 'failure', outcomePublic: 'Gagal kabur.', allowedEffects: ['advance_combat'] },
      ],
      followUps: ['pos', 'alun_alun'],
    },
    {
      id: 'amankan_obat',
      scene: 'pos',
      label: 'Amankan peti obat',
      kind: 'certain',
      oncePerGroup: true,
      prerequisites: ['medicine_threat_active'],
      costsPublic: 'Memakai 1 aksi utama.',
      previewPublic: 'Aksi pasti untuk menahan gerobak obat agar tidak hanyut setelah ronde 3.',
      repeatRule: 'once_group',
      branches: [
        { id: 'certain', outcomePublic: 'Peti obat berhasil diamankan dari tepi sungai.', allowedEffects: ['secure_medicine'] },
      ],
      followUps: ['pos'],
    },
    {
      id: 'tunjukkan_kuitansi_laga',
      scene: 'pos',
      label: 'Tunjukkan kuitansi (damai)',
      kind: 'certain',
      oncePerGroup: true,
      prerequisites: ['has_kuitansi'],
      costsPublic: 'Memakai 1 aksi utama. Ragas mengenali rombongan (Fajar mulai 1/4). Kuitansi tetap dipegang.',
      previewPublic: 'Aksi pasti: langsung mendamaikan pertarungan tanpa serangan lanjutan. Obat tiba bila belum hanyut; Ragas mengenali rombongan.',
      repeatRule: 'once_group',
      branches: [
        { id: 'certain', outcomePublic: 'Penjaga mengenali kuitansi dan menghentikan pertarungan.', allowedEffects: ['peace_kuitansi', 'finish_act_1'] },
      ],
      followUps: ['alun_alun'],
    },
    {
      id: 'bujuk_mundur',
      scene: 'pos',
      label: 'Bujuk mundur',
      kind: 'check',
      attribute: 'akal',
      baseTarget: 12,
      oncePerGroup: true,
      prerequisites: ['no_kuitansi', 'two_guards_originally', 'one_guard_left', 'bujuk_unused'],
      costsPublic: 'Sekali untuk kelompok. Gagal menghabiskan aksi dan menutup bujukan. Ragas akan mengenali rombongan jika damai.',
      previewPublic: 'Akal 12. Berhasil langsung mendamaikan laga tanpa serangan lanjutan (Ragas mengenali rombongan). Gagal menghabiskan aksi dan menutup peluang bujuk.',
      repeatRule: 'once_group',
      branches: [
        { id: 'success', outcomePublic: 'Penjaga yang tersisa bersedia mundur tanpa serangan lanjutan.', allowedEffects: ['peace_bujuk', 'finish_act_1'] },
        { id: 'failure', outcomePublic: 'Bujukan gagal dan kesempatan membujuk tertutup.', allowedEffects: ['close_bujuk'] },
      ],
      followUps: ['alun_alun', 'pos'],
    },
    // --- Babak I: Sel ---
    {
      id: 'sel_utang',
      scene: 'sel',
      label: 'Bebas dengan utang kepada nelayan',
      kind: 'vote_cell',
      prerequisites: [],
      costsPublic: 'Butuh suara mayoritas. Mencatat utang bantuan kepada nelayan; Ragas tetap mengenali rombongan.',
      previewPublic: 'Keluar dari sel dengan berutang bantuan kepada nelayan. Ragas mengenali rombongan (Fajar mulai 1/4).',
      repeatRule: 'repeatable',
      branches: [
        { id: 'certain', outcomePublic: 'Nelayan membuka sel dengan syarat utang bantuan.', allowedEffects: ['set_debt_nelayan', 'finish_act_1'] },
      ],
      followUps: ['alun_alun'],
    },
    {
      id: 'sel_buka_kunci',
      scene: 'sel',
      label: 'Buka kunci sel',
      kind: 'vote_cell',
      attribute: 'gesit',
      baseTarget: 12,
      prerequisites: [],
      costsPublic: 'Butuh suara mayoritas atas risiko gagal sebelum melempar dadu: jika gagal, nelayan membebaskan dengan utang bantuan.',
      previewPublic: 'Gesit 12. Berhasil: bebas tanpa utang. Gagal: nelayan membebaskan dengan utang bantuan (tanpa suara kedua). Ragas tetap mengenali rombongan.',
      repeatRule: 'repeatable',
      branches: [
        { id: 'success', outcomePublic: 'Kunci terbuka! Rombongan bebas tanpa utang.', allowedEffects: ['finish_act_1'] },
        { id: 'failure', outcomePublic: 'Kunci macet. Nelayan membebaskan rombongan dengan utang bantuan.', allowedEffects: ['set_debt_nelayan', 'finish_act_1'] },
      ],
      followUps: ['alun_alun'],
    },
    {
      id: 'sel_akhir_buruk',
      scene: 'sel',
      label: 'Akhiri cerita di sel',
      kind: 'vote_cell',
      prerequisites: [],
      costsPublic: 'Butuh persetujuan BULAT seluruh pemain hadir. Mengarsipkan akhir buruk tanpa hadiah atau rapat.',
      previewPublic: 'Mengakhiri cerita di sel secara sukarela (butuh bulat; diam atau satu tolak membatalkan). Tanpa hadiah level atau rapat.',
      repeatRule: 'repeatable',
      branches: [
        { id: 'certain', outcomePublic: 'Cerita berakhir di dalam sel.', allowedEffects: ['archive_bad_end'] },
      ],
      followUps: [],
    },
    // --- Babak II: Alun-alun ---
    {
      id: 'ajukan_dokumen',
      scene: 'alun_alun',
      label: 'Ajukan dokumen',
      kind: 'certain',
      oncePerGroup: true,
      prerequisites: ['evidence_not_ready', 'has_any_document'],
      targets: ['surat', 'kuitansi'],
      costsPublic: 'Memakai 1 giliran utama dan 1 langkah Fajar.',
      previewPublic: 'Pasti memperoleh Bukti tanpa dadu. Surat sekaligus melunasi janji Tirsa; kuitansi tidak mengantar surat.',
      repeatRule: 'once_group',
      branches: [
        { id: 'certain', outcomePublic: 'Dokumen diajukan dan Bukti siap.', allowedEffects: ['set_evidence_from_doc', 'advance_fajar'] },
      ],
      followUps: ['antar_surat', 'rapat'],
    },
    {
      id: 'antar_surat',
      scene: 'alun_alun',
      label: 'Antar surat kepada kepala desa',
      kind: 'certain',
      oncePerGroup: true,
      prerequisites: ['evidence_ready', 'has_letter', 'promise_unpaid'],
      costsPublic: 'Memakai 1 giliran utama dan 1 langkah Fajar. Tidak menambah Bukti atau hadiah.',
      previewPublic: 'Aksi pasti menyerahkan surat untuk melunasi janji Tirsa (+1 Fajar, tanpa mengubah sumber Bukti).',
      repeatRule: 'once_group',
      branches: [
        { id: 'certain', outcomePublic: 'Surat diserahkan kepada kepala desa. Janji kepada Tirsa lunas.', allowedEffects: ['pay_tirsa_promise', 'advance_fajar'] },
      ],
      followUps: ['rapat'],
    },
    {
      id: 'salin_piagam',
      scene: 'alun_alun',
      label: 'Salin piagam di menara',
      kind: 'check',
      attribute: 'gesit',
      baseTarget: 12,
      oncePerGroup: true,
      prerequisites: ['evidence_not_ready'],
      costsPublic: 'Memakai 1 giliran utama dan 1 langkah Fajar (berhasil maupun gagal).',
      previewPublic: 'Gesit 12. Berhasil: Bukti siap. Gagal: tangga ditarik. Fajar +1.',
      repeatRule: 'once_group',
      branches: [
        { id: 'success', outcomePublic: 'Piagam berhasil disalin. Bukti siap.', allowedEffects: ['set_evidence_piagam', 'advance_fajar'] },
        { id: 'failure', outcomePublic: 'Tangga ditarik sebelum piagam tersalin.', allowedEffects: ['advance_fajar'] },
      ],
      followUps: ['rapat'],
    },
    {
      id: 'jemput_mira',
      scene: 'alun_alun',
      label: 'Jemput Tabib Mira',
      kind: 'certain',
      oncePerGroup: true,
      prerequisites: ['witness_not_ready', 'medicine_arrived'],
      costsPublic: 'Memakai 1 giliran utama dan 1 langkah Fajar.',
      previewPublic: 'Aksi pasti mendapat Saksi karena obat telah tiba (+1 Fajar).',
      repeatRule: 'once_group',
      branches: [
        { id: 'certain', outcomePublic: 'Tabib Mira bersedia hadir sebagai Saksi di rapat.', allowedEffects: ['set_witness_ready', 'advance_fajar'] },
      ],
      followUps: ['rapat'],
    },
    {
      id: 'bujuk_pencatat',
      scene: 'alun_alun',
      label: 'Bujuk pencatat upeti',
      kind: 'check',
      attribute: 'akal',
      baseTarget: 12,
      oncePerGroup: true,
      prerequisites: ['witness_not_ready'],
      costsPublic: 'Memakai 1 giliran utama dan 1 langkah Fajar (berhasil maupun gagal).',
      previewPublic: 'Akal 12. Berhasil: Saksi hadir. Gagal: pencatat bersembunyi. Fajar +1.',
      repeatRule: 'once_group',
      branches: [
        { id: 'success', outcomePublic: 'Pencatat upeti sepakat hadir sebagai Saksi di rapat.', allowedEffects: ['set_witness_ready', 'advance_fajar'] },
        { id: 'failure', outcomePublic: 'Pencatat upeti memilih bersembunyi.', allowedEffects: ['advance_fajar'] },
      ],
      followUps: ['rapat'],
    },
    {
      id: 'lindungi_warga',
      scene: 'alun_alun',
      label: 'Lindungi warga (pasang palang)',
      kind: 'check',
      attribute: 'kuat',
      baseTarget: 12,
      oncePerGroup: true,
      prerequisites: ['citizens_not_safe'],
      costsPublic: 'Memakai 1 giliran utama dan 1 langkah Fajar (berhasil maupun gagal).',
      previewPublic: 'Kuat 12. Berhasil: Warga aman. Gagal: kayu patah. Fajar +1.',
      repeatRule: 'once_group',
      branches: [
        { id: 'success', outcomePublic: 'Palang kokoh terpasang. Warga aman.', allowedEffects: ['set_citizens_safe', 'advance_fajar'] },
        { id: 'failure', outcomePublic: 'Kayu patah saat dipasang.', allowedEffects: ['advance_fajar'] },
      ],
      followUps: ['rapat'],
    },
    {
      id: 'bayar_utang',
      scene: 'alun_alun',
      label: 'Bayar utang',
      kind: 'certain',
      oncePerGroup: true,
      prerequisites: ['has_debt'],
      costsPublic: 'Memakai 1 giliran utama dan 1 langkah Fajar.',
      previewPublic: 'Aksi pasti mengangkut karung: utang lunas dan warga membantu memasang palang (Warga aman). Fajar +1.',
      repeatRule: 'once_group',
      branches: [
        { id: 'certain', outcomePublic: 'Utang lunas dan warga membantu memasang palang hingga aman.', allowedEffects: ['clear_debt', 'set_citizens_safe', 'advance_fajar'] },
      ],
      followUps: ['rapat'],
    },
    {
      id: 'jaminan_pribadi',
      scene: 'alun_alun',
      label: 'Jaminan pribadi',
      kind: 'certain',
      oncePerGroup: true,
      prerequisites: ['evidence_or_witness_missing'],
      targets: ['bukti', 'saksi'],
      costsPublic: 'Biaya pribadi: kamu berjanji tinggal sebulan menjaga pengarsip, +1 langkah Fajar, sekali untuk kelompok.',
      previewPublic: 'Pengorbanan pribadi: pelaku menyetujui tinggal sebulan menjaga pengarsip untuk memperoleh tepat satu hal yang kurang (Bukti ATAU Saksi). Tidak melindungi warga. Fajar +1.',
      repeatRule: 'once_group',
      branches: [
        { id: 'certain', outcomePublic: 'Jaminan pribadi dicatat. Satu kekurangan terpenuhi.', allowedEffects: ['record_pledge', 'fill_one_missing', 'advance_fajar'] },
      ],
      followUps: ['rapat'],
    },
    {
      id: 'titip_urusan',
      scene: 'alun_alun',
      label: 'Titip urusan pribadi',
      kind: 'certain',
      oncePerGroup: true,
      prerequisites: ['all_three_ready', 'fajar_below_4'],
      costsPublic: 'Memakai 1 giliran utama dan 1 langkah Fajar. Tidak menjamin orang/barang/hewan ditemukan.',
      previewPublic: 'Menitipkan satu pesan kepada tokoh yang ada di alun-alun (+1 Fajar, tanpa kepastian hasil pencarian).',
      repeatRule: 'once_group',
      branches: [
        { id: 'certain', outcomePublic: 'Pesan pribadi dititipkan kepada tokoh yang dipilih.', allowedEffects: ['record_personal_message', 'advance_fajar'] },
      ],
      followUps: ['rapat'],
    },
    {
      id: 'rapat_dini',
      scene: 'alun_alun',
      label: 'Mulai rapat lebih awal',
      kind: 'vote_route',
      prerequisites: ['ready_for_early_meeting'],
      costsPublic: 'Butuh suara mayoritas mutlak. Menutup seluruh persiapan tersisa (termasuk antar surat).',
      previewPublic: 'Menutup persiapan dan membuka rapat sekarang tanpa menunggu Fajar 4/4.',
      repeatRule: 'repeatable',
      branches: [
        { id: 'certain', outcomePublic: 'Persiapan ditutup dan rapat dimulai lebih awal.', allowedEffects: ['open_meeting'] },
      ],
      followUps: ['rapat'],
    },
    {
      id: 'lewat',
      scene: 'jembatan',
      label: 'Lewat',
      kind: 'pass',
      prerequisites: [],
      costsPublic: 'Menghabiskan giliran (di babak II juga memajukan Fajar +1).',
      previewPublic: 'Melewatkan giliran ini.',
      repeatRule: 'repeatable',
      branches: [
        { id: 'certain', outcomePublic: 'Giliran dilewatkan.', allowedEffects: ['advance_turn'] },
      ],
      followUps: ['rapat'],
    },
  ],
  endings: ['upeti_dicabut', 'beku_sebulan', 'upeti_bertahan', 'akhir_buruk_sel', 'dihentikan_dini', 'arsip_telantar'],
  forbiddenPreviewTerms: [
    'kuitansi palsu',
    'banu menjatuhkan kuitansi',
    'menjatuhkan kuitansi',
    'cap asli bergambar dua ikan',
    'pergantian cap',
    'melihat pergantian cap',
    'kucing oyen ada di',
  ],
}

export interface TemplateValidationResult {
  readonly valid: boolean
  readonly errors: readonly string[]
}

export function validateTemplate(tpl: DndTemplateDefinition): TemplateValidationResult {
  const errors: string[] = []
  if (!tpl.templateId || !tpl.templateVersion || !tpl.rulesVersion) {
    errors.push('missing_template_identity_or_version')
  }
  const roleKeys = Object.keys(tpl.roles)
  if (roleKeys.length < 1) errors.push('at_least_one_role_required')

  const seenIds = new Set<string>()
  for (const opp of tpl.opportunities) {
    if (seenIds.has(opp.id)) errors.push(`duplicate_opportunity_id:${opp.id}`)
    seenIds.add(opp.id)
    if (!opp.previewPublic.trim()) errors.push(`missing_preview:${opp.id}`)
    if (!opp.costsPublic.trim()) errors.push(`missing_cost:${opp.id}`)
    if (opp.branches.length === 0) errors.push(`missing_branches:${opp.id}`)

    // Mandatory cost disclosure checks (cannot hide debt, promise, sacrifice, suspicion threshold in result only)
    const previewLower = `${opp.previewPublic} ${opp.costsPublic}`.toLowerCase()
    if (opp.id === 'sel_buka_kunci' && !previewLower.includes('utang')) {
      errors.push('hidden_cost:sel_buka_kunci_debt')
    }
    if (opp.id === 'jaminan_pribadi' && (!previewLower.includes('tinggal') || !previewLower.includes('fajar'))) {
      errors.push('hidden_cost:jaminan_pribadi_sacrifice_or_fajar')
    }
    if (['menyelinap', 'minta_izin', 'angkat_gerobak', 'apungkan_peti'].includes(opp.id)) {
      if (!previewLower.includes('curiga') || !previewLower.includes('2/2')) {
        errors.push(`hidden_threshold:${opp.id}`)
      }
    }
    // Check forbidden secret/surprise leak terms in preview
    for (const term of tpl.forbiddenPreviewTerms) {
      if (previewLower.includes(term.toLowerCase())) {
        errors.push(`secret_leak_in_preview:${opp.id}:${term}`)
      }
    }
    // Validate target references for opportunities that declare targets
    if (opp.targets && opp.targets.length === 0) {
      errors.push(`empty_targets:${opp.id}`)
    }
    // Validate NPC references in combat/attack targets
    if (opp.id === 'serang' || opp.id === 'serang_pembuka') {
      for (const target of opp.targets ?? []) {
        if (!tpl.npcs[target]) errors.push(`unknown_npc_target:${opp.id}:${target}`)
      }
    }
  }

  // Validate DM dialogs and events reference valid NPCs / scenes
  for (const dialog of Object.values(tpl.dmDialogs)) {
    if (!tpl.npcs[dialog.npcId]) errors.push(`unknown_npc_dialog:${dialog.id}:${dialog.npcId}`)
  }
  for (const ev of Object.values(tpl.dmEvents)) {
    if (!ev.previewPublic.trim() || !ev.outcomePublic.trim()) {
      errors.push(`incomplete_dm_event:${ev.id}`)
    }
  }

  // Verify every scene has at least one meaningful non-pass/non-free exit path
  const scenesWithAction = ['jembatan', 'pos', 'sel', 'alun_alun'] as const
  for (const scene of scenesWithAction) {
    const productive = tpl.opportunities.filter(
      (o) => o.scene === scene && o.kind !== 'pass' && o.kind !== 'free' && o.kind !== 'ability',
    )
    if (productive.length === 0) errors.push(`dead_end_scene:${scene}`)
  }

  // Verify all required endings exist
  for (const reqEnding of ['upeti_dicabut', 'beku_sebulan', 'upeti_bertahan', 'akhir_buruk_sel', 'dihentikan_dini', 'arsip_telantar']) {
    if (!tpl.endings.includes(reqEnding)) errors.push(`missing_ending:${reqEnding}`)
  }

  return { valid: errors.length === 0, errors }
}

/** Allowed public terms that must NEVER contain raw private/internal markers. */
export function buildForbiddenNarrationTerms(
  options: {
    readonly hasKuitansi: boolean
    readonly recognizedByRagas: boolean
    readonly revealedClues: readonly string[]
    readonly privateReasons: readonly string[]
    readonly whispers: readonly string[]
    readonly worldSecretMarkers?: readonly string[]
  },
): string[] {
  const forbidden: string[] = [
    ...LONCENG_KABUT_TEMPLATE.forbiddenPreviewTerms,
    ...options.privateReasons.filter((s) => s && s.trim().length >= 3),
    ...options.whispers.filter((s) => s && s.trim().length >= 3),
    ...(options.worldSecretMarkers ?? []).filter((s) => s && s.trim().length >= 3),
  ]
  if (!options.hasKuitansi) {
    forbidden.push('kuitansi')
  }
  return [...new Set(forbidden)]
}
