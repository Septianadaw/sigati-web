// ============================================================
// SIGATI — Dashboard script (Firebase Realtime Database)
// ============================================================

// Salin dari halaman Firebase, TANPA garis miring di akhir
const DB_URL = "https://sigati-project-iot-default-rtdb.asia-southeast1.firebasedatabase.app";

// KALIBRASI: nilai sensor (ADC) per 1 cm air. Angka ini hanya PERKIRAAN.
const ADC_PER_CM = 100;

// Petak 1..N ini punya sensor di alat (ESP32 terus menulis statusnya).
const JUMLAH_PETAK_ALAT = 4;

const JUMLAH_RIWAYAT_AMBIL = 100;   // jumlah riwayat yang diambil dari Firebase
const JUMLAH_BARIS_DEBIT = 10;      // jumlah baris/batang di kartu riwayat debit
const JUMLAH_MINGGU_TAMPIL = 8;     // jumlah minggu yang ditampilkan di jadwal giliran

const STYLE_BY_STATUS = {
  ideal:    { label: "Ideal",    badgeBg: "var(--green-bg)", badgeText: "var(--green-text)", bar: "var(--green)", border: "var(--border)" },
  mengisi:  { label: "Mengisi",  badgeBg: "var(--amber-bg)", badgeText: "var(--amber-text)",  bar: "var(--amber)", border: "var(--amber)" },
  menunggu: { label: "Menunggu", badgeBg: "var(--red-bg)",   badgeText: "var(--red-text)",    bar: "var(--red)",   border: "var(--border)" }
};

// ---------- data yang dipakai bersama ----------
let petakListGlobal = [];
let riwayatGlobal = [];       // terbaru di atas
let giliranAktifGlobal = null;
let dataTermuat = false;
let filterDebit = "semua";    // "semua" atau nomor petak
let modeForm = "tambah";      // "tambah" atau "edit"

// ---------- fungsi bantu ----------
const pad = (n) => String(n).padStart(2, "0");

function formatJam(ms) {
  const d = new Date(ms);
  return `${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
}

function formatTanggalJam(ms) {
  const d = new Date(ms);
  return `${pad(d.getDate())}/${pad(d.getMonth() + 1)} ${formatJam(ms)}`;
}

// cegah karakter aneh di nama pemilik merusak tampilan
function esc(s) {
  return String(s ?? "").replace(/[&<>"']/g, (c) => (
    { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]
  ));
}

function namaPemilik(nomor) {
  const p = petakListGlobal.find(x => x.nomor === nomor);
  return p && p.pemilik ? p.pemilik : "-";
}

// ubah objek petak dari Firebase (kunci "p1","p2",...) menjadi daftar berurutan
function toPetakList(obj) {
  return Object.entries(obj || {})
    .filter(([k, v]) => v && typeof v === "object")
    .map(([k, v]) => ({ nomor: parseInt(k.replace("p", ""), 10), ...v }))
    .sort((a, b) => a.nomor - b.nomor);
}

// ubah objek riwayat dari Firebase menjadi daftar (terbaru di atas) + hitung debit
function toRiwayatList(obj) {
  return Object.entries(obj || {})
    .map(([key, r]) => {
      const durasi = Number(r.durasi_detik) || 0;
      const liter = Number(r.liter) || 0;
      const debit = durasi > 0 ? (liter / durasi) * 60 : 0;   // L/menit rata-rata
      return { key, petak: r.petak, durasi, liter, selesai: r.selesai, debit };
    })
    .sort((a, b) => (a.key < b.key ? 1 : -1));
}

async function ambilJson(path) {
  const res = await fetch(`${DB_URL}${path}`);
  if (!res.ok) throw new Error("Gagal memuat " + path + " (status " + res.status + ")");
  return res.json();
}

// ------------------------------------------------------------
// Pindah halaman: Dashboard <-> Jadwal Giliran (pakai #hash di alamat)
// ------------------------------------------------------------
function tampilkanHalaman() {
  const hal = location.hash === "#jadwal" ? "jadwal" : "dashboard";
  document.getElementById("view-dashboard").hidden = (hal !== "dashboard");
  document.getElementById("view-jadwal").hidden = (hal !== "jadwal");

  // tombol menu halaman yang sedang dibuka diberi tanda
  document.querySelectorAll(".nav a").forEach(a => {
    const aktif = a.dataset.view === hal;
    a.classList.toggle("nav-active", aktif);
    a.classList.toggle("nav-muted", !aktif);
    if (aktif) a.setAttribute("aria-current", "page");
    else a.removeAttribute("aria-current");
  });

  if (hal === "jadwal") renderJadwal();
}
window.addEventListener("hashchange", tampilkanHalaman);

// ------------------------------------------------------------
// Ambil seluruh data dari Firebase, lalu render semua bagian
// ------------------------------------------------------------
let tandaTerakhir = "";
const INTERVAL_RIWAYAT_MS = 30000;   // riwayat cukup diambil tiap 30 detik
let riwayatObjCache = null;
let riwayatSudahAda = false;
let riwayatTerakhirAmbil = 0;

async function loadDashboard() {
  if (document.hidden) return;   // jeda saat tab tidak aktif
  try {
    const [petakObj, saluran, aktif] = await Promise.all([
      ambilJson("/sigati/petak.json"),
      ambilJson("/sigati/saluran.json"),
      ambilJson("/sigati/giliran_aktif.json"),
    ]);

    if (!riwayatSudahAda || Date.now() - riwayatTerakhirAmbil >= INTERVAL_RIWAYAT_MS) {
      riwayatObjCache = await ambilJson("/sigati/riwayat.json?orderBy=" + encodeURIComponent('"$key"') + "&limitToLast=" + JUMLAH_RIWAYAT_AMBIL);
      riwayatSudahAda = true;
      riwayatTerakhirAmbil = Date.now();
    }

    // lewati render bila data sama; menit ikut dihitung agar "x menit lalu" tetap segar
    const tanda = JSON.stringify([petakObj, saluran, aktif, riwayatObjCache]) + "|" + Math.floor(Date.now() / 60000);
    if (tanda === tandaTerakhir) return;
    tandaTerakhir = tanda;
    petakListGlobal = toPetakList(petakObj);
    riwayatGlobal = toRiwayatList(riwayatObjCache);
    dataTermuat = true;

    renderGrid();
    renderGiliranAktif(aktif);
    renderKondisiSaluran(saluran);
    renderRiwayat();
    renderRiwayatDebit();
    renderAnomali();
    if (location.hash === "#jadwal") renderJadwal();
  } catch (err) {
     tandaTerakhir = "";   // paksa render ulang setelah galat
    console.error(err);
    const grid = document.getElementById("grid-petak");
    grid.innerHTML = `<div style="color:var(--red-text);font-size:13px">Gagal memuat data dari Firebase. Cek DB_URL di script.js, koneksi internet, dan Console (F12).</div>`;
  }
}

// ------------------------------------------------------------
// Grid status tiap petak
// ------------------------------------------------------------
function renderGrid() {
  const grid = document.getElementById("grid-petak");
  const petakList = petakListGlobal;
  grid.innerHTML = "";

  if (petakList.length === 0) {
    grid.innerHTML = `<div style="font-size:13px;color:var(--muted)">Belum ada petak. Nyalakan alat atau tambah petak.</div>`;
    return;
  }

  // debit terakhir tiap petak (riwayatGlobal terbaru di atas)
  const debitTerakhir = {};
  riwayatGlobal.forEach(r => {
    if (!(r.petak in debitTerakhir)) debitTerakhir[r.petak] = r.debit;
  });

  const menunggu = petakList.filter(p => (p.status || "menunggu") === "menunggu").map(p => p.nomor);
  const pertama = Math.min(...menunggu);
  const terakhir = Math.max(...menunggu);

  petakList.forEach(p => {
    const status = p.status || "menunggu";
    const s = STYLE_BY_STATUS[status] || STYLE_BY_STATUS.menunggu;
    const persen = p.persen || 0;
    const tinggi = "nilai " + (p.nilai_sensor ?? 0);
    const dTerakhir = debitTerakhir[p.nomor];
    const debitTxt = dTerakhir !== undefined ? dTerakhir.toFixed(1) + " L/mnt" : "belum ada data";

    let ket;
    if (status === "ideal") {
      const menit = p.updated_at ? Math.max(0, Math.round((Date.now() - p.updated_at) / 60000)) : null;
      ket = menit !== null ? `diperbarui ${menit} mnt lalu` : "sudah ideal";
    } else if (status === "mengisi") {
      ket = "sedang menuju batas ideal";
    } else if (p.nomor === pertama) {
      ket = "giliran berikutnya";
    } else if (p.nomor === terakhir) {
      ket = "antrian terakhir siklus ini";
    } else {
      ket = "menunggu giliran";
    }

    const pemilikHtml = p.pemilik
      ? esc(p.pemilik)
      : `<i>Belum ada pemilik</i>`;

    const card = document.createElement("div");
    card.className = "card-petak";
    card.style.background = s.badgeBg;
    card.style.border = "1px solid " + s.border;
    card.style.borderLeft = "6px solid " + s.bar;
    card.innerHTML = `
      <div style="display:flex;justify-content:space-between;align-items:start">
        <div>
          <div style="font-weight:700;font-size:15px;color:${s.badgeText}">Petak ${p.nomor}</div>
          <div style="font-size:13px;font-weight:600;color:${s.badgeText};opacity:0.9">${pemilikHtml}</div>
        </div>
        <div style="display:flex;flex-direction:column;align-items:flex-end;gap:5px">
          <span class="badge" style="background:${s.bar};color:#fff">${s.label}</span>
          <span style="font-size:12px;font-weight:700;color:${s.badgeText}">${persen}% terpenuhi</span>
        </div>
      </div>
      <div style="height:10px;border-radius:999px;background:rgba(0,0,0,0.08);overflow:hidden">
        <div style="width:${persen}%;height:100%;background:${s.bar}"></div>
      </div>
      <div style="font-size:12px;color:${s.badgeText};opacity:0.85">Nilai sensor ${tinggi} - ${ket}</div>
      <div style="font-size:12px;color:${s.badgeText};opacity:0.85">Debit terakhir ${debitTxt}</div>
      <div class="card-aksi">
        <button type="button" class="btn-mini" data-aksi="edit" data-nomor="${p.nomor}">Edit</button>
        <button type="button" class="btn-mini btn-mini-danger" data-aksi="hapus" data-nomor="${p.nomor}">Hapus</button>
      </div>
    `;
    grid.appendChild(card);
  });
}

// klik tombol Edit / Hapus di kartu (event delegation, karena kartu dibuat ulang tiap 3 detik)
document.getElementById("grid-petak").addEventListener("click", (e) => {
  const btn = e.target.closest("[data-aksi]");
  if (!btn) return;
  const nomor = parseInt(btn.dataset.nomor, 10);
  if (btn.dataset.aksi === "hapus") hapusPetak(nomor);
  if (btn.dataset.aksi === "edit") {
    const p = petakListGlobal.find(x => x.nomor === nomor);
    if (p) bukaForm("edit", p);
  }
});

// ------------------------------------------------------------
// Hapus petak
// ------------------------------------------------------------
async function hapusPetak(nomor) {
  const nama = namaPemilik(nomor);
  const labelNama = nama !== "-" ? ` (${nama})` : "";
  const petakAlat = nomor <= JUMLAH_PETAK_ALAT;

  const pesan = petakAlat
    ? `Hapus data pemilik Petak ${nomor}${labelNama}?\n\nPetak ${nomor} terhubung ke sensor alat, jadi kartunya tetap tampil. Yang dihapus: nama pemilik, luas, dan kebutuhan air.`
    : `Hapus Petak ${nomor}${labelNama} dari dashboard?`;

  if (!confirm(pesan)) return;

  try {
    let res;
    if (petakAlat) {
      // kosongkan data pemilik saja. Kalau seluruh petak dihapus, ESP32
      // akan membuatnya lagi dalam 3 detik karena terus mengirim statusnya.
      res = await fetch(`${DB_URL}/sigati/petak/p${nomor}.json`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ pemilik: null, luas_m2: null, kebutuhan_air_liter: null }),
      });
    } else {
      res = await fetch(`${DB_URL}/sigati/petak/p${nomor}.json`, { method: "DELETE" });
    }
    if (!res.ok) throw new Error("status " + res.status);
    await loadDashboard();
  } catch (err) {
    console.error(err);
    alert("Gagal menghapus petak. Cek koneksi internet dan aturan database.");
  }
}

// ------------------------------------------------------------
// Panel "Giliran Aktif"
// ------------------------------------------------------------

// selisih jam server Firebase dengan jam laptop (ms), supaya hitungan waktu berjalan akurat
let selisihWaktu = 0;

async function sinkronWaktu() {
  try {
    const t0 = Date.now();
    await fetch(`${DB_URL}/sigati/_waktu.json`, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ ".sv": "timestamp" }),
    });
    const t1 = Date.now();
    const server = await ambilJson("/sigati/_waktu.json");
    if (typeof server === "number") selisihWaktu = server - (t0 + t1) / 2;
  } catch (err) {
    console.error(err);
  }
}

// Durasi pengisian awal tiap petak (detik), dari uji coba. Dipakai selama petak itu belum punya riwayat.
// Setelah riwayat ada, rata-rata riwayat petak itu sendiri yang dipakai. Ubah angkanya kalau perlu.
const DURASI_AWAL_DETIK = { 1: 7, 2: 7, 3: 7, 4: 6 };

// ---- Regresi linear (kuadrat terkecil): persen = a + b * waktu ----
const titikProgres = { petak: null, mulai: null, data: [] };

function catatTitikProgres(g) {
  if (!g || !g.waktu_mulai) { titikProgres.data = []; titikProgres.petak = null; return; }
  if (titikProgres.petak !== g.petak || titikProgres.mulai !== g.waktu_mulai) {
    titikProgres.petak = g.petak;
    titikProgres.mulai = g.waktu_mulai;
    titikProgres.data = [];
  }
  const pk = petakListGlobal.find(p => p.nomor === g.petak);
  if (!pk) return;
  const t = (Date.now() + selisihWaktu - g.waktu_mulai) / 1000;
  titikProgres.data.push({ t, y: pk.persen || 0 });
  if (titikProgres.data.length > 30) titikProgres.data.shift();
}

function regresiLinear(titik) {
  const n = titik.length;
  if (n < 3) return null;
  let sx = 0, sy = 0, sxy = 0, sxx = 0;
  for (const p of titik) { sx += p.t; sy += p.y; sxy += p.t * p.y; sxx += p.t * p.t; }
  const d = n * sxx - sx * sx;
  if (Math.abs(d) < 1e-9) return null;
  const b = (n * sxy - sx * sy) / d;   // kemiringan: persen per detik
  const a = (sy - b * sx) / n;         // titik awal
  return { a, b };
}

// Estimasi selesai, dihitung dari dua sumber lalu digabung:
// 1) durasi dasar petak ini (rata-rata riwayat petak itu, atau DURASI_AWAL_DETIK)
// 2) progres saat ini: waktu berjalan dibanding persen terpenuhi
function estimasiSelesai(g) {
  if (!g.waktu_mulai) return "Menghitung...";

  const berjalan = Math.max(0, (Date.now() + selisihWaktu - g.waktu_mulai) / 1000);
  const pk = petakListGlobal.find(p => p.nomor === g.petak);
  const persen = pk ? (pk.persen || 0) : 0;

  // tahap akhir: setelah sensor mencapai batas, alat masih butuh ± 3 detik konfirmasi
  if (persen >= 99) return "Hampir selesai (± 3 detik)";

  // durasi dasar milik petak ini sendiri
  const lalu = riwayatGlobal.filter(r => r.petak === g.petak && r.durasi > 0).slice(0, 5);
  let dasar = null;
  if (lalu.length > 0) dasar = lalu.reduce((a, r) => a + r.durasi, 0) / lalu.length;
  else if (DURASI_AWAL_DETIK[g.petak]) dasar = DURASI_AWAL_DETIK[g.petak];

  const sisaDasar = (dasar !== null && dasar - berjalan > 0) ? dasar - berjalan : null;

  let sisaProgres = null;
  if (persen >= 10 && persen <= 98 && berjalan >= 2) {
    const model = regresiLinear(titikProgres.data);
    if (model && model.b > 0.01) {
      const tPenuh = (100 - model.a) / model.b;   // detik sejak mulai saat persen = 100
      const sisaModel = tPenuh - berjalan;
      if (sisaModel > 0) sisaProgres = sisaModel;
    }
    if (sisaProgres === null) sisaProgres = berjalan * (100 - persen) / persen;  // cadangan
  }

  let sisa;
  if (sisaDasar !== null && sisaProgres !== null) sisa = (sisaDasar + sisaProgres) / 2;
  else if (sisaProgres !== null) sisa = sisaProgres;
  else if (sisaDasar !== null) sisa = sisaDasar;
  else return dasar !== null ? "Lebih lama dari biasanya" : "Menghitung...";

  sisa = Math.max(1, Math.round(sisa));
  if (sisa < 60) return `± ${sisa} detik lagi`;
  return `± ${Math.floor(sisa / 60)} mnt ${sisa % 60} dtk lagi`;
}

function renderGiliranAktif(g) {
  const petakList = petakListGlobal;
  const titleEl = document.querySelector(".giliran-title");
  const descEl = document.querySelector(".giliran-desc");
  const valueEls = document.querySelectorAll(".giliran-info-value");

  giliranAktifGlobal = g || null;

  //Regresi Linear
  catatTitikProgres(g);

  if (!g) {
    titleEl.textContent = "Tidak ada giliran yang berjalan";
    descEl.textContent = "Sistem sedang menunggu antrian berikutnya";
    valueEls[0].textContent = "-";
    valueEls[1].textContent = "-";
    return;
  }

  const pk = petakList.find(p => p.nomor === g.petak);
  const berikutnya = petakList.find(p => (p.status || "menunggu") === "menunggu" && p.nomor !== g.petak);

  titleEl.textContent = `Petak ${g.petak} - ${pk && pk.pemilik ? pk.pemilik : "-"}`;
  descEl.textContent = `Dimulai ${formatJam(g.waktu_mulai)} - sedang mengisi menuju batas ideal`;
  valueEls[0].textContent = estimasiSelesai(g);
  valueEls[1].textContent = berikutnya
    ? `${berikutnya.pemilik || "-"} (Petak ${berikutnya.nomor})`
    : "-";
}

// hitung mundur estimasi tiap 1 detik (data dari Firebase baru masuk tiap 3 detik)
setInterval(() => {
  if (!giliranAktifGlobal) return;
  const el = document.querySelector(".giliran-info-value");
  if (el) el.textContent = estimasiSelesai(giliranAktifGlobal);
}, 1000);

// ------------------------------------------------------------
// Panel "Kondisi Saluran Utama"
// ------------------------------------------------------------
function renderKondisiSaluran(k) {
  const card = document.querySelector(".card-saluran");
  if (!k) return;

  const rows = card.querySelectorAll(".row-line .value");
  rows[0].textContent = `${Number(k.debit_lpm || 0).toFixed(1)} L/menit`;
  rows[1].textContent = k.status_pompa === "menyala" ? "Menyala" : "Mati";
  rows[1].className = "value" + (k.status_pompa === "menyala" ? " value-green" : "");
  rows[2].textContent = `Siklus ${k.siklus_ke || 0}${k.urutan_siklus ? " - urutan " + k.urutan_siklus : ""}`;

  const warningBox = card.querySelector(".warning-box");
  if (k.catatan) {
    warningBox.textContent = k.catatan;
    warningBox.style.display = "";
  } else {
    warningBox.style.display = "none";
  }
}

// ------------------------------------------------------------
// Tabel "Riwayat Giliran Terbaru" (4 terakhir, semua petak)
// ------------------------------------------------------------
function renderRiwayat() {
  const table = document.querySelector(".card-riwayat table");
  const rows = table.querySelectorAll("tr:not(:first-child)");
  rows.forEach(r => r.remove());

  riwayatGlobal.slice(0, 4).forEach(r => {
    const mulai = r.selesai - r.durasi * 1000;
    const tr = document.createElement("tr");
    tr.innerHTML = `
      <td>Petak ${r.petak}</td>
      <td>${esc(namaPemilik(r.petak))}</td>
      <td>${formatJam(mulai)}</td>
      <td>${formatJam(r.selesai)}</td>
      <td>${r.durasi} dtk</td>
      <td>${r.liter.toFixed(2)} L</td>
      <td>${r.debit.toFixed(1)} L/mnt</td>
    `;
    table.appendChild(tr);
  });
}
// ------------------------------------------------------------
// Deteksi anomali pengisian (statistik robust: median dan MAD)
// Tiap petak dibandingkan dengan pola normalnya sendiri.
// ------------------------------------------------------------
const BATAS_LITER_MIN = 0.1;   // di bawah ini dianggap air tidak terukur
const AMBANG_Z = 3.5;          // makin besar makin longgar
const MIN_DATA_POLA = 5;       // minimal catatan normal per petak agar pola dipakai
const BATAS_DURASI_MIN = 30;   // durasi (dtk) minimal agar dianggap terlalu lama

function median(arr) {
  if (!arr.length) return 0;
  const s = [...arr].sort((a, b) => a - b);
  const m = s.length >> 1;
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
}

// skor penyimpangan robust: seberapa jauh nilai dari median, dalam satuan MAD
function skorRobust(nilai, data, lantaiMad) {
  const m = median(data);
  const mad = Math.max(median(data.map(x => Math.abs(x - m))), lantaiMad);
  return { z: 0.6745 * (nilai - m) / mad, median: m };
}

let anomaliTerbuka = false;   // status tombol "lihat lainnya"
const ANOMALI_AWAL = 3;       // jumlah anomali yang langsung tampil

function deteksiAnomali(daftar) {
  const pola = {};
  [1, 2, 3, 4].forEach(p => {
    const normal = daftar.filter(r => r.petak === p && r.liter >= BATAS_LITER_MIN);
    pola[p] = { durasi: normal.map(r => r.durasi), debit: normal.map(r => r.debit) };
  });

  const hasil = [];
  daftar.forEach(r => {
    const alasan = [];   // tiap alasan: { jenis, teks }
    if (r.liter < BATAS_LITER_MIN) {
      alasan.push({ jenis: "air", teks: `Air hampir tidak terukur (${r.liter.toFixed(2)} L). Cek flow sensor, pompa, atau selang.` });
    } else {
      const pl = pola[r.petak];
      if (pl && pl.durasi.length >= MIN_DATA_POLA) {
        const d = skorRobust(r.durasi, pl.durasi, 1);
        if (d.z > AMBANG_Z && r.durasi >= Math.max(3 * d.median, BATAS_DURASI_MIN)) {
          alasan.push({ jenis: "durasi", teks: `Durasi ${r.durasi} dtk jauh lebih lama dari biasanya (sekitar ${Math.round(d.median)} dtk). Cek sensor level atau aliran air.` });
        }
        const q = skorRobust(r.debit, pl.debit, Math.max(0.1 * median(pl.debit), 1));
        if (Math.abs(q.z) > AMBANG_Z) {
          alasan.push({ jenis: "debit", teks: `Debit ${r.debit.toFixed(1)} L/mnt ${q.z > 0 ? "jauh di atas" : "jauh di bawah"} biasanya (sekitar ${q.median.toFixed(1)} L/mnt).` });
        }
      }
    }
    if (alasan.length) hasil.push({ ...r, alasan });
  });
  return hasil;   // terbaru di atas
}

const NAMA_JENIS = { air: "Air tidak terukur", durasi: "Durasi terlalu lama", debit: "Debit menyimpang" };

function itemAnomaliHtml(r) {
  const jenis = r.alasan[0].jenis;   // jenis utama menentukan warna kartu
  return `
    <div class="anomali-item jenis-${jenis}">
      <div class="anomali-atas">
        <span class="anomali-judul">Petak ${r.petak} (${esc(namaPemilik(r.petak))})</span>
        <span class="anomali-waktu">${formatTanggalJam(r.selesai)}</span>
      </div>
      <div class="anomali-badges">${r.alasan.map(a => `<span class="badge-jenis badge-${a.jenis}">${NAMA_JENIS[a.jenis]}</span>`).join("")}</div>
      <div class="anomali-isi">${r.alasan.map(a => esc(a.teks)).join("<br>")}</div>
    </div>`;
}

function toggleAnomali() {
  anomaliTerbuka = !anomaliTerbuka;
  renderAnomali();
}

function renderAnomali() {
  const ringkas = document.getElementById("anomali-ringkas");
  const daftarEl = document.getElementById("anomali-daftar");
  if (!ringkas || !daftarEl) return;

  const anomali = deteksiAnomali(riwayatGlobal);
  const total = riwayatGlobal.length;

  if (total === 0) {
    ringkas.innerHTML = "";
    daftarEl.innerHTML = `<div class="kosong">Belum ada riwayat untuk dianalisis.</div>`;
    return;
  }

  if (!anomali.length) {
    ringkas.innerHTML = `
      <div class="anomali-banner aman">
        <div class="banner-angka">0</div>
        <div><div class="banner-judul">Semua pengisian normal</div>
        <div class="banner-sub">${total} pengisian dianalisis, tidak ada yang menyimpang dari pola tiap petak.</div></div>
      </div>`;
    daftarEl.innerHTML = "";
    return;
  }

  ringkas.innerHTML = `
    <div class="anomali-banner ada">
      <div class="banner-angka">${anomali.length}</div>
      <div><div class="banner-judul">Anomali terdeteksi</div>
      <div class="banner-sub">dari ${total} pengisian terakhir. Periksa flow sensor, pompa, selang, atau sensor level.</div></div>
    </div>`;

  const tampil = anomaliTerbuka ? anomali : anomali.slice(0, ANOMALI_AWAL);
  const sisa = anomali.length - ANOMALI_AWAL;
  let html = tampil.map(itemAnomaliHtml).join("");
  if (sisa > 0) {
    html += `<button type="button" class="anomali-toggle" onclick="toggleAnomali()">
      ${anomaliTerbuka ? "Sembunyikan" : `Lihat ${sisa} anomali lainnya`}
    </button>`;
  }
  daftarEl.innerHTML = html;
}


// ------------------------------------------------------------
// Kartu "Riwayat Debit Air per Petak"
// ------------------------------------------------------------
function renderRiwayatDebit() {
  const tab = document.getElementById("tab-debit");
  const ringkas = document.getElementById("debit-ringkas");
  const chart = document.getElementById("debit-chart");
  const tabel = document.getElementById("tabel-debit");

  // tab pilihan petak
  const pilihan = ["semua", ...petakListGlobal.map(p => p.nomor)];
  if (!pilihan.includes(filterDebit)) filterDebit = "semua";
  tab.innerHTML = pilihan.map(n =>
    `<button type="button" class="tab-btn${n === filterDebit ? " aktif" : ""}" data-petak="${n}">${n === "semua" ? "Semua petak" : "Petak " + n}</button>`
  ).join("");

  const data = riwayatGlobal.filter(r => filterDebit === "semua" || r.petak === filterDebit);

  if (data.length === 0) {
    ringkas.innerHTML = "";
    chart.innerHTML = `<div class="kosong">Belum ada riwayat debit. Data muncul setelah satu petak selesai diisi.</div>`;
    tabel.innerHTML = "";
    return;
  }

  // ringkasan
  const debits = data.map(r => r.debit);
  const rata = debits.reduce((a, b) => a + b, 0) / debits.length;
  const tertinggi = Math.max(...debits);
  const totalLiter = data.reduce((a, r) => a + r.liter, 0);
  ringkas.innerHTML = `
    <div class="ringkas-item"><span>Rata-rata debit</span><b>${rata.toFixed(1)} L/mnt</b></div>
    <div class="ringkas-item"><span>Debit tertinggi</span><b>${tertinggi.toFixed(1)} L/mnt</b></div>
    <div class="ringkas-item"><span>Total air</span><b>${totalLiter.toFixed(1)} L</b></div>
    <div class="ringkas-item"><span>Jumlah pengisian</span><b>${data.length}x</b></div>
  `;

  // grafik batang: pengisian terbaru di kanan
  const tampil = data.slice(0, JUMLAH_BARIS_DEBIT);
  const maks = Math.max(...tampil.map(r => r.debit), 0.1);
  chart.innerHTML = tampil.slice().reverse().map(r => {
    const h = Math.max(3, Math.round((r.debit / maks) * 90));
    const lbl = (filterDebit === "semua" ? `P${r.petak} ` : "") + formatJam(r.selesai);
    return `
      <div class="bar-item" title="Petak ${r.petak} - ${formatTanggalJam(r.selesai)} - ${r.debit.toFixed(1)} L/mnt">
        <div class="bar-val">${r.debit.toFixed(1)}</div>
        <div class="bar" style="height:${h}px"></div>
        <div class="bar-lbl">${lbl}</div>
      </div>`;
  }).join("");

  // tabel
  tabel.innerHTML = `
    <tr><th>Waktu selesai</th><th>Petak</th><th>Pemilik</th><th>Durasi</th><th>Air</th><th>Debit rata-rata</th></tr>
    ${tampil.map(r => `
      <tr>
        <td>${formatTanggalJam(r.selesai)}</td>
        <td>Petak ${r.petak}</td>
        <td>${esc(namaPemilik(r.petak))}</td>
        <td>${r.durasi} dtk</td>
        <td>${r.liter.toFixed(2)} L</td>
        <td>${r.debit.toFixed(1)} L/mnt</td>
      </tr>`).join("")}
  `;
}

document.getElementById("tab-debit").addEventListener("click", (e) => {
  const btn = e.target.closest("[data-petak]");
  if (!btn) return;
  filterDebit = btn.dataset.petak === "semua" ? "semua" : parseInt(btn.dataset.petak, 10);
  renderRiwayatDebit();
});

// ------------------------------------------------------------
// JADWAL GILIRAN PETANI
// Urutan diacak tiap minggu, tapi adil: dalam satu blok N minggu
// (N = jumlah petak), tiap petak mendapat giliran ke-1, ke-2, ... ke-N
// tepat satu kali (kotak latin acak). Acaknya memakai seed tetap, jadi
// jadwal sama di semua perangkat dan tidak berubah saat halaman dimuat ulang.
// ------------------------------------------------------------
const SENIN_ACUAN = Date.UTC(2024, 0, 1);   // Senin, 1 Januari 2024 (acuan hitung minggu)
const MS_MINGGU = 7 * 24 * 3600 * 1000;
const BULAN = ["Jan", "Feb", "Mar", "Apr", "Mei", "Jun", "Jul", "Agu", "Sep", "Okt", "Nov", "Des"];

// pengacak dengan seed tetap (mulberry32)
function pengacak(seed) {
  let a = seed >>> 0;
  return function () {
    a = (a + 0x6D2B79F5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function acak(arr, rnd) {
  const a = arr.slice();
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(rnd() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}

// jadwal satu blok: daftar N minggu, tiap minggu berisi urutan N petak
function jadwalBlok(blok, nomorList) {
  const n = nomorList.length;
  const rnd = pengacak(blok * 7919 + n * 104729 + 12345);
  const simbol = acak(nomorList, rnd);
  const kolom = acak([...Array(n).keys()], rnd);
  const baris = acak([...Array(n).keys()], rnd);
  return baris.map(b => kolom.map(k => simbol[(b + k) % n]));
}

function jadwalMinggu(indeksMinggu, nomorList) {
  const n = nomorList.length;
  const blok = Math.floor(indeksMinggu / n);
  const posisi = indeksMinggu - blok * n;
  return jadwalBlok(blok, nomorList)[posisi];
}

function seninMingguIni() {
  const d = new Date();
  const hari = (d.getDay() + 6) % 7;   // Senin = 0
  return new Date(d.getFullYear(), d.getMonth(), d.getDate() - hari);
}

function indeksMinggu(senin) {
  const utc = Date.UTC(senin.getFullYear(), senin.getMonth(), senin.getDate());
  return Math.round((utc - SENIN_ACUAN) / MS_MINGGU);
}

const tglPendek = (d) => `${d.getDate()} ${BULAN[d.getMonth()]}`;

function renderJadwal() {
  const kotak = document.getElementById("jadwal-isi");
  const nomorList = petakListGlobal.map(p => p.nomor);

  if (nomorList.length === 0) {
    kotak.innerHTML = `<div class="kosong">${dataTermuat
      ? "Belum ada petak. Nyalakan alat atau tambah petak di halaman Dashboard."
      : "Memuat jadwal..."}</div>`;
    return;
  }

  const n = nomorList.length;
  const senin0 = seninMingguIni();
  const idx0 = indeksMinggu(senin0);

  const minggu = [];
  for (let i = 0; i < JUMLAH_MINGGU_TAMPIL; i++) {
    const awal = new Date(senin0.getFullYear(), senin0.getMonth(), senin0.getDate() + i * 7);
    const akhir = new Date(awal.getFullYear(), awal.getMonth(), awal.getDate() + 6);
    minggu.push({ awal, akhir, urutan: jadwalMinggu(idx0 + i, nomorList) });
  }

  const pemilik = (nomor) => {
    const x = namaPemilik(nomor);
    return x === "-" ? "Belum ada pemilik" : esc(x);
  };
  const rentang = (m) => `${tglPendek(m.awal)} – ${tglPendek(m.akhir)} ${m.akhir.getFullYear()}`;
  const labelMinggu = (i) => i === 0 ? "Minggu ini" : (i === 1 ? "Minggu depan" : `${i} minggu lagi`);

  const chips = minggu[0].urutan.map((nomor, k) => `
    <div class="giliran-chip">
      <div class="chip-no">${k + 1}</div>
      <div><b>Petak ${nomor}</b><span>${pemilik(nomor)}</span></div>
    </div>`).join("");

  const kepala = minggu[0].urutan.map((_, k) => `<th>Giliran ke-${k + 1}</th>`).join("");

  const isi = minggu.map((m, i) => `
    <tr class="${i === 0 ? "minggu-ini" : ""}">
      <td>${i === 0 ? `<span class="badge" style="background:var(--teal);color:#fff">Minggu ini</span>` : labelMinggu(i)}</td>
      <td>${rentang(m)}</td>
      ${m.urutan.map(nomor => `<td><b>Petak ${nomor}</b><small>${pemilik(nomor)}</small></td>`).join("")}
    </tr>`).join("");

  kotak.innerHTML = `
    <div class="jadwal-catatan">
      Urutan giliran diacak setiap minggu, tetapi tetap adil: dalam setiap ${n} minggu,
      tiap petak mendapat giliran ke-1 sampai ke-${n} tepat satu kali.
    </div>

    <div class="jadwal-sekarang">
      <div class="jadwal-sekarang-judul">Giliran minggu ini (${rentang(minggu[0])})</div>
      <div class="jadwal-urutan">${chips}</div>
    </div>

    <div class="jadwal-tabel-wrap">
      <table class="jadwal-tabel">
        <tr><th>Minggu</th><th>Tanggal</th>${kepala}</tr>
        ${isi}
      </table>
    </div>
  `;
}

// ------------------------------------------------------------
// Modal tambah / edit petak
// ------------------------------------------------------------
const overlay = document.getElementById("modal-overlay");
const formPetak = document.getElementById("form-petak");

function bukaForm(mode, p) {
  modeForm = mode;
  formPetak.reset();

  const inputNomor = document.getElementById("petak-ke");
  document.getElementById("modal-title").textContent =
    mode === "edit" ? `Edit Petak ${p.nomor}` : "Tambah Petak Sawah";
  document.getElementById("modal-subtitle").textContent =
    mode === "edit" ? "Ubah data pemilik petak ini" : "Daftarkan petak baru ke sistem penjadwalan giliran";

  if (mode === "edit") {
    inputNomor.value = p.nomor;
    document.getElementById("nama-pemilik").value = p.pemilik || "";
    document.getElementById("ukuran-sawah").value = p.luas_m2 ?? "";
    document.getElementById("kebutuhan-air").value = p.kebutuhan_air_liter ?? "";
    inputNomor.disabled = true;     // nomor petak tidak boleh diubah
  } else {
    inputNomor.disabled = false;
  }
  overlay.classList.add("open");
}

document.getElementById("btn-open-form").addEventListener("click", () => bukaForm("tambah"));
document.getElementById("btn-cancel").addEventListener("click", () => overlay.classList.remove("open"));
overlay.addEventListener("click", (e) => { if (e.target === overlay) overlay.classList.remove("open"); });

formPetak.addEventListener("submit", async (e) => {
  e.preventDefault();

  const submitBtn = e.target.querySelector("button[type=submit]");
  submitBtn.disabled = true;
  submitBtn.textContent = "Menyimpan...";

  const nama   = document.getElementById("nama-pemilik").value.trim();
  const nomor  = parseInt(document.getElementById("petak-ke").value, 10);
  const luas   = parseFloat(document.getElementById("ukuran-sawah").value);
  const kebStr = document.getElementById("kebutuhan-air").value;
  const kebutuhan = kebStr === "" ? Math.round(luas * 2.5 * 100) / 100 : parseFloat(kebStr);

  try {
    if (modeForm === "tambah") {
      // cek nomor petak belum punya pemilik
      const cek = await ambilJson(`/sigati/petak/p${nomor}/pemilik.json`);
      if (cek) {
        alert(`Petak ke-${nomor} sudah terdaftar. Gunakan tombol Edit di kartunya.`);
        return;
      }
    }

    // PATCH: hanya menulis data pemilik, tidak menimpa status dari alat
    const res = await fetch(`${DB_URL}/sigati/petak/p${nomor}.json`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ pemilik: nama, luas_m2: luas, kebutuhan_air_liter: kebutuhan }),
    });
    if (!res.ok) throw new Error("status " + res.status);

    overlay.classList.remove("open");
    await loadDashboard();
  } catch (err) {
    console.error(err);
    alert("Gagal menyimpan petak. Cek koneksi internet dan DB_URL.");
  } finally {
    submitBtn.disabled = false;
    submitBtn.textContent = "Simpan Petak";
  }
});

// ------------------------------------------------------------
// Mulai: tampilkan halaman sesuai alamat, sinkron jam, muat data, segarkan tiap 3 detik
// ------------------------------------------------------------
tampilkanHalaman();
sinkronWaktu();
setInterval(sinkronWaktu, 10 * 60 * 1000);   // sinkron ulang jam tiap 10 menit
loadDashboard();
setInterval(loadDashboard, 3000);
document.addEventListener("visibilitychange", () => {
  if (!document.hidden) loadDashboard();   // segarkan saat tab kembali aktif
});