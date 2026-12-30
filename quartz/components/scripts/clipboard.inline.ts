import { getCodeBlockCopyText, setupCopyButton } from "./component_script_utils"

// Gives every code block a copy button.
document.addEventListener("nav", () => {
  for (const pre of document.getElementsByTagName("pre")) {
    if (pre.querySelector(".clipboard-button")) continue
    const codeBlock = pre.getElementsByTagName("code")[0]
    if (!codeBlock) continue

    const button = document.createElement("button")
    button.className = "clipboard-button"
    button.type = "button"
    button.ariaLabel = "Copy source"
    setupCopyButton(button, () => getCodeBlockCopyText(codeBlock))
    pre.prepend(button)
  }
})
