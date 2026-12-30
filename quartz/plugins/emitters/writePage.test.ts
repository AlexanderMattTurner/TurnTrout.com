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

    expect(names).toEqual(["head", "PageShell", "before", "body", "left", "right"])
  })
})
