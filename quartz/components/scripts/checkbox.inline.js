/** Storage key for the `index`th checkbox on the current page. */
const checkboxId = (index) => {
  const slug = window.document.body.dataset.slug
  return `${slug}-checkbox-${index}`
}

document.addEventListener("nav", () => {
  const checkboxes = document.querySelectorAll("input.checkbox-toggle")
  const states = window.__quartz_checkbox_states || new Map()

  const saveState = (id, checked) => {
    localStorage.setItem(id, checked ? "true" : "false")
    states.set(id, checked)
  }

  // Element→index map for O(1) lookups during cascade
  const indexMap = new Map()
  checkboxes.forEach((el, index) => indexMap.set(el, index))

  /** Checks every checkbox nested under `el`'s list item and saves their state. */
  const checkDescendants = (el) => {
    const li = el.closest("li")
    if (!li) return
    const descendants = li.querySelectorAll(
      ":scope > ul input.checkbox-toggle, :scope > ol input.checkbox-toggle",
    )
    descendants.forEach((descendant) => {
      descendant.checked = true
      const descIndex = indexMap.get(descendant)
      if (descIndex !== undefined) saveState(checkboxId(descIndex), true)
    })
  }

  checkboxes.forEach((el, index) => {
    const elId = checkboxId(index)

    el.addEventListener("change", () => {
      saveState(elId, el.checked)
      if (el.checked) checkDescendants(el)
    })

    if (states.has(elId)) {
      el.checked = states.get(elId)
    }
  })

  // Only direct checkbox clicks toggle; clicks elsewhere on the label do not.
  document.querySelectorAll("label:has(> input.checkbox-toggle)").forEach((label) => {
    label.addEventListener("click", (e) => {
      if (e.target !== label.querySelector("input.checkbox-toggle")) {
        e.preventDefault()
      }
    })
  })
})
