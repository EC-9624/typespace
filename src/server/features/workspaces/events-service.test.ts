import { describe, expect, it } from "@effect/vitest"
import { Effect, Fiber, Stream } from "effect"
import { HttpServerRequest } from "effect/http"
import { WorkspaceId, defaultWorkspaceId } from "../../../shared/domain/document.ts"
import { CLIENT_ID_HEADER, WorkspaceChangeEvent } from "../../../shared/api/contracts.ts"
import {
  WorkspaceEventsLayer,
  WorkspaceEventsService,
  publishRequestChange,
} from "./events-service.ts"

const secondaryWorkspaceId = WorkspaceId.make("ws-secondary")

function makeEvent(
  workspaceId: WorkspaceId,
  entityId: string,
  clientId: string | null = "client-a",
): WorkspaceChangeEvent {
  return WorkspaceChangeEvent.make({
    type: "page_saved",
    workspaceId,
    entityId,
    version: 2,
    clientId,
    timestamp: "2026-12-12T16:00:00.000Z",
  })
}

describe("WorkspaceEventsLayer", () => {
  it.effect("delivers published events to a subscriber on the matching workspace", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const events = yield* WorkspaceEventsService
        const stream = yield* events.subscribeScoped(defaultWorkspaceId)
        const expected = makeEvent(defaultWorkspaceId, "page-1")

        const collector = yield* stream.pipe(
          Stream.take(1),
          Stream.runCollect,
          Effect.forkScoped,
        )

        yield* events.publish(expected)

        const received = yield* Fiber.join(collector)

        expect(received).toEqual([expected])
      }),
    ).pipe(Effect.provide(WorkspaceEventsLayer)),
  )

  it.effect("filters out events belonging to other workspaces", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const events = yield* WorkspaceEventsService
        const stream = yield* events.subscribeScoped(defaultWorkspaceId)
        const otherEvent = makeEvent(secondaryWorkspaceId, "page-other")
        const matchingEvent = makeEvent(defaultWorkspaceId, "page-match")

        const collector = yield* stream.pipe(
          Stream.take(1),
          Stream.runCollect,
          Effect.forkScoped,
        )

        yield* events.publish(otherEvent)
        yield* events.publish(matchingEvent)

        const received = yield* Fiber.join(collector)

        expect(received).toEqual([matchingEvent])
      }),
    ).pipe(Effect.provide(WorkspaceEventsLayer)),
  )

  it.effect("broadcasts each event to multiple concurrent subscribers on the same workspace", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const events = yield* WorkspaceEventsService
        const streamA = yield* events.subscribeScoped(defaultWorkspaceId)
        const streamB = yield* events.subscribeScoped(defaultWorkspaceId)
        const first = makeEvent(defaultWorkspaceId, "page-1", "client-a")
        const second = makeEvent(defaultWorkspaceId, "page-2", "client-b")

        const fiberA = yield* streamA.pipe(
          Stream.take(2),
          Stream.runCollect,
          Effect.forkScoped,
        )

        const fiberB = yield* streamB.pipe(
          Stream.take(2),
          Stream.runCollect,
          Effect.forkScoped,
        )

        yield* events.publish(first)
        yield* events.publish(second)

        const receivedA = yield* Fiber.join(fiberA)
        const receivedB = yield* Fiber.join(fiberB)

        expect({ receivedA, receivedB }).toEqual({
          receivedA: [first, second],
          receivedB: [first, second],
        })
      }),
    ).pipe(Effect.provide(WorkspaceEventsLayer)),
  )

})

describe("publishRequestChange", () => {
  it.effect("publishes a workspace change with the trimmed client id header", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const events = yield* WorkspaceEventsService
        const stream = yield* events.subscribeScoped(defaultWorkspaceId)

        const collector = yield* stream.pipe(
          Stream.take(1),
          Stream.runCollect,
          Effect.forkScoped,
        )

        const request = HttpServerRequest.fromWeb(
          new Request("http://localhost/api/pages", {
            method: "POST",
            headers: { [CLIENT_ID_HEADER]: "  web-tab-1  " },
          }),
        )

        yield* publishRequestChange(events, {
          type: "page_created",
          workspaceId: defaultWorkspaceId,
          entityId: "page-1",
          version: 1,
          timestamp: "2026-12-12T16:00:00.000Z",
        }).pipe(Effect.provideService(HttpServerRequest.HttpServerRequest, request))

        const received = yield* Fiber.join(collector)

        expect(received).toEqual([
          WorkspaceChangeEvent.make({
            type: "page_created",
            workspaceId: defaultWorkspaceId,
            entityId: "page-1",
            version: 1,
            clientId: "web-tab-1",
            timestamp: "2026-12-12T16:00:00.000Z",
          }),
        ])
      }),
    ).pipe(Effect.provide(WorkspaceEventsLayer)),
  )

  it.effect("normalizes missing or blank client id headers to null", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const events = yield* WorkspaceEventsService
        const stream = yield* events.subscribeScoped(defaultWorkspaceId)

        const collector = yield* stream.pipe(
          Stream.take(1),
          Stream.runCollect,
          Effect.forkScoped,
        )

        const request = HttpServerRequest.fromWeb(
          new Request("http://localhost/api/pages", {
            method: "POST",
            headers: { [CLIENT_ID_HEADER]: "   " },
          }),
        )

        yield* publishRequestChange(events, {
          type: "folder_deleted",
          workspaceId: defaultWorkspaceId,
          entityId: "folder-1",
          version: null,
          timestamp: "2026-12-12T16:00:00.000Z",
        }).pipe(Effect.provideService(HttpServerRequest.HttpServerRequest, request))

        const received = yield* Fiber.join(collector)

        expect(received[0]?.clientId).toBeNull()
      }),
    ).pipe(Effect.provide(WorkspaceEventsLayer)),
  )
})
