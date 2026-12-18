import { Context, Effect, Layer, PubSub, Scope, Stream } from "effect"
import { HttpServerRequest } from "effect/http"
import type { WorkspaceId } from "../../../shared/domain/document.ts"
import { CLIENT_ID_HEADER, WorkspaceChangeEvent } from "../../../shared/api/contracts.ts"

interface WorkspaceEvents {
  readonly publish: (event: WorkspaceChangeEvent) => Effect.Effect<void>
  readonly subscribeScoped: (
    workspaceId: WorkspaceId,
  ) => Effect.Effect<Stream.Stream<WorkspaceChangeEvent>, never, Scope.Scope>
}

export class WorkspaceEventsService extends Context.Service<
  WorkspaceEventsService,
  WorkspaceEvents
>()("@typespace/WorkspaceEventsService") {}

const MAX_EVENT_BUFFER_SIZE = 256
const MAX_CLIENT_ID_LENGTH = 128

export const WorkspaceEventsLayer: Layer.Layer<WorkspaceEventsService> = Layer.effect(
  WorkspaceEventsService,
  Effect.gen(function* () {
    const pubsub = yield* Effect.acquireRelease(
      PubSub.sliding<WorkspaceChangeEvent>(MAX_EVENT_BUFFER_SIZE),
      (channel) => PubSub.shutdown(channel),
    )

    const publish = Effect.fn("WorkspaceEvents.publish")(function* (event: WorkspaceChangeEvent) {
      yield* PubSub.publish(pubsub, event)
    })

    const subscribeScoped = Effect.fn("WorkspaceEvents.subscribeScoped")(function* (
      workspaceId: WorkspaceId,
    ) {
      const subscription = yield* PubSub.subscribe(pubsub)

      return Stream.fromSubscription(subscription).pipe(
        Stream.filter((event) => event.workspaceId === workspaceId),
      )
    })

    return WorkspaceEventsService.of({
      publish,
      subscribeScoped,
    })
  }),
)

export function publishRequestChange(
  events: WorkspaceEvents,
  change: Omit<WorkspaceChangeEvent, "clientId">,
) {
  return Effect.gen(function* () {
    const request = yield* HttpServerRequest.HttpServerRequest
    const rawClientId = request.headers[CLIENT_ID_HEADER]?.trim()

    const clientId =
      rawClientId && rawClientId.length > 0 && rawClientId.length <= MAX_CLIENT_ID_LENGTH
        ? rawClientId
        : null

    yield* events.publish(
      WorkspaceChangeEvent.make({
        ...change,
        clientId,
      }),
    )
  })
}
