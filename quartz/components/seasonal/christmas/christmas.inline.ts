import { simpleConstants } from "../../constants"
import { runTheme } from "../activeTheme"
import styles from "./christmas.scss"
import { addSnowfall, startSnowfall } from "./snowfall"

const styleElement = document.createElement("style")
styleElement.dataset.spaPreserve = ""
styleElement.textContent = styles
document.head.appendChild(styleElement)

runTheme("christmas", addSnowfall)
// Animating full-page layers competes with the first paints, so the snow waits
// for the page to settle.
setTimeout(startSnowfall, simpleConstants.snowfallDelayMs)
