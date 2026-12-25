import { simpleConstants } from "../constants"
import { startSnowfall } from "./snowfall"

// Animating full-page layers competes with the first paints, so the snow waits
// for the page to settle.
setTimeout(startSnowfall, simpleConstants.snowfallDelayMs)
