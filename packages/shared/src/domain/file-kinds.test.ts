import { describe, expect, it } from "@effect/vitest"
import { Option, Schema } from "effect"
import { ICONS } from "../icons/icon-paths.ts"
import { TypespaceDoc, defaultEmptyDoc } from "./document.ts"
import {
  FILE_TYPE_REGISTRY,
  FileKind,
  defaultFileKind,
  getFileKindDescriptor,
} from "./file-kinds.ts"

describe("FileKind", () => {
  it("accepts registered file kinds and rejects unknown kinds", () => {
    const decode = Schema.decodeUnknownOption(FileKind)

    expect(Option.getOrNull(decode("note"))).toBe("note")
    expect(Option.isNone(decode("canvas"))).toBe(true)
    expect(Option.isNone(decode(""))).toBe(true)
  })
})

describe("defaultFileKind", () => {
  it("defaults to note", () => {
    expect(defaultFileKind).toBe("note")
  })
})

describe("FILE_TYPE_REGISTRY", () => {
  it("registers the note descriptor with a valid icon and initial doc factory", () => {
    const noteDescriptor = FILE_TYPE_REGISTRY.find((entry) => entry.kind === "note")

    expect(FILE_TYPE_REGISTRY.map((entry) => entry.kind)).toEqual(["note"])
    expect(noteDescriptor?.icon !== undefined && noteDescriptor.icon in ICONS).toBe(true)
    expect(noteDescriptor?.createInitialDoc()).toEqual(defaultEmptyDoc())
  })
})

describe("getFileKindDescriptor", () => {
  it("returns full metadata and fresh valid TypespaceDoc instances for note", () => {
    const descriptor = getFileKindDescriptor("note")
    const docA = descriptor.createInitialDoc()
    const docB = descriptor.createInitialDoc()

    expect({
      kind: descriptor.kind,
      label: descriptor.label,
      pluralLabel: descriptor.pluralLabel,
      icon: descriptor.icon,
      defaultTitle: descriptor.defaultTitle,
      placeholderTitle: descriptor.placeholderTitle,
      supportsMarkdownExport: descriptor.supportsMarkdownExport,
    }).toEqual({
      kind: "note",
      label: "Note",
      pluralLabel: "Notes",
      icon: "file",
      defaultTitle: "",
      placeholderTitle: "Untitled",
      supportsMarkdownExport: true,
    })

    expect(Schema.decodeSync(TypespaceDoc)(docA)).toEqual(defaultEmptyDoc())
    expect(docA).not.toBe(docB)
  })
})
