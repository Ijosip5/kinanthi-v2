import './style.css'
import '@fontsource/raleway/400.css'
import '@fontsource/raleway/500.css'
import '@fontsource/raleway/600.css'
import '@fontsource/raleway/700.css'
import pituturData from './data/pitutur.json'
import { detectOnce, loadModels, startCamera } from './faceDetector.js'

const PITUTUR_BASE_MS = 10000
const PITUTUR_PER_WORD_MS = 600
const PITUTUR_MIN_MS = 30000
const PITUTUR_MAX_MS = 45000
const REVEAL_DELAYS = {
  heading: 0,
  chip: 0,
  opening: 1500,
  pitutur: 4000,
  reflection: 15000,
}

const app = document.querySelector('#app')
const screenIds = ['cermin', 'capture', 'analysis', 'pitutur', 'closing']
const viewportDebugEnabled = new URLSearchParams(window.location.search).get('debug') === '1'
const emotionLabels = {
  senang: 'Senang',
  tenang: 'Tenang',
  sedih: 'Sedih/lelah',
  tegang: 'Tegang/kesal',
}
const ageLabels = {
  'anak/remaja': 'Anak/remaja',
  'dewasa muda': 'Dewasa muda',
  dewasa: 'Dewasa',
}

let screenToken = 0
let currentScreen = 'cermin'
let screenTimers = new Set()
let stream = null
let cameraReady = false
let cameraFailed = false
let modelsReady = false
let modelsFailed = false
let detectorFailed = false
let detectorBusy = false
let detectorLoop = null
let videoEl = null
let captureSamples = []
let sessionResult = null
let selectedPitutur = null
let lastPituturId = null
let objectUrls = []
let photoUrl = null
let photoToken = 0
const captureCanvases = []
let stableAccumulatedMs = 0
let stableLastSeenAt = null
let stableMissingSince = null
let captureCountdownActive = false
let captureMissingSince = null
let departureLock = false
let faceAbsentSince = null
let manualFallbackMessage = ''
let analysisReady = false
let departureReady = false
let trackingFrameId = null
let trackingObserver = null
let trackingDetection = null
let trackingBox = null
let trackingOpacity = 0
let trackingLastSeenAt = 0

function updateViewportDebug() {
  const panel = document.querySelector('#viewport-debug')
  if (!panel) return

  panel.textContent = [
    `viewport: ${window.innerWidth} × ${window.innerHeight}`,
    `devicePixelRatio: ${window.devicePixelRatio}`,
    `max-width: 899px: ${window.matchMedia('(max-width: 899px)').matches}`,
    `portrait: ${window.matchMedia('(orientation: portrait)').matches}`,
  ].join(' | ')
}

const screens = [
  {
    id: 'cermin',
    label: 'Cermin',
    render: () => `
      <main class="screen-main notice-main">
        <div class="screen-heading">
          <h1>Cermin yang menuntun, bukan menilai.</h1>
          <p id="mirror-subtitle">${cameraReady ? 'Berdirilah di depan cermin.' : 'Menyalakan kamera...'}</p>
        </div>
        <div class="notice-layout">
          <div class="notice-preview-stack">
            ${cameraPreview('PRATINJAU CERMIN', 'cermin')}
            <p class="notice-preview-caption">Pratinjau langsung · hanya di perangkat ini</p>
          </div>
          <div class="notice-details">
            <section class="info-card privacy-card">
              <span class="teal-chip"><span class="chip-dot"></span>Privasi Anda, tetap milik Anda</span>
              <ul class="privacy-list">
                <li><span>01</span><div><h2>Diproses di perangkat ini</h2><p>Seluruh proses berlangsung lokal di browser.</p></div></li>
                <li><span>02</span><div><h2>Tidak disimpan atau diunggah</h2><p>Tidak ada foto atau video yang dikirim ke server.</p></div></li>
                <li><span>03</span><div><h2>Tanpa pengenalan identitas</h2><p>Cermin tidak mencari tahu siapa Anda.</p></div></li>
              </ul>
            </section>
            <div class="notice-actions">
              ${nextButton('Mulai', 1, 'mirror-start-button')}
              <div class="manual-fallback" id="manual-fallback" hidden>
                <p class="manual-message" id="manual-message"></p>
                <button class="text-button" type="button" data-show-manual>
                  Lanjutkan tanpa kamera (pilih manual)
                </button>
                <div class="manual-choices" hidden>${manualChoiceButtons()}</div>
              </div>
            </div>
          </div>
        </div>
      </main>
    `,
  },
  {
    id: 'capture',
    label: 'Ambil jeda',
    render: () => `
      <main class="screen-main capture-main">
        <div class="screen-heading">
          <h1>Ambil jeda. Jadilah diri Anda.</h1>
          <p>Tetap di posisi yang nyaman...</p>
        </div>
        <div class="capture-layout">
          ${cameraPreview(
            'HANYA DI PERANGKAT INI',
            'capture',
            'capture-placeholder',
            '<div class="camera-countdown-overlay" id="countdown-overlay">3</div>',
          )}
          <div class="capture-instructions">
            <p class="orange-label">SEBUAH JEDA, BUKAN POSE</p>
            <p class="capture-quote">Tidak perlu tersenyum.<br />Cukup hadir apa adanya.</p>
            <div class="countdown-pills" aria-label="Hitung mundur 3, 2, 1">
              <span class="countdown-pill active" data-count="3">3</span>
              <span class="countdown-pill" data-count="2">2</span>
              <span class="countdown-pill" data-count="1">1</span>
            </div>
            <div class="capture-thumb" data-photo-box>
              <img data-session-photo alt="Foto ditangkap sementara" hidden />
              <span data-photo-placeholder>PRATINJAU SEMENTARA</span>
            </div>
            <p class="thumb-caption">Foto ditangkap sementara<br /><small>Dihapus saat sesi berakhir.</small></p>
            ${nextButton('Lanjutkan', 2)}
          </div>
        </div>
      </main>
    `,
  },
  {
    id: 'analysis',
    label: 'Membaca pola',
    render: () => `
      <main class="screen-main analysis-main">
        <div class="screen-heading">
          <h1>Membaca pola, bukan menilai diri.</h1>
          <p>Beri cermin sejenak untuk merangkai pitutur yang dapat menemani Anda.</p>
        </div>
        <div class="analysis-layout">
          <div class="visual-placeholder analysis-placeholder" data-photo-box aria-label="Potret sementara">
            <span class="placeholder-label">POTRET SEMENTARA</span>
            <img data-session-photo alt="Potret sementara" hidden />
            <span class="placeholder-orbit" aria-hidden="true"></span>
            <span class="placeholder-center" data-photo-placeholder aria-hidden="true">K</span>
          </div>
          <div class="analysis-results">
            <section class="info-card result-card">
              <div class="result-title"><span>01</span><div><h2>Membaca pola ekspresi wajah</h2><p>Setiap ekspresi punya banyak kemungkinan cerita.</p></div></div>
              <div class="result-chips">
                <span class="result-chip" data-expression="senang">Senang</span>
                <span class="result-chip selected" data-expression="tenang">Tenang</span>
                <span class="result-chip" data-expression="sedih">Sedih/lelah</span>
                <span class="result-chip" data-expression="tegang">Tegang/kesal</span>
              </div>
              <p class="result-status">Pola awal terbaca · masih merangkai konteks</p>
            </section>
            <section class="info-card result-card age-card">
              <div class="result-title"><span>02</span><div><h2>Memperkirakan kelompok usia</h2><p>Kelompok umum, bukan usia pasti.</p></div></div>
              <div class="result-chips age-chips">
                <span class="result-chip" data-age-group="anak/remaja">Anak/remaja</span>
                <span class="result-chip selected" data-age-group="dewasa muda">Dewasa muda</span>
                <span class="result-chip" data-age-group="dewasa">Dewasa</span>
              </div>
              <div class="teal-meter"><span></span></div>
            </section>
            <p class="analysis-note">Pembacaan pola ini bukan label mutlak atas perasaan atau usia Anda.</p>
            ${nextButton('Lanjutkan', 3)}
          </div>
        </div>
      </main>
    `,
  },
  {
    id: 'pitutur',
    label: 'Pitutur Jawa',
    render: renderPitutur,
  },
  {
    id: 'closing',
    label: 'Sampai jumpa',
    render: () => `
      <main class="screen-main closing-main">
        <span class="closing-ornament" aria-hidden="true">✳</span>
        <p class="orange-label">SESI SELESAI · MAKNA TETAP BERSAMA ANDA</p>
        <h1>Makna sepenuhnya<br />ada di tangan Anda.</h1>
        <p class="closing-description">Terima kasih telah bercermin bersama Kinanthi.</p>
        ${nextButton('Mulai Ulang untuk Pengunjung Baru', 0)}
        <p class="closing-note">Data sesi sementara telah dihapus. Cermin siap untuk cerita berikutnya.</p>
      </main>
    `,
  },
]

function nextButton(label, targetIndex, className = '') {
  return `
    <button class="button button-yellow ${className}" data-next="${targetIndex}">
      <span class="fill" aria-hidden="true"></span>
      <span class="button-content">${label}<span class="button-arrow" aria-hidden="true">→</span></span>
    </button>
  `
}

function manualChoiceButtons() {
  return Object.entries(emotionLabels)
    .map(([group, label]) => `<button class="text-button" type="button" data-manual-group="${group}">${label}</button>`)
    .join('')
}

function renderPitutur() {
  const groupName = sessionResult?.expressionGroup ?? 'tenang'
  const group = pituturData[groupName] ?? pituturData.tenang
  const item = selectedPitutur ?? group.pitutur[0]
  const context = [
    emotionLabels[groupName],
    sessionResult?.ageGroup ? ageLabels[sessionResult.ageGroup] : null,
  ].filter(Boolean).join(' · ')

  return `
    <main class="screen-main pitutur-main">
      <div class="pitutur-heading reveal" style="--delay: ${REVEAL_DELAYS.heading}ms">
        <h1>Sebuah pitutur untuk Anda.</h1>
        <div class="photo-placeholder" data-photo-box>
          <img data-session-photo alt="Foto sementara" hidden />
          <span data-photo-placeholder>Foto<br />sementara</span>
          <button class="photo-hide" type="button" data-hide-photo aria-label="Sembunyikan foto">×</button>
        </div>
      </div>
      <div class="pitutur-context reveal" style="--delay: ${REVEAL_DELAYS.chip}ms">
        <span class="teal-chip">${context}</span>
        <span class="context-note">Konteks perkiraan, bukan definisi diri.</span>
      </div>
      <section class="opening-row reveal" style="--delay: ${REVEAL_DELAYS.opening}ms">
        <p class="section-marker orange-label">02 · NARASI<br />REFLEKTIF</p>
        <p class="opening-copy">${group.pembuka}</p>
      </section>
      <section class="pitutur-card reveal" style="--delay: ${REVEAL_DELAYS.pitutur}ms">
        <p class="section-marker">03 · PITUTUR JAWA</p>
        <div class="pitutur-card-content">
          <h2>${item.jawa}</h2>
          ${item.arti ? `<p class="pitutur-meaning">${item.arti}</p>` : ''}
          <p class="pitutur-wisdom">${item.makna}</p>
        </div>
        <span class="card-ornament" aria-hidden="true">✳</span>
      </section>
      <section class="reflection-row reveal" style="--delay: ${REVEAL_DELAYS.reflection}ms">
        <p class="section-marker teal-label">04 · PEMAKNAAN<br />& RENUNGAN</p>
        <p class="reflection-copy">${group.renungan}</p>
      </section>
      <div class="pitutur-actions">
        <p>Simpan maknanya. Lepaskan sisanya.</p>
        ${nextButton('Selesai & Tutup Sesi', 4)}
      </div>
    </main>
  `
}

function cameraPreview(label, viewName, className = '', overlay = '') {
  const statusText = cameraFailed ? 'Kamera tidak tersedia' : 'Menyalakan kamera...'
  return `
    <div class="visual-placeholder camera-placeholder ${className}" data-camera-box>
      <video
        class="camera-preview camera-video"
        data-camera-view="${viewName}"
        autoplay muted playsinline
        aria-label="Pratinjau kamera"
      ></video>
      <canvas class="face-overlay" data-face-overlay="${viewName}" aria-hidden="true"></canvas>
      <span class="placeholder-label">${label}</span>
      <span class="camera-state" data-camera-status="${viewName}">${statusText}</span>
      ${overlay}
    </div>
  `
}

function footer(screen, index) {
  return `
    <footer class="screen-footer">
      <p class="footer-tag">PITUTUR JAWA · RUANG UNTUK BERCERMIN</p>
      <div class="progress-dots" aria-label="Layar ${index + 1} dari ${screens.length}">
        ${screens.map((_, dotIndex) => `<span class="progress-dot ${dotIndex === index ? 'active' : ''}"></span>`).join('')}
      </div>
      <div class="page-meta"><span>${String(index + 1).padStart(2, '0')} / ${String(screens.length).padStart(2, '0')}</span><span>${screen.label}</span></div>
    </footer>
  `
}

function cancelScreenTimers() {
  for (const cancel of [...screenTimers]) cancel()
  screenTimers.clear()
  clearProgress()
}

function scheduleTimeout(duration, token, callback) {
  let timerId
  const cancel = () => {
    window.clearTimeout(timerId)
    screenTimers.delete(cancel)
  }
  timerId = window.setTimeout(() => {
    screenTimers.delete(cancel)
    if (token === screenToken) callback()
  }, duration)
  screenTimers.add(cancel)
}

function scheduleInterval(duration, token, callback) {
  let timerId
  const cancel = () => {
    window.clearInterval(timerId)
    screenTimers.delete(cancel)
  }
  timerId = window.setInterval(() => {
    if (token !== screenToken) {
      cancel()
      return
    }
    callback(cancel)
  }, duration)
  screenTimers.add(cancel)
}

function startProgress(duration) {
  const fill = app.querySelector('.button-yellow .fill')
  if (!fill) return
  fill.style.setProperty('--dur', `${duration}ms`)
  fill.classList.remove('is-running')
  void fill.offsetWidth
  fill.classList.add('is-running')
}

function clearProgress() {
  app.querySelectorAll('.fill.is-running').forEach((fill) => fill.classList.remove('is-running'))
}

function wipeSession() {
  document.querySelectorAll('canvas').forEach((canvas) => {
    const context = canvas.getContext('2d')
    context?.clearRect(0, 0, canvas.width, canvas.height)
  })
  photoToken += 1
  objectUrls.forEach((url) => URL.revokeObjectURL(url))
  objectUrls = []
  photoUrl = null
  app.querySelectorAll('img[data-session-photo]').forEach((image) => {
    image.removeAttribute('src')
    image.hidden = true
  })
  captureCanvases.splice(0).forEach((canvas) => {
    const context = canvas.getContext('2d')
    context?.clearRect(0, 0, canvas.width, canvas.height)
    canvas.width = 0
    canvas.height = 0
  })
  captureSamples = []
  sessionResult = null
  selectedPitutur = null
  stableAccumulatedMs = 0
  stableLastSeenAt = null
  stableMissingSince = null
  captureCountdownActive = false
  captureMissingSince = null
  analysisReady = false
}

function refreshPhotoDisplays() {
  app.querySelectorAll('img[data-session-photo]').forEach((image) => {
    const box = image.closest('[data-photo-box]')
    if (photoUrl) {
      image.src = photoUrl
      image.hidden = false
    } else {
      image.removeAttribute('src')
      image.hidden = true
    }
    box?.classList.toggle('has-photo', Boolean(photoUrl))
    const placeholderText = box?.querySelector('[data-photo-placeholder]')
    if (placeholderText) placeholderText.hidden = Boolean(photoUrl)
    const hideButton = box?.querySelector('[data-hide-photo]')
    if (hideButton) hideButton.hidden = !photoUrl
  })
}

function captureSnapshot() {
  if (!videoEl?.videoWidth || !videoEl.videoHeight) return

  photoToken += 1
  const token = photoToken
  objectUrls.forEach((url) => URL.revokeObjectURL(url))
  objectUrls = []
  photoUrl = null

  const scale = Math.min(1, 640 / Math.max(videoEl.videoWidth, videoEl.videoHeight))
  const canvas = document.createElement('canvas')
  canvas.width = Math.round(videoEl.videoWidth * scale)
  canvas.height = Math.round(videoEl.videoHeight * scale)
  captureCanvases.push(canvas)

  const context = canvas.getContext('2d')
  if (!context) return
  context.translate(canvas.width, 0)
  context.scale(-1, 1)
  context.drawImage(videoEl, 0, 0, canvas.width, canvas.height)
  refreshPhotoDisplays()

  canvas.toBlob((blob) => {
    if (!blob || token !== photoToken) return
    photoUrl = URL.createObjectURL(blob)
    objectUrls.push(photoUrl)
    refreshPhotoDisplays()
  }, 'image/jpeg', 0.9)
}

function refreshCameraDisplays() {
  app.querySelectorAll('video[data-camera-view]').forEach((video) => {
    const box = video.closest('[data-camera-box]')
    const status = box?.querySelector('.camera-state')
    if (!cameraReady || !stream) {
      box?.classList.remove('has-camera')
      if (status) {
        status.hidden = false
        status.textContent = cameraFailed ? 'Kamera tidak tersedia' : 'Menyalakan kamera...'
      }
      return
    }

    if (video.srcObject !== stream) video.srcObject = stream
    video.muted = true
    video.autoplay = true
    video.playsInline = true
    void video.play().then(() => {
      if (!video.isConnected || video.srcObject !== stream) return
      box?.classList.add('has-camera')
      if (status) status.hidden = true
    }).catch(() => {
      if (!video.isConnected) return
      box?.classList.remove('has-camera')
      if (status) {
        status.hidden = false
        status.textContent = 'Kamera tidak tersedia'
      }
    })
  })
}

function showManualChoices(container) {
  const choices = container.querySelector('.manual-choices')
  if (choices) choices.hidden = false
}

function updateMirrorControls() {
  const disabled = departureLock
  app.querySelector('[data-next="1"]')?.toggleAttribute('disabled', disabled)
  app.querySelector('[data-show-manual]')?.toggleAttribute('disabled', disabled)
  app.querySelectorAll('[data-manual-group]').forEach((button) => {
    button.toggleAttribute('disabled', disabled)
  })
}

function renderManualFallback() {
  if (currentScreen !== 'cermin') return
  const fallback = app.querySelector('#manual-fallback')
  if (!fallback) return
  fallback.hidden = false
  app.querySelector('#manual-message').textContent = manualFallbackMessage
  updateMirrorControls()
}

function showManualFallback(message) {
  manualFallbackMessage = message
  if (currentScreen !== 'cermin') {
    goTo(0)
    return
  }
  cancelScreenTimers()
  stableAccumulatedMs = 0
  stableLastSeenAt = null
  stableMissingSince = null
  if (cameraFailed) setMirrorSubtitle('Kamera tidak tersedia.')
  updateMirrorProgress()
  renderManualFallback()
}

function choosePitutur(groupName) {
  const entries = (pituturData[groupName] ?? pituturData.tenang).pitutur
  const choices = entries.filter((entry) => entry.id !== lastPituturId)
  const selected = choices[Math.floor(Math.random() * choices.length)] ?? entries[0]
  lastPituturId = selected.id
  return selected
}

function setSessionResult(groupName, ageGroup = null, uncertain = false) {
  sessionResult = { expressionGroup: groupName, ageGroup, uncertain }
}

function renderAnalysisResult() {
  const expression = sessionResult?.expressionGroup ?? 'tenang'
  const status = app.querySelector('.result-status')
  app.querySelectorAll('[data-expression]').forEach((chip) => {
    chip.classList.toggle('selected', chip.dataset.expression === expression)
  })
  app.querySelectorAll('[data-age-group]').forEach((chip) => {
    chip.classList.toggle('selected', chip.dataset.ageGroup === sessionResult?.ageGroup)
  })
  if (status) {
    status.textContent = sessionResult?.uncertain
      ? 'pola awal terbaca, masih merangkai konteks'
      : `Pola awal terbaca · ${emotionLabels[expression].toLowerCase()}`
  }
}

function aggregateCapture(samples) {
  const expressionNames = ['happy', 'surprised', 'neutral', 'sad', 'fearful', 'angry', 'disgusted']
  const valid = samples.filter((sample) =>
    Number.isFinite(sample?.age)
    && expressionNames.every((name) => Number.isFinite(sample.expressions?.[name])),
  )

  if (valid.length < 3) return { expressionGroup: 'tenang', ageGroup: null, uncertain: true }

  const totals = Object.fromEntries(expressionNames.map((name) => [name, 0]))
  let ageTotal = 0
  for (const sample of valid) {
    ageTotal += sample.age
    for (const name of expressionNames) totals[name] += sample.expressions[name]
  }

  const count = valid.length
  const groupScores = {
    senang: (totals.happy + totals.surprised) / count,
    tenang: totals.neutral / count,
    sedih: (totals.sad + totals.fearful) / count,
    tegang: (totals.angry + totals.disgusted) / count,
  }
  const [highestGroup, highestScore] = Object.entries(groupScores).sort((a, b) => b[1] - a[1])[0]
  const averageAge = ageTotal / count
  const ageGroup = averageAge < 18 ? 'anak/remaja' : averageAge < 30 ? 'dewasa muda' : 'dewasa'
  const uncertain = highestScore < 0.4

  return {
    expressionGroup: uncertain ? 'tenang' : highestGroup,
    ageGroup,
    uncertain,
  }
}

function applyManualGroup(groupName) {
  if (departureLock) return
  setSessionResult(groupName)
  goTo(3)
}

function updateCountdown(value) {
  app.querySelectorAll('[data-count]').forEach((pill) => {
    pill.classList.toggle('active', Number(pill.dataset.count) === value)
  })
  const overlay = app.querySelector('#countdown-overlay')
  if (overlay) overlay.textContent = String(value)
}

function updateMirrorProgress() {
  const fill = app.querySelector('.mirror-start-button .fill')
  if (!fill) return
  fill.style.setProperty('--face-progress', String(Math.min(1, stableAccumulatedMs / 2500)))
}

function setMirrorSubtitle(text) {
  const subtitle = app.querySelector('#mirror-subtitle')
  if (subtitle) subtitle.textContent = text
}

function updateMirrorDetection(detection, now) {
  if (departureLock) {
    if (detection) {
      faceAbsentSince = null
      setMirrorSubtitle('Menunggu pengunjung sebelumnya pergi.')
    } else if (faceAbsentSince === null) {
      faceAbsentSince = now
      setMirrorSubtitle('Menunggu pengunjung sebelumnya pergi.')
    } else if (now - faceAbsentSince >= 2000) {
      departureLock = false
      faceAbsentSince = null
      departureReady = true
      setMirrorSubtitle('Cermin siap untuk pengunjung berikutnya')
      updateMirrorControls()
    }
    stableAccumulatedMs = 0
    stableLastSeenAt = null
    stableMissingSince = null
    updateMirrorProgress()
    return
  }

  if (detection) {
    departureReady = false
    if (stableMissingSince !== null) {
      if (now - stableMissingSince >= 1500) stableAccumulatedMs = 0
      stableMissingSince = null
    } else if (stableLastSeenAt !== null) {
      const interval = now - stableLastSeenAt
      if (interval >= 1500) stableAccumulatedMs = 0
      else stableAccumulatedMs += Math.max(0, interval)
    }
    stableLastSeenAt = now
    setMirrorSubtitle('Wajah terbaca. Tahan sebentar...')
    updateMirrorProgress()
    if (stableAccumulatedMs >= 2500 && !departureLock) goTo(1)
  } else {
    if (stableLastSeenAt !== null) {
      stableAccumulatedMs += Math.max(0, now - stableLastSeenAt)
      stableLastSeenAt = null
      stableMissingSince = now
    } else if (stableMissingSince === null) {
      stableMissingSince = now
    } else if (now - stableMissingSince >= 1500) {
      stableAccumulatedMs = 0
    }
    if (departureReady) setMirrorSubtitle('Cermin siap untuk pengunjung berikutnya')
    else setMirrorSubtitle('Berdirilah di depan cermin.')
    updateMirrorProgress()
  }
}

function updateFaceTracking(detection) {
  trackingDetection = detection
  if (detection) trackingLastSeenAt = performance.now()
}

function getRenderedFaceBox(detection, video, width, height) {
  if (!video.videoWidth || !video.videoHeight) return null
  const box = detection.detection.box
  const scale = Math.max(width / video.videoWidth, height / video.videoHeight)
  const croppedWidth = video.videoWidth * scale
  const croppedHeight = video.videoHeight * scale
  const cropX = (croppedWidth - width) / 2
  const cropY = (croppedHeight - height) / 2
  const scaledWidth = box.width * scale
  const scaledHeight = box.height * scale
  return {
    x: width - (box.x * scale - cropX + scaledWidth),
    y: box.y * scale - cropY,
    width: scaledWidth,
    height: scaledHeight,
  }
}

function resizeTrackingCanvas() {
  const canvas = app.querySelector(`canvas[data-face-overlay="${currentScreen}"]`)
  const video = app.querySelector(`video[data-camera-view="${currentScreen}"]`)
  if (!canvas || !video) return

  const rect = video.getBoundingClientRect()
  const ratio = window.devicePixelRatio || 1
  const pixelWidth = Math.max(1, Math.round(rect.width * ratio))
  const pixelHeight = Math.max(1, Math.round(rect.height * ratio))
  if (canvas.width !== pixelWidth) canvas.width = pixelWidth
  if (canvas.height !== pixelHeight) canvas.height = pixelHeight
}

function handleTrackingResize() {
  if (!['cermin', 'capture'].includes(currentScreen)) return
  trackingBox = null
  resizeTrackingCanvas()
}

function observeTrackingPreview() {
  trackingObserver?.disconnect()
  trackingObserver = null
  const video = app.querySelector(`video[data-camera-view="${currentScreen}"]`)
  if (!video) return

  if (window.ResizeObserver) {
    trackingObserver = new ResizeObserver(handleTrackingResize)
    trackingObserver.observe(video)
  }
  resizeTrackingCanvas()
}

function drawFaceTracking() {
  const canvas = app.querySelector(`canvas[data-face-overlay="${currentScreen}"]`)
  const video = app.querySelector(`video[data-camera-view="${currentScreen}"]`)
  if (!canvas || !video || !['cermin', 'capture'].includes(currentScreen)) {
    trackingFrameId = null
    return
  }

  const rect = video.getBoundingClientRect()
  const ratio = window.devicePixelRatio || 1
  resizeTrackingCanvas()
  const context = canvas.getContext('2d')
  if (context && rect.width && rect.height) {
    context.setTransform(ratio, 0, 0, ratio, 0, 0)
    context.clearRect(0, 0, rect.width, rect.height)
    const target = trackingDetection
      ? getRenderedFaceBox(trackingDetection, video, rect.width, rect.height)
      : null
    if (target) {
      if (!trackingBox) trackingBox = target
      else {
        trackingBox = {
          x: trackingBox.x + (target.x - trackingBox.x) * 0.3,
          y: trackingBox.y + (target.y - trackingBox.y) * 0.3,
          width: trackingBox.width + (target.width - trackingBox.width) * 0.3,
          height: trackingBox.height + (target.height - trackingBox.height) * 0.3,
        }
      }
      trackingOpacity = 1
    } else if (trackingBox) {
      trackingOpacity = Math.max(0, 1 - (performance.now() - trackingLastSeenAt) / 300)
      if (trackingOpacity === 0) trackingBox = null
    }

    if (trackingBox && trackingOpacity > 0) {
      context.globalAlpha = trackingOpacity
      context.strokeStyle = '#fdc631'
      context.lineWidth = 1.5
      context.beginPath()
      context.ellipse(
        trackingBox.x + trackingBox.width / 2,
        trackingBox.y + trackingBox.height / 2,
        trackingBox.width * 0.52,
        trackingBox.height * 0.54,
        0,
        0,
        Math.PI * 2,
      )
      context.stroke()
      context.globalAlpha = 1
    }
  }
  trackingFrameId = window.requestAnimationFrame(drawFaceTracking)
}

function updateFaceDebug(detection) {
  if (!import.meta.env.DEV) return
  const debug = app.querySelector('#face-debug')
  if (!debug) return
  const count = detection?.faceCount ?? 0
  const score = detection ? detection.detection.score.toFixed(2) : '—'
  debug.textContent = `wajah: ${count} | skor: ${score} | akumulasi ${Math.round(stableAccumulatedMs)} ms`
}

function scheduleDetectorPoll() {
  if (detectorLoop !== null || detectorFailed || !cameraReady || !modelsReady) return
  detectorLoop = window.setTimeout(() => {
    detectorLoop = null
    void pollDetector()
  }, 180)
}

async function pollDetector() {
  if (!cameraReady || !modelsReady || detectorFailed) return
  if (videoEl.readyState < 2 || videoEl.paused) {
    scheduleDetectorPoll()
    return
  }
  if (!['cermin', 'capture'].includes(currentScreen) || detectorBusy) {
    scheduleDetectorPoll()
    return
  }

  detectorBusy = true
  const token = screenToken
  const screenAtStart = currentScreen
  try {
    const detection = await detectOnce(videoEl)
    if (token !== screenToken) return

    updateFaceTracking(detection)
    if (screenAtStart === 'cermin') {
      updateMirrorDetection(detection, performance.now())
    } else if (screenAtStart === 'capture') {
      if (detection) {
        captureSamples.push(detection)
        captureMissingSince = null
      } else {
        const checkedAt = performance.now()
        if (captureMissingSince === null) captureMissingSince = checkedAt
        else if (!captureCountdownActive && checkedAt - captureMissingSince >= 2500) {
          goTo(0)
          return
        }
      }
    }
    updateFaceDebug(detection)
  } catch {
    detectorFailed = true
    showManualFallback('Deteksi belum siap. Anda tetap bisa melanjutkan secara manual.')
  } finally {
    detectorBusy = false
    if (!detectorFailed) scheduleDetectorPoll()
  }
}

function startAnalysis(token) {
  analysisReady = false
  let minimumReached = false
  startProgress(4000)

  scheduleTimeout(4000, token, () => {
    minimumReached = true
    if (analysisReady) {
      goTo(3)
    } else {
      startProgress(4000)
    }
  })

  scheduleTimeout(8000, token, () => {
    if (!analysisReady) {
      setSessionResult('tenang', sessionResult?.ageGroup ?? null, true)
      renderAnalysisResult()
    }
    goTo(3)
  })

  Promise.resolve()
    .then(() => aggregateCapture(captureSamples))
    .then((result) => {
      if (token !== screenToken) return
      setSessionResult(result.expressionGroup, result.ageGroup, result.uncertain)
      analysisReady = true
      renderAnalysisResult()
      if (minimumReached) goTo(3)
    })
    .catch(() => {
      if (token !== screenToken) return
      setSessionResult('tenang', null, true)
      analysisReady = true
      renderAnalysisResult()
      if (minimumReached) goTo(3)
    })
}

function startPituturTimer(token) {
  const selectors = [
    '.opening-copy',
    '.pitutur-meaning',
    '.pitutur-wisdom',
    '.reflection-copy',
  ]
  const text = selectors
    .flatMap((selector) => [...app.querySelectorAll(selector)])
    .map((element) => element.textContent.trim())
    .join(' ')
  const wordCount = text.split(/\s+/).filter(Boolean).length
  const duration = Math.min(
    PITUTUR_MAX_MS,
    Math.max(PITUTUR_MIN_MS, PITUTUR_BASE_MS + PITUTUR_PER_WORD_MS * wordCount),
  )
  startProgress(duration)
  scheduleTimeout(duration, token, () => goTo(4))
}

function renderScreen(index) {
  cancelScreenTimers()
  if (trackingFrameId !== null) window.cancelAnimationFrame(trackingFrameId)
  trackingObserver?.disconnect()
  trackingObserver = null
  trackingFrameId = null
  trackingDetection = null
  trackingBox = null
  trackingOpacity = 0
  const previousScreen = currentScreen
  screenToken += 1
  const token = screenToken
  currentScreen = screenIds[index]

  if (currentScreen === 'cermin') {
    if (previousScreen === 'closing') {
      departureLock = true
      faceAbsentSince = null
      departureReady = false
    }
    wipeSession()
  }

  if (currentScreen === 'pitutur') {
    if (!sessionResult) setSessionResult('tenang', null, true)
    selectedPitutur = choosePitutur(sessionResult.expressionGroup)
  }

  const screen = screens[index]
  app.innerHTML = `
    <section class="screen screen-${screen.id} ${['capture', 'closing'].includes(screen.id) ? 'screen-dark' : 'screen-light'}">
      <header class="screen-header">
        <div class="wordmark"><span>KINANTHI</span><small>DIGITAL WISDOM MIRROR</small></div>
        <span class="partner-mark">GREDUPEDIA</span>
      </header>
      ${screen.render()}
      ${footer(screen, index)}
      ${import.meta.env.DEV ? '<output class="face-debug" id="face-debug">wajah: 0 | skor: — | akumulasi 0 ms</output>' : ''}
      ${viewportDebugEnabled ? '<output class="viewport-debug" id="viewport-debug" aria-live="polite"></output>' : ''}
    </section>
  `
  updateViewportDebug()
  refreshCameraDisplays()
  refreshPhotoDisplays()
  if (currentScreen === 'cermin' || currentScreen === 'capture') {
    observeTrackingPreview()
    trackingFrameId = window.requestAnimationFrame(drawFaceTracking)
  }

  if (currentScreen === 'cermin') {
    if (cameraFailed || modelsFailed || detectorFailed) {
      manualFallbackMessage ||= 'Kamera atau model belum siap. Anda tetap bisa melanjutkan secara manual.'
      renderManualFallback()
    }
    if (departureLock) setMirrorSubtitle('Menunggu pengunjung sebelumnya pergi.')
    else if (departureReady) setMirrorSubtitle('Cermin siap untuk pengunjung berikutnya')
    else if (cameraFailed) setMirrorSubtitle('Kamera tidak tersedia.')
    else if (cameraReady) setMirrorSubtitle('Berdirilah di depan cermin.')
    else setMirrorSubtitle('Menyalakan kamera...')
    updateMirrorControls()
  } else if (currentScreen === 'capture') {
    captureSamples = []
    captureCountdownActive = true
    captureMissingSince = performance.now()
    startProgress(3000)
    updateCountdown(3)
    let remaining = 3
    scheduleInterval(1000, token, (cancel) => {
      remaining -= 1
      if (remaining === 0) {
        cancel()
        captureCountdownActive = false
        if (captureMissingSince !== null && performance.now() - captureMissingSince >= 2500) goTo(0)
        else goTo(2)
      } else {
        updateCountdown(remaining)
      }
    })
  } else if (currentScreen === 'analysis') {
    startAnalysis(token)
  } else if (currentScreen === 'pitutur') {
    startPituturTimer(token)
  } else if (currentScreen === 'closing') {
    startProgress(10000)
    scheduleTimeout(10000, token, () => goTo(0))
  }
}

function goTo(index) {
  const nextIndex = (index + screens.length) % screens.length
  if (currentScreen === 'capture' && nextIndex === 2) captureSnapshot()
  if (currentScreen === 'analysis' && nextIndex === 3 && !analysisReady) {
    setSessionResult('tenang', null, true)
  }
  renderScreen(nextIndex)
}

function revealManualOptions(container) {
  const choices = container.querySelector('.manual-choices')
  if (choices) choices.hidden = false
}

app.addEventListener('click', (event) => {
  const target = event.target.closest('button')
  if (!target || target.disabled) return

  if (target.hasAttribute('data-hide-photo')) {
    target.closest('.photo-placeholder')?.setAttribute('hidden', '')
    return
  }
  if (target.hasAttribute('data-next')) {
    goTo(Number(target.dataset.next))
    return
  }
  if (target.hasAttribute('data-show-manual')) {
    revealManualOptions(target.closest('.manual-fallback, .notice-actions'))
    return
  }
  if (target.dataset.manualGroup) applyManualGroup(target.dataset.manualGroup)
})

if (import.meta.env.DEV) {
  document.addEventListener('keydown', (event) => {
    if (event.key !== 'ArrowRight' && event.key !== 'ArrowLeft') return
    const currentIndex = screenIds.indexOf(currentScreen)
    goTo(currentIndex + (event.key === 'ArrowRight' ? 1 : -1))
  })
}

function initializeCameraAndModels() {
  videoEl = document.createElement('video')
  videoEl.className = 'camera-preview detector-video'
  videoEl.autoplay = true
  videoEl.muted = true
  videoEl.playsInline = true
  videoEl.setAttribute('playsinline', '')
  videoEl.setAttribute('muted', '')
  videoEl.setAttribute('autoplay', '')
  videoEl.setAttribute('aria-hidden', 'true')
  Object.assign(videoEl.style, {
    position: 'absolute',
    top: '0',
    left: '0',
    width: '1px',
    height: '1px',
    opacity: '0',
    pointerEvents: 'none',
  })
  document.body.append(videoEl)

  const cameraTask = startCamera(videoEl)
    .then((cameraStream) => {
      stream = cameraStream
      cameraReady = true
      refreshCameraDisplays()
      if (currentScreen === 'cermin' && !departureLock) {
        setMirrorSubtitle('Berdirilah di depan cermin.')
      }
    })
    .catch(() => {
      cameraFailed = true
      refreshCameraDisplays()
      showManualFallback('Kamera tidak tersedia atau izin ditolak. Anda tetap bisa melanjutkan secara manual.')
    })

  const modelTask = loadModels()
    .then(() => {
      modelsReady = true
    })
    .catch(() => {
      modelsFailed = true
      showManualFallback('Model wajah gagal dimuat. Anda tetap bisa melanjutkan secara manual.')
    })

  Promise.all([cameraTask, modelTask]).then(() => {
    if (cameraReady && modelsReady) {
      scheduleDetectorPoll()
    }
  })
}

renderScreen(0)
initializeCameraAndModels()
window.addEventListener('resize', handleTrackingResize)
window.addEventListener('orientationchange', handleTrackingResize)
window.addEventListener('resize', updateViewportDebug)
window.addEventListener('orientationchange', updateViewportDebug)

window.addEventListener('pagehide', () => {
  window.clearTimeout(detectorLoop)
  if (trackingFrameId !== null) window.cancelAnimationFrame(trackingFrameId)
  trackingObserver?.disconnect()
  stream?.getTracks().forEach((track) => track.stop())
})
