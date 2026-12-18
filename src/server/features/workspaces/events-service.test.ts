import { describe, expect, it } from "@effect/vitest"
import { Context, Deferred, Effect, Exit, Fiber, Layer, Scope, Stream } from "effect"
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

function makeChangeRequest(clientIdHeader?: string) {
  return HttpServerRequest.fromWeb(
    new Request("http://localhost/api/pages", {
      method: "POST",
      ...(clientIdHeader !== undefined && { headers: { [CLIENT_ID_HEADER]: clientIdHeader } }),
    }),
  )
}

describe("WorkspaceEventsService", () => {
  it("exposes the @typespace/WorkspaceEventsService key", () => {
    expect(WorkspaceEventsService.key).toBe("@typespace/WorkspaceEventsService")
  })
})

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

  it.effect("unsubscribes and ends a subscriber stream when its scope closes", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const events = yield* WorkspaceEventsService
        const subScope = yield* Scope.make()
        const sawFirst = yield* Deferred.make<void>()

        const stream = yield* events
          .subscribeScoped(defaultWorkspaceId)
          .pipe(Scope.provide(subScope))

        const collector = yield* stream.pipe(
          Stream.tap(() => Deferred.succeed(sawFirst, undefined)),
          Stream.runCollect,
          Effect.forkScoped,
        )

        const first = makeEvent(defaultWorkspaceId, "page-before-close")

        yield* events.publish(first)
        yield* Deferred.await(sawFirst)
        yield* Scope.close(subScope, Exit.void)
        yield* events.publish(makeEvent(defaultWorkspaceId, "page-after-close"))

        const received = yield* Fiber.join(collector)

        expect(received).toEqual([first])
      }),
    ).pipe(Effect.provide(WorkspaceEventsLayer)),
  )

  it.effect("ends active subscriber streams cleanly when the PubSub layer scope shuts down", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const layerScope = yield* Scope.make()
        const sawFirst = yield* Deferred.make<void>()
        const context = yield* Layer.buildWithScope(WorkspaceEventsLayer, layerScope)
        const events = Context.get(context, WorkspaceEventsService)
        const stream = yield* events.subscribeScoped(defaultWorkspaceId)

        const collector = yield* stream.pipe(
          Stream.tap(() => Deferred.succeed(sawFirst, undefined)),
          Stream.runCollect,
          Effect.forkScoped,
        )

        const first = makeEvent(defaultWorkspaceId, "page-before-shutdown")

        yield* events.publish(first)
        yield* Deferred.await(sawFirst)
        yield* Scope.close(layerScope, Exit.void)

        const received = yield* Fiber.join(collector)

        expect(received).toEqual([first])
      }),
    ),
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

        yield* publishRequestChange(events, {
          type: "page_created",
          workspaceId: defaultWorkspaceId,
          entityId: "page-1",
          version: 1,
          timestamp: "2026-12-12T16:00:00.000Z",
        }).pipe(
          Effect.provideService(HttpServerRequest.HttpServerRequest, makeChangeRequest("  web-tab-1  ")),
        )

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

  it.effect("normalizes missing, blank, and overly long client id headers to null while accepting 128 chars", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const events = yield* WorkspaceEventsService
        const stream = yield* events.subscribeScoped(defaultWorkspaceId)

        const collector = yield* stream.pipe(
          Stream.take(4),
          Stream.runCollect,
          Effect.forkScoped,
        )

        const exact128 = "a".repeat(128)
        const over128 = "b".repeat(129)

        const requests = [
          makeChangeRequest(undefined),
          makeChangeRequest("   "),
          makeChangeRequest(over128),
          makeChangeRequest(exact128),
        ]

        yield* Effect.forEach(requests, (request, index) =>
          publishRequestChange(events, {
            type: "folder_deleted",
            workspaceId: defaultWorkspaceId,
            entityId: `folder-${index}`,
            version: null,
            timestamp: "2026-12-12T16:00:00.000Z",
          }).pipe(Effect.provideService(HttpServerRequest.HttpServerRequest, request)),
        )

        const received = yield* Fiber.join(collector)

        expect(received.map((event) => event.clientId)).toEqual([null, null, null, exact128])
      }),
    ).pipe(Effect.provide(WorkspaceEventsLayer)),
  )
})
