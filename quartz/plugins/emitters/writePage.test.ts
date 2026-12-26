import { describe, expect, it } from "@jest/globals"

import { type FullPageLayout, type QuartzComponent } from "../../components/types"
import { layoutComponents } from "./writePage"

const component = (name: string): QuartzComponent => {
  const fn = (() => null) as unknown as QuartzComponent
  Object.defineProperty(fn, "name", { value: name })
  return fn
}

describe("layoutComponents", () => {
  it("lists head, page shell, before-body, body, left, and right components in order", () => {
    const layout: FullPageLayout = {
      head: component("head"),
      beforeBody: [component("before")],
      pageBody: component("body"),
      left: [component("left")],
      right: [component("right")],
    }

    const names = layoutComponents(layout).map((component) => component.name)

    expect(names[0]).toBe("head")
    expect(names.slice(2)).toEqual(["before", "body", "left", "right"])
    expect(names).toHaveLength(6)
  })
})
