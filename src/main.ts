const byId = <T extends HTMLElement>(id: string): T => {
  const node = document.getElementById(id)
  if (!node) throw new Error(`Missing element #${id}`)
  return node as T
}

const ui = {
  canvas: byId<HTMLCanvasElement>('game-canvas'),
  hud: byId<HTMLElement>('hud'),
  score: byId<HTMLElement>('hud-score'),
  lines: byId<HTMLElement>('hud-lines'),
  level: byId<HTMLElement>('hud-level'),
  combo: byId<HTMLElement>('hud-combo'),
  best: byId<HTMLElement>('hud-best'),
  mute: byId<HTMLButtonElement>('btn-mute'),
  pause: byId<HTMLButtonElement>('btn-pause'),
  title: byId<HTMLElement>('screen-title'),
  how: byId<HTMLElement>('screen-how'),
  over: byId<HTMLElement>('screen-over'),
  finalScore: byId<HTMLElement>('final-score'),
  finalLines: byId<HTMLElement>('final-lines'),
  finalLevel: byId<HTMLElement>('final-level'),
  finalBest: byId<HTMLElement>('final-best'),
  play: byId<HTMLButtonElement>('btn-play'),
  howButton: byId<HTMLButtonElement>('btn-how'),
  howBack: byId<HTMLButtonElement>('btn-how-back'),
  again: byId<HTMLButtonElement>('btn-again'),
  touchRow: byId<HTMLElement>('touch-row'),
  touchHold: byId<HTMLButtonElement>('touch-hold'),
  touchRotate: byId<HTMLButtonElement>('touch-rotate'),
  touchDrop: byId<HTMLButtonElement>('touch-drop'),
}

const ctx = ui.canvas.getContext('2d')
if (!ctx) throw new Error('Canvas 2D is unavailable')

const VIEW_W = 1280
const VIEW_H = 720
const COLS = 10
const ROWS = 20
const CELL = 29
const BOARD_X = 112
const BOARD_Y = 92
const LOCK_DELAY = 400
const LOCK_RESET_CAP = 10
const BEST_KEY = 'blockstack-best'

const KINDS = ['I', 'O', 'T', 'S', 'Z', 'J', 'L'] as const
type Kind = (typeof KINDS)[number]
type Phase = 'title' | 'how' | 'playing' | 'paused' | 'over'
type Cell = Kind | null
type Shape = number[][]
type Piece = { kind: Kind; rotation: number; x: number; y: number }
type DrawMode = 'solid' | 'ghost'

const COLORS: Record<Kind, string> = {
  I: '#55e7f5',
  O: '#ffd166',
  T: '#c792ff',
  S: '#6ee7a5',
  Z: '#ff6b8b',
  J: '#6d8cff',
  L: '#ff9f5a',
}

const BASE: Record<Kind, Shape> = {
  I: [[0, 0, 0, 0], [1, 1, 1, 1], [0, 0, 0, 0], [0, 0, 0, 0]],
  O: [[1, 1], [1, 1]],
  T: [[0, 1, 0], [1, 1, 1], [0, 0, 0]],
  S: [[0, 1, 1], [1, 1, 0], [0, 0, 0]],
  Z: [[1, 1, 0], [0, 1, 1], [0, 0, 0]],
  J: [[1, 0, 0], [1, 1, 1], [0, 0, 0]],
  L: [[0, 0, 1], [1, 1, 1], [0, 0, 0]],
}

const rotateCW = (shape: Shape): Shape => {
  const size = shape.length
  return Array.from({ length: size }, (_, row) =>
    Array.from({ length: size }, (_, col) => shape[size - 1 - col][row]),
  )
}

const ROTATIONS = {} as Record<Kind, Shape[]>
for (const kind of KINDS) {
  const states: Shape[] = []
  let current = BASE[kind]
  for (let i = 0; i < 4; i++) {
    states.push(current)
    current = rotateCW(current)
  }
  ROTATIONS[kind] = states
}

const shuffle = <T,>(items: readonly T[]): T[] => {
  const result = [...items]
  for (let i = result.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1))
    ;[result[i], result[j]] = [result[j], result[i]]
  }
  return result
}

const emptyRow = (): Cell[] => Array<Cell>(COLS).fill(null)
const emptyBoard = (): Cell[][] => Array.from({ length: ROWS }, emptyRow)

let board = emptyBoard()
let bag: Kind[] = []
let queue: Kind[] = []
let active: Piece | null = null
let held: Kind | null = null
let holdUsed = false
let score = 0
let lines = 0
let level = 1
let combo = -1
let best = 0
let phase: Phase = 'title'
let dropAcc = 0
let lockElapsed = 0
let lockResets = 0
let message = ''
let messageTimer = 0
let muted = false
let audioCtx: AudioContext | null = null
let master: GainNode | null = null
const pressed = new Set<string>()

try {
  best = Number(localStorage.getItem(BEST_KEY)) || 0
} catch {
  best = 0
}

const saveBest = (): void => {
  try {
    localStorage.setItem(BEST_KEY, String(best))
  } catch {
    // Storage can be blocked; the run still scores normally.
  }
}

const format = (value: number): string => value.toLocaleString('en-US')

const updateHud = (): void => {
  ui.score.textContent = format(score)
  ui.lines.textContent = String(lines)
  ui.level.textContent = String(level)
  ui.combo.textContent = combo > 0 ? `x${combo + 1}` : '—'
  ui.best.textContent = format(best)
}

const addScore = (points: number): void => {
  score += points
  if (score > best) {
    best = score
    saveBest()
  }
  updateHud()
}

const ensureAudio = (): void => {
  if (!audioCtx) {
    audioCtx = new AudioContext()
    master = audioCtx.createGain()
    master.gain.value = 0.16
    master.connect(audioCtx.destination)
  }
  if (audioCtx.state === 'suspended') void audioCtx.resume()
}

const tone = (
  frequency: number,
  duration: number,
  type: OscillatorType = 'square',
  endFrequency = frequency,
  volume = 0.35,
  delay = 0,
): void => {
  if (muted || !audioCtx || !master) return
  const start = audioCtx.currentTime + delay
  const oscillator = audioCtx.createOscillator()
  const envelope = audioCtx.createGain()
  oscillator.type = type
  oscillator.frequency.setValueAtTime(frequency, start)
  oscillator.frequency.exponentialRampToValueAtTime(Math.max(20, endFrequency), start + duration)
  envelope.gain.setValueAtTime(0.0001, start)
  envelope.gain.exponentialRampToValueAtTime(volume, start + 0.012)
  envelope.gain.exponentialRampToValueAtTime(0.0001, start + duration)
  oscillator.connect(envelope)
  envelope.connect(master)
  oscillator.start(start)
  oscillator.stop(start + duration + 0.02)
}

const soundMove = (): void => tone(190, 0.05, 'square', 235, 0.2)
const soundRotate = (): void => tone(430, 0.08, 'triangle', 570, 0.28)
const soundLock = (): void => tone(135, 0.16, 'sawtooth', 58, 0.3)
const soundStart = (): void => {
  tone(330, 0.09, 'square', 330, 0.22)
  tone(495, 0.13, 'square', 495, 0.22, 0.09)
}
const soundClear = (count: number): void => {
  const notes = [523, 659, 784, 1046]
  for (let i = 0; i < count + 1; i++) {
    const note = notes[Math.min(i, notes.length - 1)]
    tone(note, 0.14, 'triangle', note * 1.01, 0.3, i * 0.07)
  }
}
const soundLevel = (): void => {
  ;[523, 659, 784, 1046].forEach((note, i) => tone(note, 0.12, 'square', note, 0.24, i * 0.06))
}
const soundOver = (): void => {
  ;[392, 330, 262, 196].forEach((note, i) => tone(note, 0.22, 'triangle', note * 0.9, 0.3, i * 0.11))
}

const refillQueue = (): void => {
  while (queue.length < 14) {
    if (bag.length === 0) bag = shuffle(KINDS)
    queue.push(bag.pop()!)
  }
}

const nextKind = (): Kind => {
  refillQueue()
  return queue.shift()!
}

const fits = (piece: Piece, shape: Shape = ROTATIONS[piece.kind][piece.rotation]): boolean => {
  for (let r = 0; r < shape.length; r++) {
    for (let c = 0; c < shape[r].length; c++) {
      if (shape[r][c] === 0) continue
      const x = piece.x + c
      const y = piece.y + r
      if (x < 0 || x >= COLS || y >= ROWS) return false
      if (y >= 0 && board[y][x] !== null) return false
    }
  }
  return true
}

const canFall = (): boolean => active !== null && fits({ ...active, y: active.y + 1 })

const spawn = (kind: Kind): void => {
  const shape = ROTATIONS[kind][0]
  let top = 0
  while (top < shape.length && shape[top].every((value) => value === 0)) top++
  dropAcc = 0
  lockElapsed = 0
  lockResets = 0
  const piece: Piece = { kind, rotation: 0, x: Math.floor((COLS - shape.length) / 2), y: -top }
  if (!fits(piece)) {
    endGame()
    return
  }
  active = piece
}

const noteAdjustment = (): void => {
  if (active && !canFall() && lockResets < LOCK_RESET_CAP) {
    lockElapsed = 0
    lockResets++
  }
}

const tryMove = (dx: number, dy: number): boolean => {
  if (!active || phase !== 'playing') return false
  const moved: Piece = { ...active, x: active.x + dx, y: active.y + dy }
  if (!fits(moved)) return false
  active = moved
  noteAdjustment()
  return true
}

const rotateBlock = (direction: number): void => {
  if (!active || phase !== 'playing') return
  const rotation = (active.rotation + direction + 4) % 4
  const kicks: readonly (readonly [number, number])[] = [
    [0, 0], [-1, 0], [1, 0], [-2, 0], [2, 0],
    [0, -1], [-1, -1], [1, -1], [0, -2],
  ]
  for (const [kx, ky] of kicks) {
    const candidate: Piece = { ...active, rotation, x: active.x + kx, y: active.y + ky }
    if (fits(candidate)) {
      active = candidate
      noteAdjustment()
      soundRotate()
      return
    }
  }
}

const stepDown = (soft: boolean): boolean => {
  if (!active || !canFall() || phase !== 'playing') return false
  active.y++
  dropAcc = 0
  lockElapsed = 0
  lockResets = 0
  if (soft) addScore(1)
  return true
}

const hardDrop = (): void => {
  if (!active || phase !== 'playing') return
  let distance = 0
  while (canFall()) {
    active.y++
    distance++
  }
  addScore(distance * 2)
  lockPiece()
}

const holdPiece = (): void => {
  if (!active || holdUsed || phase !== 'playing') return
  const current = active.kind
  if (held === null) {
    held = current
    spawn(nextKind())
  } else {
    const swap = held
    held = current
    spawn(swap)
  }
  holdUsed = true
  soundRotate()
}

const endGame = (): void => {
  active = null
  phase = 'over'
  pressed.clear()
  ui.finalScore.textContent = format(score)
  ui.finalLines.textContent = String(lines)
  ui.finalLevel.textContent = String(level)
  ui.finalBest.textContent = `Best: ${format(best)}`
  ui.over.classList.remove('hidden')
  ui.touchRow.classList.add('hidden')
  soundOver()
}

const lockPiece = (): void => {
  if (!active) return
  const piece = active
  const shape = ROTATIONS[piece.kind][piece.rotation]
  let toppedOut = false
  for (let r = 0; r < shape.length; r++) {
    for (let c = 0; c < shape[r].length; c++) {
      if (shape[r][c] === 0) continue
      const x = piece.x + c
      const y = piece.y + r
      if (y < 0) {
        toppedOut = true
      } else {
        board[y][x] = piece.kind
      }
    }
  }
  active = null
  soundLock()
  if (toppedOut) {
    endGame()
    return
  }

  const fullRows: number[] = []
  for (let y = 0; y < ROWS; y++) {
    if (board[y].every((cell) => cell !== null)) fullRows.push(y)
  }
  if (fullRows.length > 0) {
    const kept = board.filter((_, y) => !fullRows.includes(y))
    while (kept.length < ROWS) kept.unshift(emptyRow())
    board = kept
    combo++
    const values = [0, 100, 300, 500, 800]
    addScore(values[fullRows.length] * level + (combo > 0 ? combo * 50 * level : 0))
    lines += fullRows.length
    const newLevel = Math.floor(lines / 10) + 1
    const labels = ['', 'SINGLE STACK', 'DOUBLE STACK', 'TRIPLE STACK', 'STACK CLEAR!']
    if (newLevel > level) {
      level = newLevel
      message = `LEVEL ${level}`
      soundLevel()
    } else {
      message = labels[fullRows.length]
      soundClear(fullRows.length)
    }
    if (combo > 0) message += `  COMBO x${combo + 1}`
    messageTimer = 1.5
    updateHud()
  } else {
    combo = -1
    updateHud()
  }

  holdUsed = false
  spawn(nextKind())
}

const setHidden = (node: HTMLElement, hidden: boolean): void => {
  node.classList.toggle('hidden', hidden)
}

const startGame = (): void => {
  ensureAudio()
  board = emptyBoard()
  bag = []
  queue = []
  refillQueue()
  held = null
  holdUsed = false
  score = 0
  lines = 0
  level = 1
  combo = -1
  dropAcc = 0
  lockElapsed = 0
  lockResets = 0
  message = ''
  messageTimer = 0
  active = null
  phase = 'playing'
  setHidden(ui.title, true)
  setHidden(ui.how, true)
  setHidden(ui.over, true)
  setHidden(ui.hud, false)
  setHidden(ui.touchRow, false)
  spawn(nextKind())
  updateHud()
  soundStart()
}

const showHow = (): void => {
  phase = 'how'
  setHidden(ui.title, true)
  setHidden(ui.how, false)
}

const showTitle = (): void => {
  phase = 'title'
  setHidden(ui.how, true)
  setHidden(ui.title, false)
}

const togglePause = (): void => {
  if (phase === 'playing') {
    phase = 'paused'
    pressed.clear()
  } else if (phase === 'paused') {
    phase = 'playing'
  }
}

const toggleMute = (): void => {
  muted = !muted
  ui.mute.textContent = muted ? '×' : '♪'
  if (!muted) ensureAudio()
}

const toggleTouchPause = (): void => {
  if (phase === 'playing' || phase === 'paused') togglePause()
}

window.addEventListener('keydown', (event) => {
  const key = event.key
  if (['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown', ' '].includes(key)) event.preventDefault()

  if (key === 'Enter') {
    if (!event.repeat && (phase === 'title' || phase === 'over')) startGame()
    return
  }
  if (key === 'p' || key === 'P') {
    if (!event.repeat) togglePause()
    return
  }
  if (key === 'm' || key === 'M') {
    if (!event.repeat) toggleMute()
    return
  }
  if (phase !== 'playing') return

  if (key === 'ArrowLeft' || key === 'a' || key === 'A') {
    if (tryMove(-1, 0)) soundMove()
    return
  }
  if (key === 'ArrowRight' || key === 'd' || key === 'D') {
    if (tryMove(1, 0)) soundMove()
    return
  }
  if (key === 'ArrowDown') {
    if (!pressed.has(key)) stepDown(true)
    pressed.add(key)
    return
  }
  if (key === 'ArrowUp' || key === 'w' || key === 'W' || key === 'x' || key === 'X') {
    if (!event.repeat) rotateBlock(1)
    return
  }
  if (key === ' ') {
    if (!event.repeat) hardDrop()
    return
  }
  if (key === 'c' || key === 'C') {
    if (!event.repeat) holdPiece()
  }
})

window.addEventListener('keyup', (event) => pressed.delete(event.key))
window.addEventListener('blur', () => pressed.clear())

ui.play.addEventListener('click', startGame)
ui.again.addEventListener('click', startGame)
ui.howButton.addEventListener('click', showHow)
ui.howBack.addEventListener('click', showTitle)
ui.pause.addEventListener('click', toggleTouchPause)
ui.mute.addEventListener('click', toggleMute)
ui.touchHold.addEventListener('click', holdPiece)
ui.touchRotate.addEventListener('click', () => rotateBlock(1))
ui.touchDrop.addEventListener('click', hardDrop)

let pointerStart: { x: number; y: number } | null = null
ui.canvas.addEventListener('pointerdown', (event) => {
  if (phase !== 'playing') return
  pointerStart = { x: event.clientX, y: event.clientY }
  ui.canvas.setPointerCapture(event.pointerId)
})
ui.canvas.addEventListener('pointerup', (event) => {
  if (!pointerStart || phase !== 'playing') return
  const dx = event.clientX - pointerStart.x
  const dy = event.clientY - pointerStart.y
  if (Math.abs(dx) > 28 && Math.abs(dx) > Math.abs(dy)) {
    if (tryMove(dx > 0 ? 1 : -1, 0)) soundMove()
  } else if (dy > 28) {
    for (let i = 0; i < 4 && stepDown(true); i++) {
      // Four cells per swipe keeps the gesture responsive without ending the run.
    }
  } else if (Math.abs(dx) < 18 && Math.abs(dy) < 18) {
    rotateBlock(1)
  }
  pointerStart = null
})
ui.canvas.addEventListener('pointercancel', () => { pointerStart = null })

const resizeCanvas = (): void => {
  const dpr = Math.min(window.devicePixelRatio || 1, 2)
  ui.canvas.width = Math.round(VIEW_W * dpr)
  ui.canvas.height = Math.round(VIEW_H * dpr)
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0)
}
resizeCanvas()
window.addEventListener('resize', resizeCanvas)

const shade = (hex: string, amount: number): string => {
  const value = Number.parseInt(hex.slice(1), 16)
  const channels = [(value >> 16) & 255, (value >> 8) & 255, value & 255]
  const target = amount > 0 ? 255 : 0
  const mixed = channels.map((channel) => Math.round(channel + (target - channel) * Math.abs(amount)))
  return `rgb(${mixed[0]}, ${mixed[1]}, ${mixed[2]})`
}

const roundRect = (x: number, y: number, w: number, h: number, r: number): void => {
  ctx.beginPath()
  ctx.moveTo(x + r, y)
  ctx.arcTo(x + w, y, x + w, y + h, r)
  ctx.arcTo(x + w, y + h, x, y + h, r)
  ctx.arcTo(x, y + h, x, y, r)
  ctx.arcTo(x, y, x + w, y, r)
  ctx.closePath()
}

const label = (
  value: string,
  x: number,
  y: number,
  size: number,
  color: string,
  weight = '800',
  align: CanvasTextAlign = 'left',
): void => {
  ctx.fillStyle = color
  ctx.font = `${weight} ${size}px "Arial Black", "Trebuchet MS", sans-serif`
  ctx.textAlign = align
  ctx.fillText(value, x, y)
}

const panel = (x: number, y: number, w: number, h: number, title: string, accent: string): void => {
  ctx.save()
  roundRect(x, y, w, h, 8)
  ctx.fillStyle = 'rgba(5, 12, 29, 0.88)'
  ctx.fill()
  ctx.strokeStyle = 'rgba(86, 125, 178, 0.42)'
  ctx.lineWidth = 1.5
  ctx.stroke()
  ctx.fillStyle = accent
  ctx.fillRect(x + 14, y + 15, 4, 13)
  label(title, x + 26, y + 27, 13, accent, '900')
  ctx.restore()
}

const drawCell = (x: number, y: number, size: number, kind: Kind, mode: DrawMode, alpha = 1): void => {
  ctx.save()
  ctx.globalAlpha = alpha
  if (mode === 'ghost') {
    ctx.strokeStyle = COLORS[kind]
    ctx.lineWidth = 2
    ctx.strokeRect(x + 2, y + 2, size - 4, size - 4)
    ctx.fillStyle = 'rgba(255, 255, 255, 0.045)'
    ctx.fillRect(x + 3, y + 3, size - 6, size - 6)
  } else {
    const gradient = ctx.createLinearGradient(x, y, x + size, y + size)
    gradient.addColorStop(0, shade(COLORS[kind], 0.35))
    gradient.addColorStop(0.55, COLORS[kind])
    gradient.addColorStop(1, shade(COLORS[kind], -0.35))
    ctx.fillStyle = gradient
    roundRect(x + 1, y + 1, size - 2, size - 2, 4)
    ctx.fill()
    ctx.strokeStyle = 'rgba(255, 255, 255, 0.32)'
    ctx.lineWidth = 1
    ctx.stroke()
    ctx.fillStyle = 'rgba(255, 255, 255, 0.2)'
    ctx.fillRect(x + 5, y + 5, size - 10, 3)
    ctx.fillStyle = 'rgba(0, 0, 0, 0.17)'
    ctx.fillRect(x + 5, y + size - 8, size - 10, 3)
  }
  ctx.restore()
}

const drawPiece = (piece: Piece, mode: DrawMode): void => {
  const shape = ROTATIONS[piece.kind][piece.rotation]
  for (let r = 0; r < shape.length; r++) {
    for (let c = 0; c < shape[r].length; c++) {
      if (shape[r][c] === 0) continue
      const x = BOARD_X + (piece.x + c) * CELL
      const y = BOARD_Y + (piece.y + r) * CELL
      if (y >= BOARD_Y - CELL && y < BOARD_Y + ROWS * CELL) drawCell(x, y, CELL, piece.kind, mode)
    }
  }
}

const drawMini = (kind: Kind, centerX: number, centerY: number, size: number): void => {
  const shape = ROTATIONS[kind][0]
  let minX = 99
  let maxX = -1
  let minY = 99
  let maxY = -1
  for (let r = 0; r < shape.length; r++) {
    for (let c = 0; c < shape[r].length; c++) {
      if (shape[r][c] === 0) continue
      minX = Math.min(minX, c)
      maxX = Math.max(maxX, c)
      minY = Math.min(minY, r)
      maxY = Math.max(maxY, r)
    }
  }
  const offsetX = centerX - ((maxX - minX + 1) * size) / 2 - minX * size
  const offsetY = centerY - ((maxY - minY + 1) * size) / 2 - minY * size
  for (let r = 0; r < shape.length; r++) {
    for (let c = 0; c < shape[r].length; c++) {
      if (shape[r][c] !== 0) drawCell(offsetX + c * size, offsetY + r * size, size, kind, 'solid')
    }
  }
}

const drawBackdrop = (now: number): void => {
  const gradient = ctx.createLinearGradient(0, 0, VIEW_W, VIEW_H)
  gradient.addColorStop(0, '#071129')
  gradient.addColorStop(0.55, '#050a1c')
  gradient.addColorStop(1, '#02040b')
  ctx.fillStyle = gradient
  ctx.fillRect(0, 0, VIEW_W, VIEW_H)
  ctx.strokeStyle = 'rgba(95, 150, 210, 0.055)'
  ctx.lineWidth = 1
  for (let x = 0; x <= VIEW_W; x += 64) {
    ctx.beginPath()
    ctx.moveTo(x, 0)
    ctx.lineTo(x, VIEW_H)
    ctx.stroke()
  }
  for (let y = 0; y <= VIEW_H; y += 64) {
    ctx.beginPath()
    ctx.moveTo(0, y)
    ctx.lineTo(VIEW_W, y)
    ctx.stroke()
  }
  for (let i = 0; i < 90; i++) {
    const x = (i * 137) % VIEW_W
    const y = (i * 83 + now * 0.004 * (1 + (i % 4))) % VIEW_H
    ctx.fillStyle = `rgba(121, 244, 198, ${0.04 + (i % 5) * 0.014})`
    ctx.fillRect(x, y, 2, 2)
  }
}

const drawAttract = (now: number): void => {
  ctx.save()
  ctx.globalAlpha = 0.16
  for (let i = 0; i < 42; i++) {
    const column = i % 10
    const row = 19 - Math.floor(i / 10)
    const kind = KINDS[(i * 3 + Math.floor(now / 2200)) % KINDS.length]
    drawCell(BOARD_X + column * CELL, BOARD_Y + row * CELL, CELL, kind, 'solid')
  }
  ctx.restore()
}

const drawBoard = (): void => {
  panel(BOARD_X - 12, BOARD_Y - 12, COLS * CELL + 24, ROWS * CELL + 24, 'THE WELL', '#79f4c6')
  ctx.fillStyle = '#020611'
  ctx.fillRect(BOARD_X, BOARD_Y, COLS * CELL, ROWS * CELL)
  ctx.strokeStyle = 'rgba(95, 135, 190, 0.13)'
  ctx.lineWidth = 1
  for (let c = 1; c < COLS; c++) {
    ctx.beginPath()
    ctx.moveTo(BOARD_X + c * CELL, BOARD_Y)
    ctx.lineTo(BOARD_X + c * CELL, BOARD_Y + ROWS * CELL)
    ctx.stroke()
  }
  for (let r = 1; r < ROWS; r++) {
    ctx.beginPath()
    ctx.moveTo(BOARD_X, BOARD_Y + r * CELL)
    ctx.lineTo(BOARD_X + COLS * CELL, BOARD_Y + r * CELL)
    ctx.stroke()
  }
  for (let y = 0; y < ROWS; y++) {
    for (let x = 0; x < COLS; x++) {
      if (board[y][x] !== null) drawCell(BOARD_X + x * CELL, BOARD_Y + y * CELL, CELL, board[y][x]!, 'solid')
    }
  }
  if (active) {
    let distance = 0
    while (fits({ ...active, y: active.y + distance + 1 })) distance++
    drawPiece({ ...active, y: active.y + distance }, 'ghost')
    drawPiece(active, 'solid')
  }
}

const drawPanels = (): void => {
  panel(442, 92, 226, 158, 'HOLD', '#79f4c6')
  if (held) {
    drawMini(held, 555, 183, 23)
  } else {
    label('EMPTY', 555, 188, 13, '#6e86a5', '700', 'center')
  }

  panel(442, 266, 226, 372, 'NEXT', '#ffc857')
  for (let i = 0; i < 3; i++) {
    const y = 344 + i * 99
    label(String(i + 1), 470, y, 12, '#6e86a5', '800')
    if (queue[i]) drawMini(queue[i], 570, y - 8, 22)
    if (i < 2) {
      ctx.fillStyle = 'rgba(90, 130, 180, 0.2)'
      ctx.fillRect(468, y + 34, 174, 1)
    }
  }

  panel(692, 92, 526, 226, 'RUN STATUS', '#c792ff')
  label('SCORE', 722, 156, 13, '#8fa8c4', '800')
  label(format(score), 722, 220, 44, '#eaf6ff', '900')
  label('LINES', 990, 156, 13, '#8fa8c4', '800')
  label(String(lines), 990, 205, 34, '#ffc857', '900')
  label('LEVEL', 990, 265, 13, '#8fa8c4', '800')
  label(String(level), 1090, 265, 29, '#79f4c6', '900')

  panel(692, 334, 526, 304, 'PLAY GUIDE', '#79f4c6')
  const guide = [
    'MOVE   arrows / A D',
    'DROP   SPACE = 2 points per cell',
    'TURN   UP / W / X    HOLD   C',
    'PAUSE  P            MUTE   M',
    'TOUCH  swipe, tap, or use buttons',
  ]
  guide.forEach((line, i) => label(line, 722, 390 + i * 30, 15, '#b9cde3', '700'))
  label('COMBO', 722, 574, 13, '#8fa8c4', '800')
  label(combo > 0 ? `x${combo + 1}` : '—', 806, 578, 28, combo > 0 ? '#ffc857' : '#6e86a5', '900')
  label('BEST', 970, 574, 13, '#8fa8c4', '800')
  label(format(best), 1030, 578, 26, '#79f4c6', '900')
  if (messageTimer > 0 && message) {
    ctx.save()
    ctx.globalAlpha = Math.min(1, messageTimer * 2)
    label(message, 955, 620, 22, '#ffc857', '900', 'center')
    ctx.restore()
  }
}

const overlay = (title: string, detail: string): void => {
  ctx.save()
  ctx.fillStyle = 'rgba(2, 5, 14, 0.68)'
  ctx.fillRect(0, 0, VIEW_W, VIEW_H)
  label(title, VIEW_W / 2, VIEW_H / 2 - 8, 58, '#79f4c6', '900', 'center')
  label(detail, VIEW_W / 2, VIEW_H / 2 + 42, 18, '#d5e5f7', '700', 'center')
  ctx.restore()
}

const draw = (now: number): void => {
  drawBackdrop(now)
  if (phase === 'title' || phase === 'how') {
    drawAttract(now)
    return
  }
  drawBoard()
  drawPanels()
  if (phase === 'paused') overlay('PAUSED', 'Press P to resume the run')
  if (phase === 'over') overlay('STACK OUT', `Score ${format(score)} - press Enter to play again`)
}

let lastFrame = performance.now()
const frame = (now: number): void => {
  const delta = Math.min(96, now - lastFrame)
  lastFrame = now

  if (phase === 'playing' && active) {
    const soft = pressed.has('ArrowDown')
    const interval = soft ? 35 : Math.max(75, 820 * Math.pow(0.82, level - 1))
    dropAcc += delta
    let steps = 0
    while (dropAcc >= interval && steps < 30) {
      dropAcc -= interval
      steps++
      if (!stepDown(soft)) {
        dropAcc = 0
        break
      }
    }
    if (active && !canFall()) {
      lockElapsed += delta
      if (lockElapsed >= LOCK_DELAY) lockPiece()
    } else {
      lockElapsed = 0
      lockResets = 0
    }
  }
  if (messageTimer > 0) messageTimer = Math.max(0, messageTimer - delta / 1000)
  draw(now)
  requestAnimationFrame(frame)
}

updateHud()
requestAnimationFrame(frame)
