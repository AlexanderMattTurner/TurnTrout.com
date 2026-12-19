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
const OPTION_INPUTS_SELECTOR = ".punctilio-options-list input, .punctilio-options-list select"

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

/** Restores each option `<select>` to its saved value, if that value is still offered. */
function restoreSavedSelects(optionInputs: Iterable<HTMLInputElement | HTMLSelectElement>): void {
  for (const opt of optionInputs) {
    if (!(opt instanceof HTMLSelectElement)) continue
    const saved = localStorage.getItem(STORAGE_KEY_OPT_PREFIX + opt.id)
    if (saved && Array.from(opt.options).some((o) => o.value === saved)) {
      opt.value = saved
    }
  }
}

let abortController: AbortController | null = null

document.addEventListener("nav", () => {
  abortController?.abort()

  const container = document.getElementById("punctilio-demo")
  if (!container) return

  const input = document.getElementById("punctilio-input") as HTMLTextAreaElement | null
  const outputContent = container.querySelector(".punctilio-output-content") as HTMLElement | null
  const modeButtons = container.querySelectorAll<HTMLButtonElement>(".punctilio-mode-btn")
  const copyBtn = document.getElementById("punctilio-copy-btn") as HTMLButtonElement | null
  const outputTitleInner = outputContent
    ?.closest(".admonition")
    ?.querySelector(".admonition-title-inner") as HTMLElement | null
  const inputTitleInner = input
    ?.closest(".admonition")
    ?.querySelector(".admonition-title-inner") as HTMLElement | null

  if (!input || !outputContent) return

  let lastResult = ""

  const controller = new AbortController()
  abortController = controller
  const { signal } = controller

  // Restore saved mode and input, or fall back to defaults
  const savedMode = localStorage.getItem(STORAGE_KEY_MODE) as TransformMode | null
  let currentMode: TransformMode = savedMode && savedMode in GHOST_INPUTS ? savedMode : "plaintext"

  const optionInputs = container.querySelectorAll<HTMLInputElement | HTMLSelectElement>(
    OPTION_INPUTS_SELECTOR,
  )

  restoreSavedSelects(optionInputs)

  const runTransform = () => {
    const config = getConfig()
    const isEmpty = input.value === ""

    // When the input is empty, show transformed ghost text in the output
    const sourceText = isEmpty ? GHOST_INPUTS[currentMode] : input.value
    const result = doTransform(sourceText, currentMode, config)
    lastResult = isEmpty ? "" : result

    if (isEmpty) {
      outputContent.textContent = ""
      outputContent.dataset.placeholder = result
    } else {
      delete outputContent.dataset.placeholder
      outputContent.innerHTML = renderDiffHtml(sourceText, result)
    }
    outputContent.classList.toggle("ghost", isEmpty)

    // Persist input text and mode
    sessionStorage.setItem(STORAGE_KEY_INPUT, input.value)
    localStorage.setItem(STORAGE_KEY_MODE, currentMode)

    updateTitles(currentMode, inputTitleInner, outputTitleInner)
    const isCodeMode = currentMode === "markdown" || currentMode === "html"
    outputContent.classList.toggle("monospace-output", isCodeMode)

    input.placeholder = GHOST_INPUTS[currentMode]
  }

  const debouncedTransform = debounce(runTransform, 100)

  // Restore saved input; leave empty when none so the ghost placeholder shows
  const savedInput = sessionStorage.getItem(STORAGE_KEY_INPUT)
  input.value = savedInput ?? ""

  // Sync mode button active state with restored mode
  for (const b of modeButtons) {
    b.classList.toggle("active", b.dataset.mode === currentMode)
  }

  // Defer initial transform to run after checkbox.inline.js restores checkbox state
  queueMicrotask(runTransform)

  // Live transform on input
  input.addEventListener("input", debouncedTransform, { signal })

  // Mode switching
  for (const btn of modeButtons) {
    btn.addEventListener(
      "click",
      () => {
        for (const b of modeButtons) b.classList.remove("active")
        btn.classList.add("active")
        currentMode = (btn.dataset.mode ?? "plaintext") as TransformMode
        runTransform()
      },
      { signal },
    )
  }

  // Options changes trigger re-transform and persist select values
  for (const opt of optionInputs) {
    opt.addEventListener(
      "change",
      () => {
        if (opt instanceof HTMLSelectElement)
          localStorage.setItem(STORAGE_KEY_OPT_PREFIX + opt.id, opt.value)
        runTransform()
      },
      { signal },
    )
  }

  // Copy output button — reuses shared clipboard button setup from code blocks
  if (copyBtn) {
    setupCopyButton(copyBtn, () => lastResult, { signal })
  }
})
