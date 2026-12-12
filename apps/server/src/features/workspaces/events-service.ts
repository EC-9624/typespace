import { Context, Effect, Layer, PubSub, Scope, Stream } from "effect"
import type { WorkspaceId } from "@typespace/shared/domain/document"
import type { WorkspaceChangeEvent } from "@typespace/shared/api/contracts"

export class WorkspaceEventsService extends Context.Service<
  WorkspaceEventsService,
  {
    readonly publish: (event: WorkspaceChangeEvent) => Effect.Effect<void>
    readonly subscribe: (workspaceId: WorkspaceId) => Stream.Stream<WorkspaceChangeEvent>
    readonly subscribeScoped: (
      workspaceId: WorkspaceId,
    ) => Effect.Effect<Stream.Stream<WorkspaceChangeEvent>, never, Scope.Scope>
  }
>()("@typespace/WorkspaceEventsService") {}

export const WorkspaceEventsLayer: Layer.Layer<WorkspaceEventsService> = Layer.effect(
  WorkspaceEventsService,
  Effect.gen(function* () {
    const pubsub = yield* Effect.acquireRelease(
      PubSub.unbounded<WorkspaceChangeEvent>(),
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

    const subscribe = (workspaceId: WorkspaceId): Stream.Stream<WorkspaceChangeEvent> =>
      Stream.unwrap(subscribeScoped(workspaceId))

    return WorkspaceEventsService.of({
      publish,
      subscribe,
      subscribeScoped,
    })
  }),
)
