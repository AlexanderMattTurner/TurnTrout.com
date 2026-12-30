import { transform, type TransformOptions } from "punctilio"
import { transformMarkdownSync } from "punctilio/markdown"
import { rehypePunctilio } from "punctilio/rehype"
import rehypeParse from "rehype-parse"
import rehypeStringify from "rehype-stringify"
import { unified } from "unified"

import { debounce, setupCopyButton } from "./component_script_utils"
import { renderDiffHtml } from "./punctilio-demo-diff"

const STORAGE_KEY_INPUT = "punctilio-input"
const STORAGE_KEY_MODE = "punctilio-mode"
const STORAGE_KEY_OPT_PREFIX = "punctilio-opt-"
const TRANSFORM_DEBOUNCE_MS = 100
const OPTION_INPUTS_SELECTOR = ".punctilio-options-list input, .punctilio-options-list select"

type TransformMode = "plaintext" | "markdown" | "html"

/** Mode-specific example text shown as ghost placeholders when the input is empty. */
const GHOST_INPUTS: Record<TransformMode, string> = {
  plaintext: `She said "I can't believe it --- we got the work done..."`,
  markdown: `She said "I can't *believe* it --- we got the work **done**..."`,
  html: `<p>She said "I can't <em>believe</em> it --- we got the work <b>done</b>..."</p>`,
}

/** Mode-specific title HTML for the output admonition. */
const OUTPUT_TITLES: Readonly<Record<TransformMode, string>> = {
  plaintext: "Text output",
  markdown: "Markdown source output",
  html: '<abbr class="small-caps">Html</abbr> source output',
}

type StyleOption = "american" | "british" | "none"

/** Value of the `<select>` with `id`, or `fallback` when it's missing. */
function selectValue(id: string, fallback: StyleOption): StyleOption {
  return (document.querySelector<HTMLSelectElement>(`#${id}`)?.value as StyleOption) ?? fallback
}

/** Whether the checkbox with `id` is checked, or `fallback` when it's missing. */
function isChecked(id: string, fallback: boolean): boolean {
  return document.querySelector<HTMLInputElement>(`#${id}`)?.checked ?? fallback
}

/** Reads the demo's option controls into punctilio options. */
function getConfig(): TransformOptions {
  return {
    punctuationStyle: selectValue("opt-punctuation-style", "american"),
    dashStyle: selectValue("opt-dash-style", "american"),
    symbols: isChecked("opt-symbols", true),
    fractions: isChecked("opt-fractions", false),
    degrees: isChecked("opt-degrees", false),
    superscript: isChecked("opt-superscript", false),
    ligatures: isChecked("opt-ligatures", false),
    nbsp: isChecked("opt-nbsp", true),
    collapseSpaces: isChecked("opt-collapse-spaces", true),
  }
}

/**
 * Transform HTML using punctilio's rehype plugin pipeline.
 * Handles cross-element text (e.g., quotes spanning <em> tags) and
 * skip tags (code, pre, kbd, etc.) automatically via rehypePunctilio.
 */
function transformHtmlText(html: string, config: TransformOptions): string {
  const result = unified()
    .use(rehypeParse, { fragment: true })
    .use(rehypePunctilio, config)
    .use(rehypeStringify)
    .processSync(html)
  return String(result)
}

/** Runs punctilio over `text` as plain text, Markdown, or HTML. */
function doTransform(text: string, mode: TransformMode, config: TransformOptions): string {
  switch (mode) {
    case "plaintext":
      return transform(text, config)
    case "markdown":
      return transformMarkdownSync(text, config)
    case "html":
      return transformHtmlText(text, config)
    default: {
      const exhaustive: never = mode
      throw new Error(`Unknown mode: ${exhaustive}`)
    }
  }
}

/** Retitles the admonition containing `el`, keeping the title's icon in front. */
function setAdmonitionTitle(el: Element, html: string): void {
  const title = el.closest(".admonition")?.querySelector(".admonition-title-inner")
  if (!title) return
  const icon = title.querySelector(".admonition-icon")
  title.innerHTML = html
  if (icon) title.prepend(icon)
}

/** The mode in use on the last visit, or plain text. */
function savedMode(): TransformMode {
  const saved = localStorage.getItem(STORAGE_KEY_MODE)
  return saved && saved in GHOST_INPUTS ? (saved as TransformMode) : "plaintext"
}

/** Selects the option saved on an earlier visit, if the `<select>` still offers it. */
function restoreSelect(select: HTMLSelectElement): void {
  const saved = localStorage.getItem(STORAGE_KEY_OPT_PREFIX + select.id)
  if (saved && Array.from(select.options).some((option) => option.value === saved)) {
    select.value = saved
  }
}

// Owns the listeners on the current page's demo. SPA navigation can morph demo
// elements in place, listeners included, so each `nav` aborts the previous page's.
let abortController: AbortController | null = null

document.addEventListener("nav", () => {
  abortController?.abort()

  const container = document.getElementById("punctilio-demo")
  if (!container) return
  const input = document.getElementById("punctilio-input") as HTMLTextAreaElement | null
  const outputContent = container.querySelector<HTMLElement>(".punctilio-output-content")
  if (!input || !outputContent) return
  const modeButtons = container.querySelectorAll<HTMLButtonElement>(".punctilio-mode-btn")
  const optionInputs = container.querySelectorAll<HTMLInputElement | HTMLSelectElement>(
    OPTION_INPUTS_SELECTOR,
  )

  abortController = new AbortController()
  const { signal } = abortController

  let currentMode = savedMode()
  // What the copy button copies: the output, or nothing while the ghost text shows.
  let lastResult = ""

  const markActiveMode = () => {
    for (const button of modeButtons) {
      button.classList.toggle("active", button.dataset.mode === currentMode)
    }
  }

  /** Transforms the input, renders the output and mode-specific text, and saves input and mode. */
  const runTransform = () => {
    const isEmpty = input.value === ""
    const sourceText = isEmpty ? GHOST_INPUTS[currentMode] : input.value
    const result = doTransform(sourceText, currentMode, getConfig())
    lastResult = isEmpty ? "" : result

    // An empty input shows the transformed example text as a ghost placeholder.
    if (isEmpty) {
      outputContent.textContent = ""
      outputContent.dataset.placeholder = result
    } else {
      delete outputContent.dataset.placeholder
      outputContent.innerHTML = renderDiffHtml(sourceText, result)
    }
    outputContent.classList.toggle("ghost", isEmpty)
    outputContent.classList.toggle("monospace-output", currentMode !== "plaintext")
    input.placeholder = GHOST_INPUTS[currentMode]
    setAdmonitionTitle(outputContent, OUTPUT_TITLES[currentMode])
    setAdmonitionTitle(
      input,
      currentMode === "html" ? 'Input your <abbr class="small-caps">html</abbr> code' : "Input",
    )

    sessionStorage.setItem(STORAGE_KEY_INPUT, input.value)
    localStorage.setItem(STORAGE_KEY_MODE, currentMode)
  }

  input.value = sessionStorage.getItem(STORAGE_KEY_INPUT) ?? ""
  input.addEventListener("input", debounce(runTransform, TRANSFORM_DEBOUNCE_MS), { signal })

  markActiveMode()
  for (const button of modeButtons) {
    button.addEventListener(
      "click",
      () => {
        currentMode = (button.dataset.mode ?? "plaintext") as TransformMode
        markActiveMode()
        runTransform()
      },
      { signal },
    )
  }

  // Only selects are saved here; checkbox.inline.js saves and restores the checkboxes.
  for (const option of optionInputs) {
    if (option instanceof HTMLSelectElement) restoreSelect(option)
    option.addEventListener(
      "change",
      () => {
        if (option instanceof HTMLSelectElement) {
          localStorage.setItem(STORAGE_KEY_OPT_PREFIX + option.id, option.value)
        }
        runTransform()
      },
      { signal },
    )
  }

  const copyBtn = document.getElementById("punctilio-copy-btn") as HTMLButtonElement | null
  if (copyBtn) setupCopyButton(copyBtn, () => lastResult, { signal })

  // Deferred until checkbox.inline.js has restored the checkboxes.
  queueMicrotask(runTransform)
})
