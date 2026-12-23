/** How long the show runs, from the first rocket to the last spark burning out */
export const FIREWORKS_SECONDS = 7.2

const RISE_SECONDS = 0.95
const ROCKET_TAIL_SECONDS = 0.22
const FLASH_SECONDS = 0.4

// How fast air slows a spark, and how far a burst sinks each second once it hangs, in burst radiuses
const DRAG_PER_SECOND = 2.4
const SINK_PER_SECOND = 0.3

// A shell at size 1 opens to this share of the window's size, taken between its width and height so that
// a tall phone and a wide screen both fill
const BURST_RADIUS_SHARE = 0.25
const TAIL_STEPS = 5

// Each shell burns from a near-white heat through its own gold to a dull ember, as red, green and blue
type Colour = readonly [number, number, number]
const HOT: Colour = [255, 247, 224]
const EMBER: Colour = [168, 84, 28]
const GOLD: Colour = [246, 190, 84]
const CHAMPAGNE: Colour = [250, 222, 160]
const AMBER: Colour = [240, 150, 56]

type ShellStyle = { sparks: number; lifeSeconds: number; tailSeconds: number; colour: Colour }

// A round shell of short bright streaks, and a willow whose fewer sparks hang and trail as they fall
const PEONY: ShellStyle = { sparks: 130, lifeSeconds: 1.7, tailSeconds: 0.16, colour: GOLD }
const PALE_PEONY: ShellStyle = { ...PEONY, colour: CHAMPAGNE }
const AMBER_PEONY: ShellStyle = { ...PEONY, colour: AMBER }
const WILLOW: ShellStyle = { sparks: 100, lifeSeconds: 2.5, tailSeconds: 0.5, colour: GOLD }

// When each rocket leaves, where its shell opens as a share of the window, and how large
const SHELLS = [
  { launch: 0, x: 0.5, y: 0.26, size: 1.1, style: PEONY },
  { launch: 0.8, x: 0.22, y: 0.36, size: 0.85, style: PALE_PEONY },
  { launch: 1.2, x: 0.78, y: 0.3, size: 0.95, style: AMBER_PEONY },
  { launch: 1.9, x: 0.36, y: 0.2, size: 0.8, style: PEONY },
  { launch: 2.2, x: 0.65, y: 0.42, size: 0.75, style: PALE_PEONY },
  { launch: 2.8, x: 0.14, y: 0.26, size: 0.95, style: WILLOW },
  { launch: 3, x: 0.86, y: 0.3, size: 0.95, style: WILLOW },
  { launch: 3.6, x: 0.32, y: 0.32, size: 0.95, style: AMBER_PEONY },
  { launch: 3.7, x: 0.69, y: 0.28, size: 0.95, style: PALE_PEONY },
  { launch: 3.9, x: 0.5, y: 0.22, size: 1.35, style: WILLOW },
]

type Spark = { x: number; y: number; life: number }
type Shell = (typeof SHELLS)[number] & { drift: number; sparks: Spark[] }

/**
 * Throws sparks evenly in every direction from a point, as a real shell does. Seen flat, the ones flying
 * towards or away from the viewer fill the middle and the rest draw the bright edge
 */
function throwSparks({ sparks, lifeSeconds }: ShellStyle): Spark[] {
  return Array.from({ length: sparks }, () => {
    const angle = Math.random() * 2 * Math.PI
    const towardsViewer = Math.random() * 2 - 1
    const reach = Math.sqrt(1 - towardsViewer ** 2) * (0.88 + Math.random() * 0.16)
    return {
      x: Math.cos(angle) * reach,
      y: Math.sin(angle) * reach,
      life: lifeSeconds * (0.7 + Math.random() * 0.3),
    }
  })
}

/** Prepares one show, with its sparks scattered differently each time */
export function createShow(): Shell[] {
  return SHELLS.map((shell) => ({
    ...shell,
    drift: (Math.random() - 0.5) * 0.08,
    sparks: throwSparks(shell.style),
  }))
}

function mix(from: Colour, to: Colour, share: number, alpha: number): string {
  const channel = (index: 0 | 1 | 2) => Math.round(from[index] + (to[index] - from[index]) * share)
  return `rgba(${channel(0)}, ${channel(1)}, ${channel(2)}, ${alpha.toFixed(3)})`
}

function drawRocket(context: CanvasRenderingContext2D, shell: Shell, seconds: number, width: number, height: number) {
  // A rocket slows as it climbs, and leans a little towards where it opens
  const at = (time: number) => {
    const left = (1 - Math.max(0, time) / RISE_SECONDS) ** 2
    return { x: (shell.x + shell.drift * left) * width, y: (shell.y + (1.02 - shell.y) * left) * height }
  }
  const head = at(seconds)
  const tail = at(seconds - ROCKET_TAIL_SECONDS)
  const trail = context.createLinearGradient(tail.x, tail.y, head.x, head.y)
  trail.addColorStop(0, mix(GOLD, GOLD, 0, 0))
  trail.addColorStop(1, mix(HOT, GOLD, 0.3, 0.85))
  context.strokeStyle = trail
  context.beginPath()
  context.moveTo(tail.x, tail.y)
  context.lineTo(head.x, head.y)
  context.stroke()
}

function drawBurst(context: CanvasRenderingContext2D, shell: Shell, seconds: number, width: number, height: number) {
  const radius = Math.sqrt(width * height) * BURST_RADIUS_SHARE * shell.size
  const centreX = shell.x * width
  const centreY = shell.y * height
  const { colour, tailSeconds } = shell.style

  if (seconds < FLASH_SECONDS) {
    const glow = context.createRadialGradient(centreX, centreY, 0, centreX, centreY, radius)
    glow.addColorStop(0, mix(HOT, colour, 0.3, 0.5 * (1 - seconds / FLASH_SECONDS)))
    glow.addColorStop(1, mix(colour, colour, 0, 0))
    context.fillStyle = glow
    context.fillRect(centreX - radius, centreY - radius, radius * 2, radius * 2)
  }

  for (const spark of shell.sparks) {
    const burnt = seconds / spark.life
    if (burnt >= 1) continue

    // Sparks glitter as they die
    const glitter = burnt > 0.55 ? 0.35 + Math.random() * 0.65 : 1
    const brightness = (1 - burnt) ** 0.8 * glitter
    const heat =
      burnt < 0.25 ? mix.bind(null, HOT, colour, burnt / 0.25) : mix.bind(null, colour, EMBER, (burnt - 0.25) / 0.75)

    let from: { x: number; y: number } | null = null
    for (let step = 0; step <= TAIL_STEPS; step += 1) {
      const time = Math.max(0, seconds - tailSeconds * (1 - step / TAIL_STEPS))
      const flown = 1 - Math.exp(-DRAG_PER_SECOND * time)
      const to = {
        x: centreX + spark.x * flown * radius,
        y: centreY + (spark.y * flown + SINK_PER_SECOND * (time - flown / DRAG_PER_SECOND)) * radius,
      }
      if (from) {
        context.strokeStyle = heat(brightness * (step / TAIL_STEPS) ** 2)
        context.beginPath()
        context.moveTo(from.x, from.y)
        context.lineTo(to.x, to.y)
        context.stroke()
      }
      from = to
    }
  }
}

/** Draws the show as it stands a number of seconds in, over whatever the last frame drew */
export function drawShow(
  context: CanvasRenderingContext2D,
  show: Shell[],
  seconds: number,
  width: number,
  height: number,
) {
  context.clearRect(0, 0, width, height)
  // Light adds up where sparks cross
  context.globalCompositeOperation = 'lighter'
  context.lineWidth = Math.min(width, height) < 600 ? 1.25 : 1.75

  for (const shell of show) {
    const sinceLaunch = seconds - shell.launch
    if (sinceLaunch < 0) continue
    if (sinceLaunch < RISE_SECONDS) drawRocket(context, shell, sinceLaunch, width, height)
    else drawBurst(context, shell, sinceLaunch - RISE_SECONDS, width, height)
  }
}
