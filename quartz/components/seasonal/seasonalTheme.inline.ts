import { chooseTheme, getActiveTheme, loadThemeScripts, swapPondWhileParsing } from "./activeTheme"

chooseTheme(new Date())
const theme = getActiveTheme()
if (theme) {
  swapPondWhileParsing(theme)
}
document.addEventListener("nav", loadThemeScripts)
