import path from "node:path"
import { TypespaceApi } from "@typespace/shared/api/typespace-api"
import { prosemirrorSchemaSpec } from "@typespace/shared/domain/prosemirror-spec"
import { OpenApi } from "effect/http-api"

interface ContractTarget {
  readonly filePath: string
  readonly content: string
}

const contractsDir = path.resolve(import.meta.dirname, "../contracts")

const targets: ReadonlyArray<ContractTarget> = [
  {
    filePath: path.join(contractsDir, "openapi.json"),
    content: `${JSON.stringify(OpenApi.fromApi(TypespaceApi), null, 2)}\n`,
  },
  {
    filePath: path.join(contractsDir, "prosemirror-schema.json"),
    content: `${JSON.stringify(prosemirrorSchemaSpec, null, 2)}\n`,
  },
]

const checkMode = Bun.argv.includes("--check")

async function main() {
  if (checkMode) {
    const stale = await findStaleTargets(targets)

    if (stale.length > 0) {
      console.error(
        `Stale contract files (${stale.join(", ")}). Run \`bun run contracts:generate\` to update.`,
      )
      process.exit(1)
    }

    return
  }

  await Promise.all(targets.map((target) => Bun.write(target.filePath, target.content)))
}

async function findStaleTargets(list: ReadonlyArray<ContractTarget>): Promise<ReadonlyArray<string>> {
  const checks = await Promise.all(
    list.map(async (target) => {
      const file = Bun.file(target.filePath)
      const exists = await file.exists()
      const current = exists ? await file.text() : ""

      return current === target.content ? null : path.relative(process.cwd(), target.filePath)
    }),
  )

  return checks.filter((entry): entry is string => entry !== null)
}

await main()
