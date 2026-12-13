import { Schema } from "effect"
import type { IconName } from "../icons/icon-paths.ts"
import type { TypespaceDoc } from "./document.ts"

export const FileKind = Schema.Literals(["note"])

export type FileKind = typeof FileKind.Type

export const defaultFileKind: FileKind = "note"

export interface FileKindDescriptor {
  readonly kind: FileKind
  readonly label: string
  readonly pluralLabel: string
  readonly icon: IconName
  readonly defaultTitle: string
  readonly placeholderTitle: string
  readonly supportsMarkdownExport: boolean
  readonly createInitialDoc: () => TypespaceDoc
}

const FILE_KIND_DESCRIPTORS: Record<FileKind, FileKindDescriptor> = {
  note: {
    kind: "note",
    label: "Note",
    pluralLabel: "Notes",
    icon: "file",
    defaultTitle: "",
    placeholderTitle: "Untitled",
    supportsMarkdownExport: true,
    createInitialDoc: () => ({
      type: "doc",
      content: [{ type: "paragraph" }],
    }),
  },
}

export const FILE_TYPE_REGISTRY: ReadonlyArray<FileKindDescriptor> = [
  FILE_KIND_DESCRIPTORS.note,
]

export function getFileKindDescriptor(kind: FileKind): FileKindDescriptor {
  return FILE_KIND_DESCRIPTORS[kind]
}
