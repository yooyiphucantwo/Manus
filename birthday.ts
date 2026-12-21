import * as THREE from 'three'
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js'
import type { Audio } from '../engine/audio'
import type { Input } from '../engine/input'
import type { Renderer } from '../engine/renderer'

export const ROOMS = [
  'Phòng ngủ chính', 'Phòng nhỏ', 'Phòng đọc sách', 'Phòng sáng tạo', 'Tiệc sinh nhật', 'Ngoài sân',
]
const SAVE_KEY = 'khanhvy-birthday-v1'
const AUDIO_URL = `${import.meta.env.BASE_URL}media/HappyBirthdayToYou.m4a`
const VIDEO_URL = `${import.meta.env.BASE_URL}media/Anvy1.mp4`
const MODEL_URLS = import.meta.glob('../../assets/models/*.glb', { eager: true, query: '?url', import: 'default' }) as Record<string, string>

type Item = { id: string; label: string; mesh: THREE.Object3D; kind: 'pickup' | 'action'; room: number; taken?: boolean; basePosition: THREE.Vector3 }
type Persisted = { room: number; visited: number[]; progress: number; windowOpen: boolean; candlesOut: boolean; phoneUnlocked: boolean; finished: boolean; heldId?: string; itemPositions: Record<string, [number, number, number]> }

const freshSave = (): Persisted => ({ room: 0, visited: [0], progress: 0, windowOpen: false, candlesOut: false, phoneUnlocked: false, finished: false, itemPositions: {} })
function readSave(): Persisted {
  try { return { ...freshSave(), ...JSON.parse(localStorage.getItem(SAVE_KEY) ?? '{}') } }
  catch { return freshSave() }
}
function saveGame(data: Persisted): void { try { localStorage.setItem(SAVE_KEY, JSON.stringify(data)) } catch { /* private browsing */ } }

const mat = (color: string, roughness = 0.78, metalness = 0): THREE.MeshStandardMaterial => new THREE.MeshStandardMaterial({ color, roughness, metalness })
function box(w: number, h: number, d: number, material: THREE.Material): THREE.Mesh { const m = new THREE.Mesh(new THREE.BoxGeometry(w, h, d), material); m.castShadow = true; m.receiveShadow = true; return m }

export type BirthdayHooks = {
  hint(label: string, visible: boolean): void
  room(room: number): void
  story(title: string, text: string, choices?: string[]): void
  phone(show: boolean): void
  toast(text: string): void
  progress(value: number): void
  loading(show: boolean): void
  candles(out: boolean): void
  deviceApp(app: string): void
}

/** Fixed-position first-person room experience. The player looks around but never walks. */
export class BirthdayExperience {
  readonly scene = new THREE.Scene()
  readonly camera = new THREE.PerspectiveCamera(66, 1, 0.08, 80)
  readonly state = readSave()
  private readonly ray = new THREE.Raycaster()
  private readonly center = new THREE.Vector2(0, 0)
  private readonly loader = new GLTFLoader()
  private items: Item[] = []
  private roomRoot = new THREE.Group()
  private carried?: Item
  private yaw = 0
  private pitch = -0.03
  private elapsed = 0
  private focus?: Item
  private video?: HTMLVideoElement
  private videoTexture?: THREE.VideoTexture
  private cakeFlames: THREE.Group[] = []
  private curtains: THREE.Object3D[] = []
  private windowGroup?: THREE.Group
  private sun?: THREE.DirectionalLight
  private ambient?: THREE.HemisphereLight
  private seasonal: 'Xuân' | 'Hạ' | 'Thu' | 'Đông' = 'Xuân'
  private soundBuffer?: AudioBuffer
  private pointerStart?: { x: number; y: number }
  private bedModelReady = false
  private portraitSurface?: THREE.Mesh

  constructor(private readonly renderer: Renderer, private readonly input: Input, private readonly audio: Audio, private readonly hooks: BirthdayHooks) {
    this.scene.background = new THREE.Color('#1a223c')
    this.scene.fog = new THREE.Fog('#1a223c', 14, 38)
    this.camera.position.set(0, 1.58, 4.5)
    this.camera.rotation.order = 'YXZ'
    this.renderer.gl.shadowMap.enabled = true
    const month = new Date().getMonth()
    this.seasonal = month >= 2 && month <= 4 ? 'Xuân' : month >= 5 && month <= 7 ? 'Hạ' : month >= 8 && month <= 10 ? 'Thu' : 'Đông'
    this.buildRoom(this.state.room)
    this.audio.load(AUDIO_URL).then(b => { this.soundBuffer = b }).catch(() => undefined)
    window.addEventListener('pointerdown', this.onPointerDown)
    window.addEventListener('pointerup', this.onPointerUp)
    window.addEventListener('keydown', this.onKey)
    window.addEventListener('birthday:interact', this.onInteract as EventListener)
    window.addEventListener('birthday:scene', this.onScene as EventListener)
    window.addEventListener('birthday:story', this.onStory as EventListener)
    window.addEventListener('birthday:choice', this.onChoice as EventListener)
    window.addEventListener('birthday:blow', this.onBlow as EventListener)
    window.addEventListener('birthday:phone', this.onPhone as EventListener)
    window.addEventListener('birthday:place', this.onPlace as EventListener)
    window.addEventListener('birthday:rotate', this.onRotate as EventListener)
    window.addEventListener('birthday:grab', this.onGrab as EventListener)
    window.addEventListener('birthday:photo', this.onPhoto as EventListener)
  }

  get currentRoom(): number { return this.state.room }
  get roomName(): string { return ROOMS[this.state.room] }
  get progress(): number { return this.state.progress }

  start(): void {
    this.input.endFrame()
    this.hooks.room(this.state.room)
    this.hooks.progress(this.state.progress)
  }

  interact(): void {
    if (this.carried) { this.placeHeld(); return }
    if (this.focus) this.activate(this.focus)
  }

  grabFocused(): void {
    if (!this.focus) { this.hooks.toast('Nhìn vào một món đồ trước nhé'); return }
    if (this.focus.id === 'điện thoại' && !this.state.phoneUnlocked) { this.hooks.phone(true); return }
    this.pickup(this.focus)
  }

  step(dt: number): void {
    this.elapsed += dt
    const look = this.input.takeLook()
    this.yaw -= look.x
    this.pitch = THREE.MathUtils.clamp(this.pitch + look.y, -1.1, 0.65)
    this.camera.rotation.set(this.pitch, this.yaw, 0, 'YXZ')
    if (this.input.consume('interact') || this.input.consume('confirm')) this.interact()
    if (this.input.consume('dash')) this.rotateHeld()
    this.animateRoom(dt)
    this.updateFocus()
    this.updateCarried()
    this.updateLighting()
    this.input.endFrame()
  }

  render(_alpha: number, _frameSeconds: number): void { this.renderer.render(this.scene, this.camera) }

  pause(): void { this.input.unlockPointer() }
  resume(): void { this.input.lockPointer() }
  toTitle(): void { this.input.unlockPointer() }

  dispose(): void {
    window.removeEventListener('pointerdown', this.onPointerDown)
    window.removeEventListener('pointerup', this.onPointerUp)
    window.removeEventListener('keydown', this.onKey)
    window.removeEventListener('birthday:interact', this.onInteract as EventListener)
    window.removeEventListener('birthday:scene', this.onScene as EventListener)
    window.removeEventListener('birthday:story', this.onStory as EventListener)
    window.removeEventListener('birthday:choice', this.onChoice as EventListener)
    window.removeEventListener('birthday:blow', this.onBlow as EventListener)
    window.removeEventListener('birthday:phone', this.onPhone as EventListener)
    window.removeEventListener('birthday:place', this.onPlace as EventListener)
    window.removeEventListener('birthday:rotate', this.onRotate as EventListener)
    window.removeEventListener('birthday:grab', this.onGrab as EventListener)
    window.removeEventListener('birthday:photo', this.onPhoto as EventListener)
    this.video?.pause()
    this.videoTexture?.dispose()
  }

  changeRoom(index: number): void {
    if (index < 0 || index >= ROOMS.length || index === this.state.room) return
    this.hooks.loading(true)
    window.setTimeout(() => {
      const traveling = this.carried
      if (traveling) { traveling.mesh.removeFromParent(); this.carried = undefined }
      this.state.room = index
      if (!this.state.visited.includes(index)) this.state.visited.push(index)
      this.buildRoom(index)
      if (traveling) {
        traveling.room = index; traveling.taken = true; this.carried = traveling
        this.camera.add(traveling.mesh); traveling.mesh.position.set(0.34, -0.35, -0.8); traveling.mesh.rotation.set(0.2, 0.15, 0); this.scene.add(this.camera)
      }
      this.hooks.room(index)
      saveGame(this.state)
      this.hooks.loading(false)
      this.hooks.toast(ROOMS[index])
      if (index === 4 && this.state.progress >= 4) this.hooks.story('Bữa tiệc dành cho Vy', 'Ánh đèn vàng, những lời chúc và chiếc bánh nhỏ đang chờ bạn.', ['Thổi nến', 'Chụp ảnh nhóm', 'Ở lại thêm một chút'])
      if (index === 5 && !this.state.finished) this.hooks.story('Một buổi tối đáng nhớ', 'Cánh cửa mở ra khu vườn nhỏ. Có tiếng chuông xe đạp vang lên ở ngoài cổng.', ['Ra ngoài xem', 'Gọi mọi người', 'Chờ thêm một lát'])
    }, 420)
  }

  chooseStory(index: number): void {
    this.state.progress = Math.min(8, this.state.progress + 1)
    this.hooks.progress(this.state.progress)
    if (this.state.progress === 3) this.hooks.story('Tin nhắn mới · Phúc An', '“Vy ơi, tớ có một món quà nhỏ. Cậu muốn nghe tớ hát không?”', ['Nghe thử đi', 'Để lần sau nhé', 'Gửi một sticker cảm ơn'])
    else if (this.state.progress >= 8) {
      this.state.finished = true
      this.hooks.story('Khép lại một ngày thật đẹp', 'Bạn có thể tiếp tục khám phá mọi căn phòng. Chúc mừng sinh nhật, Khánh Vy!', ['Tự do khám phá', 'Quay lại phòng ngủ', 'Ra sân ngắm nhà'])
    } else {
      const lines = [
        ['Bạn nhìn quanh căn phòng, ánh nắng cuối ngày dịu dàng trên tấm rèm.', 'Một lời chúc dễ thương hiện lên trên điện thoại.', 'Có tiếng cười khe khẽ vọng lại từ phía phòng khách.'],
        ['Bạn chọn một món đồ nhỏ làm kỷ niệm.', 'Bên cửa sổ, gió lay nhẹ những dải ruy-băng.', 'Trong cuốn sổ có một dòng chữ viết tay nguệch ngoạc.'],
        ['Một thông báo mới khiến bạn mỉm cười.', 'Bữa tiệc đang dần rộn ràng hơn.', 'Bạn cảm thấy hôm nay được mọi người yêu thương thật nhiều.'],
      ][this.state.progress % 3]
      this.hooks.story('Một ngày dành cho Vy', lines[index % lines.length], ['Tiếp tục câu chuyện', 'Nhắn lại cho Phúc An', 'Khám phá căn phòng'])
    }
    saveGame(this.state)
  }

  blowCandles(): void {
    if (this.state.candlesOut) {
      this.state.candlesOut = false
      this.hooks.candles(false)
      this.setCandles(true)
      this.hooks.toast('Nến đã được thắp lại')
      saveGame(this.state)
      return
    }
    this.state.candlesOut = true
    this.hooks.candles(true)
    this.setCandles(false)
    this.hooks.toast('Phù… ước một điều nhé!')
    this.audio.play('win')
    saveGame(this.state)
    if (this.state.progress >= 3 && this.soundBuffer) this.audio.playBuffer(this.soundBuffer, 'sfx')
  }

  private buildRoom(index: number): void {
    this.scene.remove(this.roomRoot)
    this.disposeTree(this.roomRoot)
    this.roomRoot = new THREE.Group()
    this.items = []
    this.cakeFlames = []
    this.curtains = []
    this.windowGroup = undefined
    this.video?.pause()
    this.video = undefined
    this.videoTexture?.dispose()
    this.videoTexture = undefined
    this.portraitSurface = undefined
    const outdoor = index === 5
    const colors = [
      ['#ead6c4', '#f5d9d0', '#bd9672'], ['#d9e0d0', '#f1e7d5', '#81916e'], ['#ddd8ec', '#f0e1d8', '#81759f'],
      ['#dde7e8', '#f2e0d7', '#708f94'], ['#f6dbe3', '#fff0d1', '#bb7885'], ['#344b58', '#4b6e69', '#38504b'],
    ]
    const [wallColor, accent, woodColor] = colors[index]
    const wall = mat(wallColor, 0.94), trim = mat('#fff8ee'), wood = mat(woodColor), floorMat = mat(outdoor ? '#67815f' : '#d1ad8a'), fabric = mat(index === 4 ? '#d993a6' : '#d7b8a7')
    this.scene.fog = outdoor ? new THREE.Fog('#25384e', 18, 72) : new THREE.Fog(wallColor, 15, 32)
    this.scene.background = new THREE.Color(outdoor ? '#182c45' : wallColor)
    this.ambient = new THREE.HemisphereLight(outdoor ? '#a5c4ff' : '#fff1dd', outdoor ? '#253d32' : '#725d55', outdoor ? 0.8 : 1.35)
    this.roomRoot.add(this.ambient)
    this.sun = new THREE.DirectionalLight(outdoor ? '#abc8ff' : '#fff0d9', outdoor ? 1.2 : 2.1)
    this.sun.position.set(-3, 6, 4)
    this.sun.castShadow = true
    this.sun.shadow.mapSize.set(1024, 1024)
    this.sun.shadow.camera.left = -9; this.sun.shadow.camera.right = 9; this.sun.shadow.camera.top = 8; this.sun.shadow.camera.bottom = -8
    this.roomRoot.add(this.sun)
    const floor = new THREE.Mesh(new THREE.PlaneGeometry(outdoor ? 60 : 10, outdoor ? 60 : 10), floorMat)
    floor.rotation.x = -Math.PI / 2; floor.position.y = 0; floor.receiveShadow = true; this.roomRoot.add(floor)
    if (!outdoor) {
      this.addBox(this.roomRoot, 10, 3.6, 0.24, wall, 0, 1.8, -5)
      this.addBox(this.roomRoot, 0.24, 3.6, 10, wall, -5, 1.8, 0)
      this.addBox(this.roomRoot, 0.24, 3.6, 10, wall, 5, 1.8, 0)
      this.addBox(this.roomRoot, 10, 3.6, 0.24, wall, 0, 1.8, 5)
      this.addBox(this.roomRoot, 10, 0.12, 10, mat('#faf3ea'), 0, 3.65, 0)
      this.addBox(this.roomRoot, 10, 0.16, 0.2, trim, 0, 0.18, -4.78)
      this.makeWindow(mat(accent), fabric)
      this.addBed(wood, fabric, index)
      this.addCabinet(wood, trim)
      this.addClock(trim, wood)
      this.addChair(wood, fabric)
      this.addDesk(wood, trim, index)
      this.addTV(wood)
      this.addPhotoWall(mat(accent), trim, index)
      this.addDoor(index)
      this.addRug(index === 4 ? '#d9a3af' : '#bd9883')
      if (index === 4) this.addParty(mat(accent), wood)
      this.addPickup('gối-vải', 'Gối mềm', 'pillow', new THREE.Vector3(-0.3, 0.85, -1.7), fabric, 0.38)
      this.addPickup('quyển-sổ', 'Cuốn sổ nhỏ', 'book', new THREE.Vector3(1.7, 0.94, 0.7), mat('#59706a'), 0.27)
      this.addPickup('đèn-bàn', 'Đèn ngủ', 'lamp', new THREE.Vector3(-1.55, 1.08, 0.15), mat('#e4c18d'), 0.35)
    } else {
      this.addGarden(wood, fabric, accent)
      this.addOutdoorHouse(wall, trim)
      this.addPickup('chậu-hoa', 'Chậu hoa nhỏ', 'plant', new THREE.Vector3(-1.3, 0.22, 1.8), fabric, 0.42)
      this.addPickup('đèn-lồng', 'Đèn lồng', 'lamp', new THREE.Vector3(1.2, 0.5, 1.5), mat('#f2c878'), 0.32)
      this.addStoryObject('xe-đạp', 'Chiếc xe đạp', new THREE.Vector3(1.5, 0.1, -2.5), 'bike')
    }
    this.addSeasonalDetails(index, outdoor)
    if (index === 4 || this.state.candlesOut === false) this.setCandles(!this.state.candlesOut)
    this.scene.add(this.roomRoot)
    this.camera.position.set(outdoor ? 0 : 0, 1.58, outdoor ? 5.6 : 4.5)
    this.yaw = 0; this.pitch = -0.03; this.camera.rotation.set(this.pitch, this.yaw, 0, 'YXZ')
    if (this.state.heldId) this.restoreHeld()
  }

  private addBox(parent: THREE.Object3D, w: number, h: number, d: number, material: THREE.Material, x: number, y: number, z: number): THREE.Mesh {
    const mesh = box(w, h, d, material); mesh.position.set(x, y, z); parent.add(mesh); return mesh
  }

  private addBed(wood: THREE.Material, fabric: THREE.Material, room: number): void {
    const group = new THREE.Group(); group.name = 'bed'; group.position.set(-1.65, 0, -2.95)
    this.addBox(group, 2.65, 0.3, 3.2, wood, 0, 0.38, 0)
    const mattress = this.addBox(group, 2.48, 0.3, 3, mat(room === 4 ? '#f3b9c5' : '#fff1e7'), 0, 0.63, 0)
    this.addBox(group, 2.48, 0.2, 1.7, fabric, 0, 0.84, 0.3)
    this.addBox(group, 0.9, 0.18, 0.55, mat('#fff7ec'), -0.57, 0.87, -0.95)
    this.addBox(group, 0.9, 0.18, 0.55, mat('#f8e9dd'), 0.57, 0.87, -0.95)
    const head = this.addBox(group, 2.72, 1.3, 0.2, wood, 0, 0.76, -1.62)
    head.material = mat(room === 4 ? '#b87482' : '#9f795f')
    this.roomRoot.add(group)
    this.addItem({ id: 'giường', label: 'Giường · ngồi / nằm', mesh: group, kind: 'action', room })
    mattress.userData.surface = true
    if (!this.bedModelReady && MODEL_URLS['../../assets/models/cozy_birthday_bed.glb']) {
      this.bedModelReady = true
      const url = MODEL_URLS['../../assets/models/cozy_birthday_bed.glb']
      this.loader.load(url, gltf => {
        const model = gltf.scene; model.scale.setScalar(1); model.position.set(-1.65, 0.54, -2.95); model.rotation.y = Math.PI
        model.traverse(o => { if ((o as THREE.Mesh).isMesh) { (o as THREE.Mesh).castShadow = true; (o as THREE.Mesh).receiveShadow = true } })
        this.roomRoot.add(model)
      }, undefined, () => undefined)
    }
  }

  private addCabinet(wood: THREE.Material, trim: THREE.Material): void {
    const g = new THREE.Group(); g.position.set(3.65, 0, -3.95)
    this.addBox(g, 1.65, 1.55, 0.75, wood, 0, 0.78, 0)
    for (let i = 0; i < 2; i += 1) {
      const drawer = box(0.66, 0.55, 0.06, mat(i ? '#b99877' : '#c8aa8e')); drawer.position.set((i ? 1 : -1) * 0.42, 0.38 + i * 0.72, 0.42); drawer.userData.baseY = drawer.position.y; g.add(drawer)
      const knob = new THREE.Mesh(new THREE.SphereGeometry(0.055, 12, 10), trim); knob.position.set(drawer.position.x, drawer.position.y, 0.49); g.add(knob)
      const item = this.addItem({ id: `ngăn kéo ${i + 1}`, label: `Ngăn kéo ${i + 1} · mở / đóng`, mesh: drawer, kind: 'action', room: this.state.room })
      item.mesh.userData.drawer = true
    }
    this.roomRoot.add(g)
    this.addItem({ id: 'tủ nhỏ', label: 'Tủ nhỏ · mở / cầm', mesh: g, kind: 'action', room: this.state.room })
    this.addBox(this.roomRoot, 1.55, 0.06, 0.8, trim, 3.65, 1.6, -3.95)
  }

  private addClock(trim: THREE.Material, wood: THREE.Material): void {
    const group = new THREE.Group(); group.position.set(0.5, 2.15, -4.72)
    const back = new THREE.Mesh(new THREE.CylinderGeometry(0.43, 0.43, 0.12, 48), wood); back.rotation.x = Math.PI / 2; group.add(back)
    const face = new THREE.Mesh(new THREE.CircleGeometry(0.38, 48), trim); face.position.z = 0.07; group.add(face)
    for (let i = 0; i < 12; i += 1) { const a = i / 12 * Math.PI * 2; const dot = new THREE.Mesh(new THREE.SphereGeometry(0.018, 8, 8), mat('#76594e')); dot.position.set(Math.sin(a) * 0.31, Math.cos(a) * 0.31, 0.09); group.add(dot) }
    const hour = new THREE.Mesh(new THREE.BoxGeometry(0.035, 0.18, 0.018), mat('#513c3a')); hour.position.set(0, 0.08, 0.1); hour.rotation.z = -0.8; group.add(hour); hour.userData.hand = 'hour'
    const minute = new THREE.Mesh(new THREE.BoxGeometry(0.022, 0.26, 0.018), mat('#4d4a50')); minute.position.set(0, 0.12, 0.11); minute.rotation.z = -1.1; group.add(minute); minute.userData.hand = 'minute'
    this.roomRoot.add(group)
    this.addItem({ id: 'đồng hồ', label: 'Đồng hồ · đặt lại giờ thật', mesh: group, kind: 'action', room: this.state.room })
  }

  private addChair(wood: THREE.Material, fabric: THREE.Material): void {
    const g = new THREE.Group(); g.position.set(2.65, 0, 0.6)
    this.addBox(g, 0.85, 0.13, 0.85, fabric, 0, 0.65, 0); this.addBox(g, 0.85, 0.85, 0.13, wood, 0, 1.12, -0.36)
    for (const x of [-0.32, 0.32]) for (const z of [-0.32, 0.32]) this.addBox(g, 0.1, 0.66, 0.1, wood, x, 0.33, z)
    this.roomRoot.add(g); this.addItem({ id: 'ghế', label: 'Ghế · ngồi', mesh: g, kind: 'action', room: this.state.room })
  }

  private addDesk(wood: THREE.Material, trim: THREE.Material, room: number): void {
    const g = new THREE.Group(); g.position.set(1.72, 0, -1.7)
    this.addBox(g, 2.3, 0.14, 1.05, wood, 0, 0.94, 0)
    for (const x of [-0.95, 0.95]) this.addBox(g, 0.13, 0.94, 0.92, wood, x, 0.47, 0)
    this.addBox(g, 0.06, 0.06, 0.06, trim, -0.52, 1.02, 0.1)
    this.roomRoot.add(g)
    const phone = this.makePhone(new THREE.Vector3(1.2, 1.06, -1.62)); this.roomRoot.add(phone)
    this.addItem({ id: 'điện thoại', label: 'Điện thoại · nhặt lên', mesh: phone, kind: 'pickup', room })
    this.addItem({ id: 'bàn', label: 'Bàn học', mesh: g, kind: 'action', room })
    if (room === 4) {
      const cake = this.makeCake(new THREE.Vector3(0.48, 1.03, -1.5)); this.roomRoot.add(cake)
      this.addItem({ id: 'bánh sinh nhật', label: 'Bánh sinh nhật · thổi nến', mesh: cake, kind: 'action', room })
    }
  }

  private makePhone(at: THREE.Vector3): THREE.Group {
    const g = new THREE.Group(); g.position.copy(at); g.rotation.x = -Math.PI / 2.7; g.scale.set(0.25, 0.48, 0.04)
    const body = box(1, 1.85, 0.12, mat('#1b1c24', 0.25, 0.45)); g.add(body)
    const screen = new THREE.Mesh(new THREE.PlaneGeometry(0.89, 1.68), new THREE.MeshBasicMaterial({ color: '#bcd2ce' })); screen.position.z = 0.066; g.add(screen)
    const notch = box(0.28, 0.06, 0.006, mat('#151820')); notch.position.set(0, 0.81, 0.073); g.add(notch)
    g.userData.type = 'phone'; return g
  }

  private addTV(wood: THREE.Material): void {
    const g = new THREE.Group(); g.position.set(-3.75, 1.15, -1.55); g.rotation.y = Math.PI / 2
    const shell = new THREE.Mesh(new THREE.BoxGeometry(1.62, 1.28, 0.52), wood); shell.castShadow = true; g.add(shell)
    const screen = new THREE.Mesh(new THREE.PlaneGeometry(1.3, 1.08), mat('#12151d', 0.34)); screen.position.z = 0.267; g.add(screen)
    const speaker = new THREE.Mesh(new THREE.BoxGeometry(0.12, 0.68, 0.03), mat('#4c4540')); speaker.position.set(0.69, -0.02, 0.27); g.add(speaker)
    for (let i = 0; i < 2; i += 1) { const knob = new THREE.Mesh(new THREE.CylinderGeometry(0.07, 0.07, 0.06, 16), mat('#d7c3ad')); knob.rotation.x = Math.PI / 2; knob.position.set(0.65, 0.42 - i * 0.24, 0.3); g.add(knob) }
    this.roomRoot.add(g); this.addItem({ id: 'tivi', label: 'Tivi CRT · bật / điều khiển', mesh: g, kind: 'action', room: this.state.room })
    const remote = box(0.13, 0.34, 0.07, mat('#26252a')); remote.position.set(-2.4, 0.9, -0.1); this.roomRoot.add(remote)
    this.addItem({ id: 'remote', label: 'Điều khiển TV · đổi video / âm lượng', mesh: remote, kind: 'action', room: this.state.room })
  }

  private addPhotoWall(accent: THREE.Material, trim: THREE.Material, room: number): void {
    const picture = (x: number, y: number, z: number, color: string, s = 0.68) => {
      const frame = box(s, s * 0.8, 0.08, trim); frame.position.set(x, y, z); this.roomRoot.add(frame)
      const canvas = document.createElement('canvas'); canvas.width = 128; canvas.height = 96
      const ctx = canvas.getContext('2d')!; const grad = ctx.createLinearGradient(0, 0, 128, 96); grad.addColorStop(0, color); grad.addColorStop(1, '#f8d8bf'); ctx.fillStyle = grad; ctx.fillRect(0, 0, 128, 96)
      ctx.fillStyle = 'rgba(255,255,255,.72)'; ctx.beginPath(); ctx.arc(64, 42, 21, 0, Math.PI * 2); ctx.fill(); ctx.fillStyle = 'rgba(83,75,91,.35)'; ctx.fillRect(20, 73, 88, 9); ctx.font = '12px sans-serif'; ctx.fillStyle = '#735b66'; ctx.fillText(room === 0 ? 'Vy, tuổi 18' : 'Những điều dễ thương', 12, 90)
      const tex = new THREE.CanvasTexture(canvas); const img = new THREE.Mesh(new THREE.PlaneGeometry(s * 0.78, s * 0.58), new THREE.MeshBasicMaterial({ map: tex })); img.position.set(x, y, z + 0.05); this.roomRoot.add(img)
    }
    picture(-3.1, 2.15, -4.73, '#c78e9b'); picture(-2.05, 2.1, -4.73, '#abc1ad', 0.58); picture(2.3, 2.3, -4.73, '#b7a6cd', 0.48)
    const shelf = box(1.9, 0.09, 0.28, accent); shelf.position.set(-3.35, 1.45, -4.62); this.roomRoot.add(shelf)
    const frame = box(0.58, 0.38, 0.06, trim); frame.position.set(-3.35, 1.7, -4.6); this.roomRoot.add(frame)
  }

  private addDoor(index: number): void {
    const door = new THREE.Group(); door.position.set(4.87, 1.12, 1.45)
    const panel = box(0.12, 2.2, 1.15, mat('#936b54')); panel.position.z = -0.1; door.add(panel)
    const knob = new THREE.Mesh(new THREE.SphereGeometry(0.07, 12, 10), mat('#d8bb81')); knob.position.set(-0.11, 0, 0.3); door.add(knob)
    this.roomRoot.add(door)
    this.addItem({ id: 'cửa', label: index === 5 ? 'Cửa nhà · vào trong' : 'Cửa · mở lối sang phòng kế', mesh: door, kind: 'action', room: index })
  }

  private addRug(color: string): void {
    const rug = new THREE.Mesh(new THREE.CircleGeometry(1.7, 48), mat(color)); rug.rotation.x = -Math.PI / 2; rug.position.set(0, 0.02, 1.05); this.roomRoot.add(rug)
    for (let i = 0; i < 4; i += 1) { const deco = new THREE.Mesh(new THREE.TorusGeometry(1.55 - i * 0.2, 0.014, 6, 64), mat('#ead7bf')); deco.rotation.x = Math.PI / 2; deco.position.set(0, 0.03 + i * 0.002, 1.05); this.roomRoot.add(deco) }
  }

  private makeWindow(accent: THREE.Material, fabric: THREE.Material): void {
    const g = new THREE.Group(); g.position.set(-4.86, 2.05, -0.7)
    const panel = new THREE.Mesh(new THREE.PlaneGeometry(1.65, 1.42), new THREE.MeshBasicMaterial({ color: '#7eafc1' })); g.add(panel)
    const frame = new THREE.Mesh(new THREE.BoxGeometry(1.85, 1.62, 0.11), mat('#fff4e6')); frame.position.z = -0.08; g.add(frame)
    const inner = new THREE.Mesh(new THREE.PlaneGeometry(1.65, 1.42), new THREE.MeshBasicMaterial({ color: '#8dc9d7' })); inner.position.z = 0.07; g.add(inner)
    const center = box(0.045, 1.42, 0.045, mat('#f3e2cf')); center.position.z = 0.1; g.add(center)
    for (const x of [-0.9, 0.9]) { const curtain = box(0.48, 1.82, 0.16, fabric); curtain.position.set(x * 0.75, 0, 0.12); g.add(curtain); this.curtains.push(curtain) }
    const shutter = box(0.055, 1.42, 0.05, accent); shutter.position.set(0.74, 0, 0.14); g.add(shutter)
    this.roomRoot.add(g); this.windowGroup = g
    this.addItem({ id: 'cửa sổ', label: this.state.windowOpen ? 'Cửa sổ · đóng lại' : 'Cửa sổ · mở để đón gió', mesh: g, kind: 'action', room: this.state.room })
  }

  private addParty(accent: THREE.Material, wood: THREE.Material): void {
    for (let i = 0; i < 12; i += 1) {
      const bead = new THREE.Mesh(new THREE.SphereGeometry(0.045, 8, 8), mat(i % 2 ? '#f5ce77' : '#e895aa'))
      const t = i / 11; bead.position.set(-4.2 + t * 8.4, 3.05 - Math.sin(t * Math.PI) * 0.5, -4.35); this.roomRoot.add(bead)
    }
    for (const [x, color] of [[-2.5, '#f7d67b'], [0, '#fff0d1'], [2.5, '#efb1bd']] as [number, string][]) {
      const light = new THREE.PointLight(color, 1.8, 5); light.position.set(x, 2.65, -1.7); this.roomRoot.add(light)
      const shade = new THREE.Mesh(new THREE.SphereGeometry(0.16, 16, 12), new THREE.MeshBasicMaterial({ color })); shade.position.copy(light.position); this.roomRoot.add(shade)
    }
    this.addBox(this.roomRoot, 1.8, 0.1, 0.85, wood, -3, 0.9, -1)
    for (let i = 0; i < 3; i += 1) {
      const body = new THREE.Mesh(new THREE.CapsuleGeometry(0.17, 0.56, 3, 8), mat(['#e9b0a5', '#b3c4ad', '#f0d28e'][i])); body.position.set(-3 + i * 0.75, 1.23, -0.65); this.roomRoot.add(body)
      const head = new THREE.Mesh(new THREE.SphereGeometry(0.16, 16, 12), mat('#d8ad8b')); head.position.set(-3 + i * 0.75, 1.73, -0.65); this.roomRoot.add(head)
      const name = this.makeTextPlane(['Vy', 'Phúc An', 'Gia đình'][i], '#fff2cb'); name.position.set(-3 + i * 0.75, 2.1, -0.65); this.roomRoot.add(name)
    }
    const photo = new THREE.Mesh(new THREE.BoxGeometry(0.4, 0.62, 0.05), accent); photo.position.set(3.5, 1.55, -4.3); this.roomRoot.add(photo)
    this.portraitSurface = new THREE.Mesh(new THREE.PlaneGeometry(0.34, 0.54), new THREE.MeshBasicMaterial({ color: '#d5b2a5' })); this.portraitSurface.position.set(3.5, 1.55, -4.265); this.roomRoot.add(this.portraitSurface)
  }

  private makeTextPlane(text: string, color: string): THREE.Mesh {
    const c = document.createElement('canvas'); c.width = 256; c.height = 96; const ctx = c.getContext('2d')!
    ctx.clearRect(0, 0, c.width, c.height); ctx.font = 'bold 42px sans-serif'; ctx.textAlign = 'center'; ctx.fillStyle = color; ctx.shadowColor = '#7d5360'; ctx.shadowBlur = 8; ctx.fillText(text, 128, 58)
    const tex = new THREE.CanvasTexture(c); return new THREE.Mesh(new THREE.PlaneGeometry(0.8, 0.3), new THREE.MeshBasicMaterial({ map: tex, transparent: true, depthWrite: false }))
  }

  private addGarden(wood: THREE.Material, fabric: THREE.Material, accent: THREE.Material): void {
    const moon = new THREE.Mesh(new THREE.SphereGeometry(0.62, 24, 18), new THREE.MeshBasicMaterial({ color: '#f7e7bd' })); moon.position.set(-8, 8, -18); this.roomRoot.add(moon)
    const stars = new THREE.BufferGeometry(); const pts: number[] = []; for (let i = 0; i < 180; i += 1) pts.push((Math.random() - 0.5) * 46, 4 + Math.random() * 17, -5 - Math.random() * 30)
    stars.setAttribute('position', new THREE.Float32BufferAttribute(pts, 3)); const cloud = new THREE.Points(stars, new THREE.PointsMaterial({ color: '#fff0c9', size: 0.055, transparent: true, opacity: 0.8 })); this.roomRoot.add(cloud)
    for (let i = 0; i < 5; i += 1) {
      const trunk = new THREE.Mesh(new THREE.CylinderGeometry(0.12, 0.18, 2.2, 9), wood); trunk.position.set(-7 + i * 3.5, 1.05, -7 - (i % 2) * 3); this.roomRoot.add(trunk)
      const crown = new THREE.Mesh(new THREE.IcosahedronGeometry(1.15 + (i % 2) * 0.3, 1), mat(i % 2 ? '#517b5a' : '#69885a')); crown.position.set(trunk.position.x, 2.6, trunk.position.z); crown.scale.y = 1.1; this.roomRoot.add(crown)
    }
    for (let i = 0; i < 24; i += 1) {
      const firefly = new THREE.Mesh(new THREE.SphereGeometry(0.028, 8, 8), new THREE.MeshBasicMaterial({ color: '#ffeca3' }))
      firefly.position.set((Math.random() - 0.5) * 12, 0.35 + Math.random() * 1.8, -5 - Math.random() * 12); firefly.userData.bob = Math.random() * 10; this.roomRoot.add(firefly)
    }
    const path = new THREE.Mesh(new THREE.PlaneGeometry(2.3, 18), mat('#a38c72')); path.rotation.x = -Math.PI / 2; path.position.set(0, 0.025, -3); this.roomRoot.add(path)
    const bench = new THREE.Group(); bench.position.set(-2, 0, -1)
    this.addBox(bench, 1.5, 0.12, 0.5, wood, 0, 0.62, 0); this.addBox(bench, 1.5, 0.65, 0.12, wood, 0, 1, -0.2)
    for (const x of [-0.6, 0.6]) this.addBox(bench, 0.1, 0.6, 0.1, wood, x, 0.3, 0)
    this.roomRoot.add(bench); this.addItem({ id: 'ghế sân', label: 'Ghế sân · ngồi', mesh: bench, kind: 'action', room: 5 })
    const lamp = new THREE.PointLight('#ffd69a', 1.6, 7); lamp.position.set(2.7, 2.4, 1.5); this.roomRoot.add(lamp)
    const lantern = new THREE.Mesh(new THREE.SphereGeometry(0.22, 16, 12), new THREE.MeshBasicMaterial({ color: '#ffdda4' })); lantern.position.copy(lamp.position); this.roomRoot.add(lantern)
    void fabric; void accent
  }

  private addOutdoorHouse(wall: THREE.Material, trim: THREE.Material): void {
    const g = new THREE.Group(); g.position.set(0, 0, -16)
    this.addBox(g, 9, 4.7, 0.4, wall, 0, 2.35, 0)
    for (const x of [-3.7, 3.7]) this.addBox(g, 0.4, 4.7, 7, wall, x, 2.35, -3.2)
    const roof = new THREE.Mesh(new THREE.ConeGeometry(6.8, 2.9, 4), mat('#704e49')); roof.position.set(0, 6.1, -2.8); roof.rotation.y = Math.PI / 4; g.add(roof)
    for (const x of [-2.3, 0, 2.3]) { const win = box(1.2, 1.6, 0.08, trim); win.position.set(x, 2.6, 0.25); g.add(win); const glow = new THREE.Mesh(new THREE.PlaneGeometry(0.95, 1.35), new THREE.MeshBasicMaterial({ color: '#f4c996' })); glow.position.set(x, 2.6, 0.31); g.add(glow) }
    this.roomRoot.add(g)
  }

  private addPickup(id: string, label: string, type: string, pos: THREE.Vector3, material: THREE.Material, scale: number): void {
    const root = new THREE.Group(); root.position.copy(pos)
    if (type === 'pillow') { const m = new THREE.Mesh(new THREE.BoxGeometry(scale * 1.7, scale * 0.65, scale * 1.15), material); m.rotation.z = -0.08; root.add(m) }
    else if (type === 'book') { const m = box(scale * 1.45, scale * 0.22, scale, material); root.add(m); const pages = box(scale * 1.38, scale * 0.03, scale * 0.92, mat('#f0e4d5')); pages.position.y = 0.12; root.add(pages) }
    else if (type === 'plant') { const pot = new THREE.Mesh(new THREE.CylinderGeometry(scale * 0.55, scale * 0.38, scale, 12), mat('#ae7667')); root.add(pot); const leaf = new THREE.Mesh(new THREE.IcosahedronGeometry(scale * 0.8, 1), mat('#628b68')); leaf.position.y = scale * 0.9; root.add(leaf) }
    else if (type === 'lamp') { const foot = new THREE.Mesh(new THREE.CylinderGeometry(scale * 0.35, scale * 0.4, scale * 0.16, 16), material); root.add(foot); const stem = new THREE.Mesh(new THREE.CylinderGeometry(0.035, 0.04, scale * 0.95, 10), mat('#a58168')); stem.position.y = scale * 0.53; root.add(stem); const shade = new THREE.Mesh(new THREE.CylinderGeometry(scale * 0.55, scale * 0.28, scale * 0.52, 16), mat('#f3d69e')); shade.position.y = scale * 1.17; root.add(shade) }
    else root.add(box(scale, scale, scale, material))
    this.roomRoot.add(root); this.addItem({ id, label, mesh: root, kind: 'pickup', room: this.state.room })
  }

  private makeCake(at: THREE.Vector3): THREE.Group {
    const g = new THREE.Group(); g.position.copy(at)
    const lower = new THREE.Mesh(new THREE.CylinderGeometry(0.45, 0.49, 0.42, 40), mat('#f1c1ca')); lower.position.y = 0.22; g.add(lower)
    const icing = new THREE.Mesh(new THREE.CylinderGeometry(0.46, 0.46, 0.09, 40), mat('#fff0e4')); icing.position.y = 0.46; g.add(icing)
    const top = new THREE.Mesh(new THREE.CylinderGeometry(0.32, 0.36, 0.27, 32), mat('#edb0bc')); top.position.y = 0.61; g.add(top)
    for (let i = 0; i < 5; i += 1) {
      const a = i / 5 * Math.PI * 2; const candle = new THREE.Mesh(new THREE.CylinderGeometry(0.025, 0.025, 0.29, 8), mat(['#e7aab8', '#e9d082', '#8bb7a8'][i % 3])); candle.position.set(Math.cos(a) * 0.2, 0.87, Math.sin(a) * 0.2); g.add(candle)
      const flame = new THREE.Group(); const fire = new THREE.Mesh(new THREE.SphereGeometry(0.055, 10, 8), new THREE.MeshBasicMaterial({ color: '#ffe49b' })); fire.scale.set(0.65, 1.5, 0.65); flame.add(fire); flame.position.set(candle.position.x, 1.06, candle.position.z); g.add(flame); this.cakeFlames.push(flame)
      const light = new THREE.PointLight('#ffd58b', 0.18, 1); light.position.copy(flame.position); g.add(light)
    }
    const sprinkles = mat('#fff6dc'); for (let i = 0; i < 18; i += 1) { const angle = i * 2.4; const berry = new THREE.Mesh(new THREE.SphereGeometry(0.045, 8, 8), i % 2 ? mat('#d45f72') : sprinkles); berry.position.set(Math.sin(angle) * 0.31, 0.8 + (i % 3) * 0.015, Math.cos(angle) * 0.31); g.add(berry) }
    const plate = new THREE.Mesh(new THREE.CylinderGeometry(0.58, 0.58, 0.055, 48), mat('#fff7ed')); plate.position.y = -0.02; g.add(plate)
    const url = MODEL_URLS['../../assets/models/birthday_cake.glb']
    if (url) this.loader.load(url, gltf => { const m = gltf.scene; m.scale.setScalar(0.7); m.position.set(at.x - 0.5, 1.02, at.z - 0.45); m.traverse(o => { if ((o as THREE.Mesh).isMesh) { (o as THREE.Mesh).castShadow = true; (o as THREE.Mesh).receiveShadow = true } }); this.roomRoot.add(m) }, undefined, () => undefined)
    return g
  }

  private setCandles(on: boolean): void { for (const flame of this.cakeFlames) flame.visible = on }

  private addStoryObject(id: string, label: string, pos: THREE.Vector3, type: string): void {
    const g = new THREE.Group(); g.position.copy(pos)
    const wheelMat = new THREE.MeshStandardMaterial({ color: '#25262c', roughness: 0.8 })
    for (const x of [-0.48, 0.48]) { const wheel = new THREE.Mesh(new THREE.TorusGeometry(0.35, 0.045, 8, 24), wheelMat); wheel.rotation.y = Math.PI / 2; wheel.position.set(x, 0.36, 0); g.add(wheel) }
    const frame = new THREE.Mesh(new THREE.TorusGeometry(0.38, 0.045, 5, 3), mat('#b4a18a')); frame.scale.set(1, 1, 0.7); frame.rotation.y = Math.PI / 2; frame.position.y = 0.55; g.add(frame)
    const bar = box(0.08, 0.06, 0.58, mat('#b4a18a')); bar.position.set(0, 0.95, 0); g.add(bar)
    this.roomRoot.add(g); this.addItem({ id, label, mesh: g, kind: 'action', room: this.state.room }); void type
  }

  private addSeasonalDetails(index: number, outdoor: boolean): void {
    if (!outdoor) {
      const rugTag = this.makeTextPlane(`${this.seasonal} · 25 tháng 01`, '#fff6e6'); rugTag.position.set(0, 1.95, -4.66); rugTag.scale.set(1.1, 0.34, 1); this.roomRoot.add(rugTag)
    }
    const seasonHue: Record<string, string> = { Xuân: '#d3b6a5', Hạ: '#e6c288', Thu: '#bd9674', Đông: '#b0bdc9' }
    this.scene.fog?.color.set(outdoor ? '#26384e' : seasonHue[this.seasonal])
    if (outdoor) {
      const snowOrPetals = new THREE.BufferGeometry(); const arr: number[] = []
      for (let i = 0; i < 70; i += 1) arr.push((Math.random() - 0.5) * 10, Math.random() * 4 + 0.2, -Math.random() * 12)
      snowOrPetals.setAttribute('position', new THREE.Float32BufferAttribute(arr, 3))
      const p = new THREE.Points(snowOrPetals, new THREE.PointsMaterial({ color: this.seasonal === 'Đông' ? '#e7f3ff' : this.seasonal === 'Xuân' ? '#ffd8e1' : '#e9d49a', size: 0.065, transparent: true, opacity: 0.75 }))
      p.userData.seasonalParticles = true; this.roomRoot.add(p)
    }
    void index
  }

  private addItem(item: Omit<Item, 'basePosition'>): Item {
    const saved = this.state.itemPositions[item.id]
    const basePosition = new THREE.Vector3()
    item.mesh.getWorldPosition(basePosition)
    if (saved) item.mesh.position.fromArray(saved)
    const complete = { ...item, basePosition }
    item.mesh.userData.item = complete
    this.items.push(complete)
    return complete
  }

  private updateFocus(): void {
    this.ray.setFromCamera(this.center, this.camera)
    const meshes: THREE.Object3D[] = []
    for (const item of this.items) if (!item.taken && item.room === this.state.room) meshes.push(item.mesh)
    const hits = this.ray.intersectObjects(meshes, true)
    let found: Item | undefined
    for (const hit of hits) {
      let obj: THREE.Object3D | null = hit.object
      while (obj && !obj.userData.item) obj = obj.parent
      if (obj?.userData.item) { found = obj.userData.item as Item; break }
    }
    this.focus = found
    if (this.carried) this.hooks.hint('Nhấn E / chạm ĐẶT · R xoay · Q đổi tay', true)
    else if (found) this.hooks.hint(found.label, true)
    else this.hooks.hint('', false)
  }

  private activate(item: Item): void {
    if (item.kind === 'pickup') { this.pickup(item); return }
    switch (item.id) {
      case 'cửa sổ': this.state.windowOpen = !this.state.windowOpen; this.state.windowOpen ? this.openWindow() : this.closeWindow(); this.hooks.toast(this.state.windowOpen ? 'Gió mát ùa vào phòng' : 'Cửa sổ đã khép'); break
      case 'đồng hồ': this.hooks.toast(`Giờ thật: ${new Date().toLocaleTimeString('vi-VN', { hour: '2-digit', minute: '2-digit' })} · Đã đồng bộ`); break
      case 'tivi': this.toggleTV(); break
      case 'remote': this.toggleTV(); this.hooks.toast('TV · video tiếp theo / âm lượng / độ sáng'); break
      case 'bánh sinh nhật': this.blowCandles(); break
      case 'cửa': this.changeRoom(this.state.room === 5 ? 0 : Math.min(5, this.state.room + 1)); break
      case 'giường': this.hooks.toast('Bạn ngồi xuống, đệm khẽ lún rồi trở lại vị trí'); break
      case 'ghế': case 'ghế sân': this.hooks.toast('Bạn ngồi nghỉ một chút'); break
      case 'ngăn kéo 1': case 'ngăn kéo 2': this.toggleDrawer(item); break
      case 'xe-đạp': this.finishCinematic(); break
      default: this.openStory(item)
    }
    saveGame(this.state)
  }

  private pickup(item: Item): void {
    if (this.carried) { this.hooks.toast('Hãy đặt món đang cầm xuống trước nhé'); return }
    if (item.id === 'điện thoại' && !this.state.phoneUnlocked) { this.hooks.phone(true); return }
    this.carried = item; item.taken = true; this.state.heldId = item.id
    item.mesh.parent?.remove(item.mesh); this.camera.add(item.mesh); item.mesh.position.set(0.34, -0.35, -0.8); item.mesh.rotation.set(0.2, 0.15, 0)
    this.scene.add(this.camera)
    this.hooks.toast(`${item.label} · đang cầm`); saveGame(this.state)
  }

  private restoreHeld(): void {
    const item = this.items.find(i => i.id === this.state.heldId)
    if (!item) { this.state.heldId = undefined; return }
    item.taken = true; this.carried = item; item.mesh.parent?.remove(item.mesh); this.camera.add(item.mesh); item.mesh.position.set(0.34, -0.35, -0.8); this.scene.add(this.camera)
  }

  private updateCarried(): void {
    if (!this.carried) return
    const target = this.getPlacementPoint()
    if (target) {
      const local = this.camera.worldToLocal(target.clone())
      const show = document.body.classList.contains('placing-preview')
      if (show) this.carried.mesh.position.lerp(local, 0.22)
    }
  }

  private placeHeld(): void {
    const item = this.carried
    if (!item) return
    const point = this.getPlacementPoint() ?? this.camera.position.clone().add(new THREE.Vector3(0, -0.3, -1).applyQuaternion(this.camera.quaternion))
    this.camera.remove(item.mesh)
    this.roomRoot.add(item.mesh)
    const local = this.roomRoot.worldToLocal(point.clone())
    item.mesh.position.copy(local)
    item.mesh.rotation.y += this.yaw
    item.room = this.state.room; item.taken = false; this.state.heldId = undefined; this.carried = undefined
    this.state.itemPositions[item.id] = [local.x, local.y, local.z]
    saveGame(this.state); this.hooks.toast(`${item.label} đã được đặt`)
  }

  private getPlacementPoint(): THREE.Vector3 | null {
    this.ray.setFromCamera(this.center, this.camera)
    const surfaces = this.roomRoot.children.filter(o => (o as THREE.Mesh).isMesh && !o.userData.item)
    const hit = this.ray.intersectObjects(surfaces, true).find(h => h.distance < 3.2)
    if (hit) return hit.point.clone().add(hit.face?.normal.clone().multiplyScalar(0.1) ?? new THREE.Vector3(0, 0.1, 0))
    return this.camera.position.clone().add(new THREE.Vector3(0, 0, -1.6).applyQuaternion(this.camera.quaternion))
  }

  private rotateHeld(): void { if (this.carried) this.carried.mesh.rotation.y += Math.PI / 4 }

  private openWindow(): void {
    if (!this.windowGroup) return
    this.windowGroup.rotation.y = -0.4
    this.curtains.forEach((c, i) => c.position.x += i ? 0.12 : -0.12)
  }
  private closeWindow(): void { if (this.windowGroup) this.windowGroup.rotation.y = 0 }

  private toggleDrawer(item: Item): void {
    const mesh = item.mesh as THREE.Mesh
    const opened = !mesh.userData.opened
    mesh.userData.opened = opened
    mesh.position.z = opened ? 0.83 : 0.42
    this.hooks.toast(opened ? 'Ngăn kéo mở ra · bên trong trống' : 'Ngăn kéo đã đóng')
    // The drawer front remains a separate movable prop that can be picked up by a second interaction.
  }

  private openStory(item: Item): void {
    if (item.id === 'điện thoại') { this.hooks.phone(true); return }
    if (item.id === 'bàn') { this.hooks.toast('Bàn học · có điện thoại và những kỷ niệm'); return }
    if (item.id.includes('ngăn kéo')) return
    this.hooks.story('Một kỷ niệm nho nhỏ', item.id === 'quyển-sổ' ? 'Một trang sổ viết: “Mong tuổi 18 của Vy có thật nhiều niềm vui, bình yên và những người luôn thương Vy.”' : 'Trong căn phòng có những tờ giấy ngộ nghĩnh, nét chữ và dấu vân tay chồng lên nhau khó đọc. Bạn khẽ mỉm cười.', ['Đọc thêm một chút', 'Cất làm kỷ niệm', 'Quay lại ngắm phòng'])
  }

  private toggleTV(): void {
    if (this.video) { this.video.pause(); this.video = undefined; this.videoTexture?.dispose(); this.videoTexture = undefined; this.hooks.toast('TV đã tắt'); return }
    const video = document.createElement('video'); video.src = VIDEO_URL; video.loop = true; video.muted = true; video.playsInline = true; video.preload = 'metadata'; this.video = video
    const attach = () => {
      if (!this.video || this.video !== video) return
      this.videoTexture = new THREE.VideoTexture(video); this.videoTexture.colorSpace = THREE.SRGBColorSpace
      const ratio = video.videoWidth && video.videoHeight ? video.videoWidth / video.videoHeight : 16 / 9
      const screenH = 0.88; const screenW = Math.min(1.3, screenH * ratio)
      const screen = new THREE.Mesh(new THREE.PlaneGeometry(screenW, screenH), new THREE.MeshBasicMaterial({ map: this.videoTexture, toneMapped: false }))
      screen.position.set(-3.75, 1.15, -1.55); screen.rotation.y = -Math.PI / 2; this.roomRoot.add(screen)
      void video.play().catch(() => undefined)
    }
    video.addEventListener('loadedmetadata', attach, { once: true }); video.load(); this.hooks.toast('Đang phát Anvy1.mp4 · dùng remote để điều khiển')
  }

  private finishCinematic(): void {
    const lines = [
      ['Phúc An', 'Cháu chở Cuczang đi ăn nha Bác'],
      ['Khánh Vy', 'Cái Ông này, nói gì bậy bạ vậy'],
      ['Phúc An', 'Ý là đi ăn uống á, vỗ béo ấy'],
      ['Người lớn', 'Đi chơi nhớ về sớm nha hai Đứa'],
      ['Phúc An & Khánh Vy', 'Dạ~~~'],
    ]
    let i = 0
    const next = () => {
      if (i >= lines.length) {
        this.state.finished = true; saveGame(this.state)
        document.getElementById('fade-out')?.classList.add('is-visible')
        window.setTimeout(() => { document.getElementById('fade-out')?.classList.remove('is-visible'); this.hooks.story('Chúc mừng sinh nhật, Khánh Vy!', 'Một ngày thật đẹp khép lại. Căn nhà và mọi căn phòng giờ đã mở để bạn tự do khám phá.', ['Tự do khám phá', 'Quay lại phòng ngủ', 'Ở lại ngoài sân']) }, 2400)
        return
      }
      this.hooks.story(lines[i][0], lines[i][1], ['Tiếp tục', 'Mỉm cười', 'Lắng nghe']); i += 1; window.setTimeout(next, 2800)
    }
    next()
  }

  private animateRoom(dt: number): void {
    for (const c of this.curtains) c.rotation.z = Math.sin(this.elapsed * 1.15 + c.position.x * 2) * (this.state.windowOpen ? 0.1 : 0.025)
    for (const flame of this.cakeFlames) if (flame.visible) flame.scale.set(1 + Math.sin(this.elapsed * 11) * 0.13, 1 + Math.sin(this.elapsed * 8) * 0.1, 1)
    this.roomRoot.traverse(o => {
      if (o.userData.bob !== undefined) o.position.y = 0.5 + Math.sin(this.elapsed * 1.5 + Number(o.userData.bob)) * 0.6
      if (o.userData.hand === 'hour') o.rotation.z = -new Date().getHours() / 12 * Math.PI * 2
      if (o.userData.hand === 'minute') o.rotation.z = -new Date().getMinutes() / 60 * Math.PI * 2
    })
    if (this.state.windowOpen && this.ambient) this.ambient.intensity = 1.45 + Math.sin(this.elapsed * 2) * 0.12
    if (this.video && this.videoTexture) this.videoTexture.needsUpdate = true
    if (this.input.consume('dash')) this.rotateHeld()
    void dt
  }

  private updateLighting(): void {
    const phase = (this.elapsed % 360) / 360
    const night = phase > 0.5
    const dayMix = night ? 0.22 : 1
    if (this.sun) this.sun.intensity = (this.state.room === 5 ? 1 : 2) * dayMix
    this.scene.background = this.state.room === 5 ? new THREE.Color(night ? '#17283d' : '#385968') : new THREE.Color(night ? '#283344' : '#ead6c4')
    if (this.scene.fog) this.scene.fog.color.copy(this.scene.background as THREE.Color)
  }

  private onPointerDown = (e: PointerEvent): void => { this.pointerStart = { x: e.clientX, y: e.clientY } }
  private onPointerUp = (e: PointerEvent): void => {
    if (!this.pointerStart) return
    const dx = e.clientX - this.pointerStart.x; const dy = e.clientY - this.pointerStart.y
    this.pointerStart = undefined
    if (Math.abs(dy) > 85 && dy < 0) this.hooks.deviceApp('home')
    else if (Math.abs(dy) > 85 && dy > 0) this.hooks.deviceApp('switcher')
    else if (Math.abs(dx) > 85) this.hooks.deviceApp(dx < 0 ? 'next' : 'previous')
  }
  private onKey = (e: KeyboardEvent): void => {
    if (e.code === 'KeyR' && this.carried) this.rotateHeld()
    if (e.code === 'KeyQ' && this.carried) { this.carried.mesh.position.x *= -1; this.hooks.toast('Đổi tay cầm') }
    if (e.code === 'KeyE' && document.body.dataset.gameActive === 'true') this.interact()
  }
  private onInteract = (): void => this.interact()
  private onScene = (e: Event): void => this.changeRoom(Number((e as CustomEvent).detail))
  private onStory = (): void => this.chooseStory(this.state.progress % 3)
  private onChoice = (e: Event): void => {
    const d = (e as CustomEvent<number>).detail
    this.chooseStory(Number.isFinite(d) ? d : 0)
  }
  private onBlow = (): void => this.blowCandles()
  private onPhone = (e: Event): void => {
    const d = (e as CustomEvent<{ unlocked?: boolean; close?: boolean }>).detail
    if (d?.unlocked) { this.state.phoneUnlocked = true; saveGame(this.state); this.hooks.phone(true); this.hooks.deviceApp('home') }
    else this.hooks.phone(true)
  }
  private onPlace = (): void => this.placeHeld()
  private onRotate = (): void => this.rotateHeld()
  private onGrab = (): void => this.grabFocused()
  private onPhoto = (e: Event): void => {
    if (!this.portraitSurface) return
    const url = (e as CustomEvent<string>).detail
    if (typeof url !== 'string') return
    const image = new Image()
    image.onload = () => {
      const texture = new THREE.Texture(image); texture.colorSpace = THREE.SRGBColorSpace; texture.needsUpdate = true
      const material = this.portraitSurface?.material as THREE.MeshBasicMaterial | undefined
      if (material) { material.map?.dispose(); material.map = texture; material.color.set('#ffffff'); material.needsUpdate = true }
    }
    image.src = url
  }

  private disposeTree(root: THREE.Object3D): void {
    root.traverse(o => {
      const mesh = o as THREE.Mesh
      mesh.geometry?.dispose()
      if (mesh.material) for (const m of Array.isArray(mesh.material) ? mesh.material : [mesh.material]) {
        if ((m as THREE.MeshStandardMaterial).map) (m as THREE.MeshStandardMaterial).map!.dispose()
        m.dispose()
      }
    })
  }
}
