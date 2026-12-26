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
const OPTION_SELECTS_SELECTOR = ".punctilio-options-list select"
const OPTION_INPUTS_SELECTOR = `.punctilio-options-list input, ${OPTION_SELECTS_SELECTOR}`

type TransformMode = "plaintext" | "markdown" | "html"

/** Mode-specific example text shown as ghost placeholders when the input is empty. */
const GHOST_INPUTS: Record<TransformMode, string> = {
  plaintext: `She said "I can't believe it --- we got the work done..."`,
  markdown: `She said "I can't *believe* it --- we got the work **done**..."`,
  html: `<p>She said "I can't <em>believe</em> it --- we got the work <b>done</b>..."</p>`,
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

/** Replaces an admonition title's text, keeping its icon in front. */
function setAdmonitionTitle(titleInner: HTMLElement | null, html: string): void {
  if (!titleInner) return
  const icon = titleInner.querySelector(".admonition-icon")
  titleInner.innerHTML = html
  if (icon) titleInner.prepend(icon)
}

/** Retitles the input and output admonitions for `mode`. */
function updateTitles(
  mode: TransformMode,
  inputTitleInner: HTMLElement | null,
  outputTitleInner: HTMLElement | null,
): void {
  const outputTitles: Record<TransformMode, string> = {
    plaintext: "Text output",
    markdown: "Markdown source output",
    html: '<abbr class="small-caps">Html</abbr> source output',
  }
  setAdmonitionTitle(outputTitleInner, outputTitles[mode])
  setAdmonitionTitle(
    inputTitleInner,
    mode === "html" ? 'Input your <abbr class="small-caps">html</abbr> code' : "Input",
  )
}

/** Restores each option `<select>` to its saved value, if still offered, and saves later changes. */
function persistSelects(selects: Iterable<HTMLSelectElement>, signal: AbortSignal): void {
  for (const select of selects) {
    const key = STORAGE_KEY_OPT_PREFIX + select.id
    const saved = localStorage.getItem(key)
    if (saved && Array.from(select.options).some((option) => option.value === saved)) {
      select.value = saved
    }
    select.addEventListener("change", () => localStorage.setItem(key, select.value), { signal })
  }
}

/** The mode in use on the last visit, or plain text. */
function savedMode(): TransformMode {
  const saved = localStorage.getItem(STORAGE_KEY_MODE)
  return saved && saved in GHOST_INPUTS ? (saved as TransformMode) : "plaintext"
}

/**
 * Marks the active mode's button and calls `onSelect` when another is clicked.
 * Returns the initial mode, which is the one saved on the last visit.
 */
function setUpModeButtons(
  container: HTMLElement,
  signal: AbortSignal,
  onSelect: (mode: TransformMode) => void,
): TransformMode {
  const buttons = container.querySelectorAll<HTMLButtonElement>(".punctilio-mode-btn")
  const markActive = (mode: TransformMode) => {
    for (const button of buttons) {
      button.classList.toggle("active", button.dataset.mode === mode)
    }
  }
  for (const button of buttons) {
    const mode = (button.dataset.mode ?? "plaintext") as TransformMode
    const select = () => {
      markActive(mode)
      onSelect(mode)
    }
    button.addEventListener("click", select, { signal })
  }

  const initialMode = savedMode()
  markActive(initialMode)
  return initialMode
}

/** The title-text element of the admonition containing `el`. */
function admonitionTitleOf(el: Element): HTMLElement | null {
  return el.closest(".admonition")?.querySelector<HTMLElement>(".admonition-title-inner") ?? null
}

/**
 * Shows punctilio's output for the input as a diff, or, when the input is
 * empty, the transformed example text as a ghost placeholder. Returns the
 * text the copy button copies.
 */
function renderOutput(
  input: HTMLTextAreaElement,
  outputContent: HTMLElement,
  mode: TransformMode,
): string {
  const isEmpty = input.value === ""
  const sourceText = isEmpty ? GHOST_INPUTS[mode] : input.value
  const result = doTransform(sourceText, mode, getConfig())

  if (isEmpty) {
    outputContent.textContent = ""
    outputContent.dataset.placeholder = result
  } else {
    delete outputContent.dataset.placeholder
    outputContent.innerHTML = renderDiffHtml(sourceText, result)
  }
  outputContent.classList.toggle("ghost", isEmpty)
  outputContent.classList.toggle("monospace-output", mode === "markdown" || mode === "html")
  return isEmpty ? "" : result
}

let abortController: AbortController | null = null

document.addEventListener("nav", () => {
  abortController?.abort()

  const container = document.getElementById("punctilio-demo")
  if (!container) return
  const input = document.getElementById("punctilio-input") as HTMLTextAreaElement | null
  const outputContent = container.querySelector<HTMLElement>(".punctilio-output-content")
  if (!input || !outputContent) return

  abortController = new AbortController()
  const { signal } = abortController

  let lastResult = ""
  const runTransform = () => {
    lastResult = renderOutput(input, outputContent, currentMode)
    sessionStorage.setItem(STORAGE_KEY_INPUT, input.value)
    localStorage.setItem(STORAGE_KEY_MODE, currentMode)
    updateTitles(currentMode, admonitionTitleOf(input), admonitionTitleOf(outputContent))
    input.placeholder = GHOST_INPUTS[currentMode]
  }
  let currentMode = setUpModeButtons(container, signal, (mode) => {
    currentMode = mode
    runTransform()
  })

  persistSelects(container.querySelectorAll<HTMLSelectElement>(OPTION_SELECTS_SELECTOR), signal)
  // With no saved input, the empty textarea shows the ghost placeholder.
  input.value = sessionStorage.getItem(STORAGE_KEY_INPUT) ?? ""
  // Defer initial transform to run after checkbox.inline.js restores checkbox state
  queueMicrotask(runTransform)

  input.addEventListener("input", debounce(runTransform, TRANSFORM_DEBOUNCE_MS), { signal })
  for (const opt of container.querySelectorAll(OPTION_INPUTS_SELECTOR)) {
    opt.addEventListener("change", runTransform, { signal })
  }

  const copyBtn = document.getElementById("punctilio-copy-btn") as HTMLButtonElement | null
  if (copyBtn) setupCopyButton(copyBtn, () => lastResult, { signal })
})
