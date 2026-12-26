import { describe, expect, it } from "@jest/globals"
import fs from "fs"
import os from "os"
import path from "path"

import { type BuildCtx } from "../../util/ctx"
import { type FullSlug } from "../../util/path"
import { write } from "./write"

describe("write", () => {
  it("creates parent directories, writes the file, and leaves no temp file", async () => {
    const output = fs.mkdtempSync(path.join(os.tmpdir(), "write-test-"))
    const ctx = { argv: { output } } as unknown as BuildCtx

    const fp = await write({ ctx, slug: "a/b/page" as FullSlug, ext: ".html", content: "hi" })

    expect(fp).toBe(`${output}/a/b/page.html`)
    expect(fs.readFileSync(fp, "utf-8")).toBe("hi")
    expect(fs.readdirSync(path.join(output, "a/b"))).toEqual(["page.html"])
    fs.rmSync(output, { recursive: true })
  })
})
