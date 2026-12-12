import { InMemoryServerRepoLayer } from "./in-memory-server-repo.ts"
import { defineServerRepoContract } from "./server-repo.contract.ts"

defineServerRepoContract("InMemoryServerRepoLayer", () => InMemoryServerRepoLayer)
