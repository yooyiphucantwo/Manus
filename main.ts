import './styles/main.css'
import { Audio } from './engine/audio'
import { Input } from './engine/input'
import { Renderer, suggestQuality } from './engine/renderer'
import { BirthdayExperience, ROOMS } from './game/birthday'

const canvas = document.querySelector<HTMLCanvasElement>('#game')!
const ui = document.querySelector<HTMLElement>('#ui')!
const audio = new Audio()
const input = new Input(canvas)
const renderer = new Renderer(canvas, suggestQuality())
let game: BirthdayExperience
let lastTime = performance.now()
let active = false
let paused = false
let selectedApp = 'home'
let currentRoom = 0
let heldHand: 'left' | 'right' = 'right'
let mediaRecorder: MediaRecorder | undefined
let recorderStream: MediaStream | undefined
let cameraStream: MediaStream | undefined
let phoneUnlocked = false

const icons: Record<string, string> = { 'Tin nhắn': '✉', Spotify: '♫', 'Trình duyệt': '◎', 'Ghi âm': '◉', Camera: '▣', Album: '▧' }
const roomButtons = ROOMS.map((name, i) => `<button class="room-chip" data-room="${i}"><span>0${i + 1}</span>${name}</button>`).join('')
ui.innerHTML = `
  <div class="topbar">
    <div class="brand-mark"><span>KV</span><b>NHẬT KÝ SINH NHẬT</b></div>
    <div class="room-name"><span class="live-dot"></span><span id="room-label">Phòng ngủ chính</span></div>
    <div class="top-tools"><span id="today"></span><button id="map-toggle" class="icon-button" aria-label="Danh sách phòng">⌘</button><button id="pause" class="icon-button" aria-label="Tạm dừng">Ⅱ</button></div>
  </div>
  <aside id="room-map" class="room-map"><div class="map-title">CĂN NHÀ CỦA VY <button id="map-close" class="icon-button">×</button></div><p>Chọn một góc nhỏ để ghé thăm</p><div class="room-list">${roomButtons}</div><div class="map-foot">Dev Mode · chuyển cảnh tự do</div></aside>
  <div class="crosshair"><i></i><b></b></div>
  <div id="gaze-label" class="gaze-label"></div>
  <div class="interaction-bar"><span id="interaction-text">Nhìn quanh căn phòng</span><button id="grab" class="secondary-action">CẦM VẬT</button><button id="interact" class="action-button">TƯƠNG TÁC <kbd>E</kbd></button></div>
  <div class="progress-pill"><span>HÀNH TRÌNH</span><b id="progress-text">0 / 8</b><div class="progress-track"><i id="progress-fill"></i></div></div>
  <div class="right-tools"><button id="hand" class="tool-button"><span>✋</span><small>TAY PHẢI</small></button><button id="rotate" class="tool-button"><span>⟳</span><small>XOAY VẬT</small></button><button id="place" class="tool-button"><span>▣</span><small>ĐẶT XUỐNG</small></button></div>
  <div id="toast" class="toast"></div>
  <div id="story" class="story-card" aria-live="polite"><div class="story-kicker">MỘT LỜI NHẮN DÀNH CHO VY</div><button id="story-close" class="icon-button story-close">×</button><h2 id="story-title"></h2><p id="story-text"></p><div id="story-choices" class="story-choices"></div></div>
  <div id="phone" class="phone-overlay"><div class="phone-shell"><button id="phone-close" class="phone-close" aria-label="Đóng điện thoại">×</button><div class="phone-island"></div><div class="phone-status"><span>9:41</span><span>●●● ▰</span></div><div class="phone-screen"><div class="phone-lock" id="phone-lock"><div class="phone-date">Chủ Nhật, 25 tháng 01</div><div class="phone-clock">18:08</div><div class="lock-greeting">Sinh nhật vui vẻ, Vy</div><p>Nhập mật mã để mở khóa</p><input id="passcode" inputmode="numeric" maxlength="8" placeholder="••••••••" autocomplete="off"><div class="phone-keypad">${[1,2,3,4,5,6,7,8,9,'',0,'⌫'].map(n => `<button class="digit" data-digit="${n}">${n}</button>`).join('')}</div><button id="unlock" class="phone-link">Mở khóa</button></div><div class="phone-home" id="phone-home"><div class="phone-welcome">Chào Vy <small>Ngày đặc biệt của bạn ✨</small></div><div class="app-grid">${Object.keys(icons).map(name => `<button class="app-icon" data-app="${name}"><i class="app-glyph app-${name.replaceAll(' ', '-').toLowerCase()}">${icons[name]}</i><span>${name}</span></button>`).join('')}</div><div id="app-view" class="app-view"><div class="app-heading"><button id="app-back">‹</button><b id="app-title">Tin nhắn</b></div><div id="app-content"></div></div></div></div><div class="phone-homebar"></div></div></div>
  <div id="dialog-backdrop" class="dialog-backdrop"></div>
  <section id="title-screen" class="title-screen"><div class="title-glow"></div><div class="title-content"><div class="eyebrow"><span></span> 25 · 01 · 2008</div><h1>Khánh Vy<span>18</span></h1><p class="title-sub">Một ngày thật đặc biệt</p><div class="title-rule"><i></i><span>✦</span><i></i></div><p class="title-copy">Căn phòng nhỏ đang giữ lại những điều dễ thương.<br>Hãy nhìn quanh — có vài điều dành riêng cho bạn.</p><button id="start" class="start-button"><span>BẮT ĐẦU KHÁM PHÁ</span><b>↗</b></button><div class="title-hint">ĐỨNG YÊN · NHÌN 360° · CHẠM ĐỂ TƯƠNG TÁC</div></div><div class="title-art"><div class="orbit orbit-one"></div><div class="orbit orbit-two"></div><div class="sparkle s1">✦</div><div class="sparkle s2">·</div><div class="sparkle s3">✧</div><div class="title-flower">✿</div><div class="title-number">18</div><div class="title-art-caption">một chương mới bắt đầu</div></div><div class="title-footer">MỘT MÓN QUÀ NHỎ · DÀNH RIÊNG CHO KHÁNH VY</div></section>
  <section id="pause-screen" class="pause-screen"><div class="pause-card"><div class="eyebrow">TẠM DỪNG MỘT CHÚT</div><h2>Đừng đi vội nhé</h2><p>Những điều dễ thương vẫn đang chờ bạn trong căn nhà này.</p><button id="resume" class="start-button"><span>TIẾP TỤC</span><b>↗</b></button><button id="back-title" class="plain-button">Về màn hình đầu</button></div></section>
  <div id="loading" class="loading"><div class="loader-flower">✿</div><p>Đang mở một căn phòng…</p><div class="loading-line"><i></i></div></div>
  <div id="fade-out" class="fade-out"></div>
  <button id="party-photo" class="party-photo">＋ TẢI ẢNH NHÂN VẬT</button>
  <input type="file" id="photo-upload" accept="image/*" hidden>
  <input type="file" id="album-upload" accept="image/*" multiple hidden>
  <video id="camera-preview" playsinline autoplay muted></video>
`

const $ = <T extends HTMLElement>(selector: string): T => ui.querySelector<T>(selector)!
const html = (element: HTMLElement, value: string) => { element.innerHTML = value }
const escapeHTML = (s: string) => s.replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!)

const hooks = {
  hint(label: string, visible: boolean) {
    const gaze = $('#gaze-label')
    gaze.textContent = label
    gaze.classList.toggle('is-visible', visible && !!label)
    $('#interaction-text').textContent = visible && label ? label : 'Nhìn quanh căn phòng'
    $('#interact').classList.toggle('is-ready', visible && !!label)
    document.body.classList.toggle('is-holding', $('#interaction-text').textContent.includes('đang cầm'))
  },
  room(index: number) {
    currentRoom = index
    $('#room-label').textContent = ROOMS[index]
    for (const btn of ui.querySelectorAll<HTMLButtonElement>('.room-chip')) btn.classList.toggle('is-current', Number(btn.dataset.room) === index)
  },
  story(title: string, text: string, choices: string[] = ['Tiếp tục', 'Mỉm cười', 'Khám phá thêm']) {
    $('#story-title').textContent = title
    $('#story-text').textContent = text
    html($('#story-choices'), choices.slice(0, 3).map((c, i) => `<button class="story-choice" data-choice="${i}"><span>0${i + 1}</span>${escapeHTML(c)}</button>`).join(''))
    $('#story').classList.add('is-visible')
  },
  phone(show: boolean) {
    $('#phone').classList.toggle('is-visible', show)
    if (show && phoneUnlocked) { $('#phone-lock').classList.add('is-hidden'); $('#phone-home').classList.add('is-unlocked') }
    else if (show) { $('#phone-lock').classList.remove('is-hidden'); $('#phone-home').classList.remove('is-unlocked'); $('#passcode').value = ''; window.setTimeout(() => $('#passcode').focus(), 250) }
  },
  toast(text: string) {
    const toast = $('#toast'); toast.textContent = text; toast.classList.add('is-visible'); window.clearTimeout(Number(toast.dataset.timer)); toast.dataset.timer = String(window.setTimeout(() => toast.classList.remove('is-visible'), 2200))
  },
  progress(value: number) { $('#progress-text').textContent = `${Math.min(value, 8)} / 8`; $('#progress-fill').style.width = `${Math.min(value / 8, 1) * 100}%` },
  loading(show: boolean) { $('#loading').classList.toggle('is-visible', show) },
  candles(_out: boolean) {},
  deviceApp(app: string) { if (app === 'home') showApp('home'); else if (app === 'switcher') showApp('switcher'); else if (app === 'next' || app === 'previous') showApp(app) },
}

game = new BirthdayExperience(renderer, input, audio, hooks)

function showApp(app: string): void {
  const view = $('#app-view')
  if (app === 'home') { selectedApp = 'home'; view.classList.remove('is-open'); return }
  if (app === 'switcher') { selectedApp = 'switcher'; view.classList.add('is-open'); $('#app-title').textContent = 'Ứng dụng gần đây'; html($('#app-content'), '<div class="app-card">Tin nhắn · Phúc An</div><div class="app-card">Spotify · playlist sinh nhật</div>'); return }
  if (app === 'next' || app === 'previous') {
    const names = Object.keys(icons); const at = Math.max(0, names.indexOf(selectedApp)); selectedApp = names[(at + (app === 'next' ? 1 : names.length - 1)) % names.length]; app = selectedApp
  }
  selectedApp = app; view.classList.add('is-open'); $('#app-title').textContent = app
  const content = $('#app-content')
  if (app === 'Tin nhắn') html(content, `<div class="chat-list"><button class="chat-thread" data-thread="Phúc An"><b>Phúc An</b><span>Vy ơi, chúc mừng sinh nhật!</span><i>Hôm nay</i></button><button class="chat-thread" data-thread="Em trai"><b>Em trai</b><span>Chị Vy sinh nhật vui vẻ ạ 🎂</span><i>18:01</i></button><button class="chat-thread" data-thread="Bạn thân"><b>Bạn thân</b><span>Hẹn gặp cậu ở bữa tiệc nha!</span><i>17:42</i></button></div>`)
  else if (app === 'Spotify') html(content, `<div class="music-card"><div class="album-art">♫</div><small>PLAYLIST · DÀNH CHO VY</small><h3>Ngày đặc biệt</h3><p>Những bài hát trong playlist của bạn</p><a class="app-action spotify-action" href="https://open.spotify.com/playlist/2tqZa525vuf2lcHoln8e8n?si=s5LoETnEQrmf2zsBbekAxQ" target="_blank" rel="noreferrer">Mở playlist Spotify ↗</a></div>`)
  else if (app === 'Trình duyệt') html(content, `<div class="browser-card"><div class="browser-address">facebook.com</div><a class="app-action" href="https://www.facebook.com/share/1CsMTcNrRY/" target="_blank" rel="noreferrer">Facebook · Trang 1 ↗</a><a class="app-action" href="https://www.facebook.com/share/1A3ToQhABy/" target="_blank" rel="noreferrer">Facebook · Trang 2 ↗</a></div>`)
  else if (app === 'Ghi âm') html(content, `<div class="record-card"><div class="record-wave">〰</div><p id="record-state">Một lời chúc để dành</p><button id="record-toggle" class="app-action">Bắt đầu ghi âm</button><small>Bạn cần cho phép dùng microphone để ghi âm.</small></div>`)
  else if (app === 'Camera') html(content, `<div class="camera-card"><div class="camera-preview-placeholder">▣<small>Khoảnh khắc hôm nay</small></div><button id="camera-start" class="app-action">Mở camera</button><button id="selfie" class="app-action">Chụp selfie nhóm</button><button id="album-open" class="app-action">Chọn ảnh từ Album</button>`)
  else if (app === 'Album') html(content, `<div class="album-card"><div class="album-preview" id="album-preview">Ảnh kỷ niệm của bạn</div><button id="upload-album" class="app-action">Tải ảnh lên</button><button id="set-wallpaper" class="app-action">Đặt ảnh làm hình nền</button></div>`)
  else html(content, `<div class="app-card">Chuyển ứng dụng bằng thao tác vuốt.</div>`)
}

function unlockPhone(): void {
  const code = ($('#passcode') as HTMLInputElement).value
  if (code === '07042008' || code === '25012008') {
    phoneUnlocked = true; $('#phone-lock').classList.add('is-hidden'); $('#phone-home').classList.add('is-unlocked')
    window.dispatchEvent(new CustomEvent('birthday:phone', { detail: { unlocked: true } }))
    hooks.toast('Đã mở khóa')
  } else { hooks.toast('Mật mã chưa đúng · thử lại nhé'); ($('#passcode') as HTMLInputElement).value = '' }
}

ui.addEventListener('click', async event => {
  const target = (event.target as HTMLElement).closest<HTMLElement>('button, a')
  if (!target) return
  if (target.id === 'start') {
    audio.unlock(); active = true; paused = false; document.body.dataset.gameActive = 'true'; $('#title-screen').classList.add('is-hidden'); game.start();
    if (!('ontouchstart' in window) && window.matchMedia('(pointer:fine)').matches) input.lockPointer()
    if (game.progress === 0) hooks.story('Chúc mừng sinh nhật, Khánh Vy!', 'Hôm nay là ngày dành riêng cho bạn. Hãy nhìn quanh căn phòng — có những món quà, lời chúc và kỷ niệm đang đợi.', ['Bắt đầu thôi', 'Nhìn quanh trước', 'Đọc lời chúc'])
  }
  if (target.id === 'interact') game.interact()
  if (target.id === 'pause') setPaused(true)
  if (target.id === 'resume') setPaused(false)
  if (target.id === 'back-title') { setPaused(false); active = false; document.body.dataset.gameActive = 'false'; $('#title-screen').classList.remove('is-hidden') }
  if (target.id === 'map-toggle') $('#room-map').classList.toggle('is-open')
  if (target.id === 'map-close') $('#room-map').classList.remove('is-open')
  if (target.dataset.room !== undefined) { window.dispatchEvent(new CustomEvent('birthday:scene', { detail: Number(target.dataset.room) })); $('#room-map').classList.remove('is-open') }
  if (target.id === 'story-close') $('#story').classList.remove('is-visible')
  if (target.dataset.choice !== undefined) { window.dispatchEvent(new CustomEvent('birthday:choice', { detail: Number(target.dataset.choice) })); if (game.progress >= 8) $('#story').classList.remove('is-visible') }
  if (target.id === 'hand') { heldHand = heldHand === 'right' ? 'left' : 'right'; target.innerHTML = `<span>✋</span><small>TAY ${heldHand === 'right' ? 'PHẢI' : 'TRÁI'}</small>`; hooks.toast(`Đã chọn tay ${heldHand === 'right' ? 'phải' : 'trái'}`) }
  if (target.id === 'rotate') window.dispatchEvent(new Event('birthday:rotate'))
  if (target.id === 'place') window.dispatchEvent(new Event('birthday:place'))
  if (target.id === 'unlock') unlockPhone()
  if (target.id === 'phone-close') $('#phone').classList.remove('is-visible')
  if (target.classList.contains('digit')) { const digit = target.dataset.digit ?? ''; const field = $('#passcode') as HTMLInputElement; if (digit === '⌫') field.value = field.value.slice(0, -1); else if (digit) field.value = (field.value + digit).slice(0, 8) }
  if (target.dataset.app) showApp(target.dataset.app)
  if (target.id === 'app-back') { $('#app-view').classList.remove('is-open'); selectedApp = 'home' }
  if (target.dataset.thread) {
    const thread = target.dataset.thread
    const lines = thread === 'Phúc An' ? ['Vy ơi, tớ có một món quà nhỏ.', 'Hôm nay cậu vui không?', 'Cậu rảnh nghe tớ hát không?'] : thread === 'Em trai' ? ['Chị Vy sinh nhật vui vẻ ạ!', 'Em có để quà trên bàn đó.', 'Chúc chị luôn cười thật nhiều!'] : ['Tối nay gặp cậu nha!', 'Tớ mong cậu thích món quà.', 'Tuổi 18 thật rực rỡ nhé!']
    html($('#app-content'), `<div class="thread-view"><button id="app-back">‹ Tất cả tin nhắn</button><h3>${escapeHTML(thread)}</h3><div class="bubble incoming">${escapeHTML(lines[0])}</div><div class="bubble outgoing">Cảm ơn cậu nhiều lắm!</div><div class="bubble incoming">${escapeHTML(lines[1])}</div><div class="bubble incoming">${escapeHTML(lines[2])}</div><button id="chat-reply" class="app-action">Trả lời · mở hội thoại</button></div>`)
  }
  if (target.id === 'chat-reply') { $('#phone').classList.remove('is-visible'); window.dispatchEvent(new CustomEvent('birthday:story')) }
  if (target.id === 'record-toggle') {
    const button = target
    try {
      if (!mediaRecorder || mediaRecorder.state === 'inactive') {
        recorderStream = await navigator.mediaDevices.getUserMedia({ audio: true }); mediaRecorder = new MediaRecorder(recorderStream); const chunks: BlobPart[] = []; mediaRecorder.ondataavailable = e => chunks.push(e.data); mediaRecorder.onstop = () => { const url = URL.createObjectURL(new Blob(chunks, { type: 'audio/webm' })); const a = document.createElement('a'); a.href = url; a.download = 'loi-chuc-cua-vy.webm'; a.click(); URL.revokeObjectURL(url) }; mediaRecorder.start(); button.textContent = 'Dừng & lưu ghi âm'
      } else { mediaRecorder.stop(); recorderStream?.getTracks().forEach(t => t.stop()); button.textContent = 'Bắt đầu ghi âm' }
    } catch { hooks.toast('Không thể truy cập microphone trên trình duyệt này') }
  }
  if (target.id === 'camera-start') {
    try { cameraStream = await navigator.mediaDevices.getUserMedia({ video: true }); const video = $('#camera-preview') as HTMLVideoElement; video.srcObject = cameraStream; video.classList.add('is-visible') }
    catch { hooks.toast('Camera chưa được cấp quyền') }
  }
  if (target.id === 'selfie') { hooks.toast('Selfie nhóm · camera sẽ lưu ảnh vào Album'); const video = $('#camera-preview') as HTMLVideoElement; if (video.videoWidth) { const c = document.createElement('canvas'); c.width = video.videoWidth; c.height = video.videoHeight; c.getContext('2d')!.drawImage(video, 0, 0); ($('#album-preview')).style.backgroundImage = `url(${c.toDataURL()})` } }
  if (target.id === 'album-open' || target.id === 'upload-album') $('#album-upload').click()
  if (target.id === 'set-wallpaper') { const preview = $('#album-preview'); const bg = preview.style.backgroundImage; if (bg) { $('#phone-home').style.backgroundImage = bg; hooks.toast('Đã đặt hình nền') } else hooks.toast('Hãy tải ảnh vào Album trước') }
})

$('#photo-upload').addEventListener('change', e => { const file = (e.target as HTMLInputElement).files?.[0]; if (!file) return; const url = URL.createObjectURL(file); hooks.toast('Đã thêm ảnh nhân vật vào Album'); $('#album-preview').style.backgroundImage = `url(${url})`; window.dispatchEvent(new CustomEvent('birthday:photo', { detail: url })) })
$('#album-upload').addEventListener('change', e => { const file = (e.target as HTMLInputElement).files?.[0]; if (!file) return; $('#album-preview').style.backgroundImage = `url(${URL.createObjectURL(file)})`; hooks.toast('Ảnh đã được thêm vào Album') })
$('#passcode').addEventListener('keydown', e => { if ((e as KeyboardEvent).key === 'Enter') unlockPhone() })

function setPaused(value: boolean): void {
  paused = value; $('#pause-screen').classList.toggle('is-visible', value); if (value) { input.unlockPointer(); game.pause() } else if (active) { game.resume(); if (window.matchMedia('(pointer:fine)').matches) input.lockPointer() }
}
window.addEventListener('keydown', e => {
  if (e.code === 'Escape' && active && !$('#phone').classList.contains('is-visible')) { setPaused(!paused); e.preventDefault() }
  if (e.code === 'KeyE' && active && !paused) { game.interact(); e.preventDefault() }
  if (e.code === 'KeyQ') { $('#hand').click() }
})
$('#map-toggle').addEventListener('click', () => $('#room-map').classList.toggle('is-open'))
$('#interact').addEventListener('click', () => game.interact())
canvas.addEventListener('click', () => { if (active && !paused && !window.matchMedia('(pointer: coarse)').matches) input.lockPointer() })
let touchLook: { id: number; x: number; y: number } | undefined
canvas.addEventListener('pointerdown', e => { if (e.pointerType === 'touch' && active) { touchLook = { id: e.pointerId, x: e.clientX, y: e.clientY }; canvas.setPointerCapture(e.pointerId) } })
canvas.addEventListener('pointermove', e => { if (touchLook?.id === e.pointerId) { input.addTouchLook(e.clientX - touchLook.x, e.clientY - touchLook.y); touchLook.x = e.clientX; touchLook.y = e.clientY } })
canvas.addEventListener('pointerup', e => { if (touchLook?.id === e.pointerId) touchLook = undefined })

function refreshDate(): void {
  const now = new Date()
  $('#today').textContent = new Intl.DateTimeFormat('vi-VN', { weekday: 'long', day: '2-digit', month: '2-digit', year: 'numeric' }).format(now)
}
refreshDate(); window.setInterval(refreshDate, 60_000)

function frame(now: number): void {
  const dt = Math.min(0.05, (now - lastTime) / 1000); lastTime = now
  input.update(dt)
  if (active && !paused) game.step(dt)
  game.render(0, dt)
  requestAnimationFrame(frame)
}
requestAnimationFrame(frame)

;(window as unknown as { __game: unknown }).__game = { game, input }
