# How much should a workflow step author know about `@remotable`?

Suppose you're adding `cases.markReviewed`. You already know how to update a
case. Should you also have to write a worker class, register it in a second
place, or know how the worker calls the Cases client?

**On this branch, you write the [step](../../../x-pack/platform/plugins/shared/cases/server/workflows/steps/mark_reviewed.ts)
and [register it once](../../../x-pack/platform/plugins/shared/cases/server/workflows/registry.ts#L24-L28).**
It uses an existing Cases operation, so there's nothing to add under `server/remote/`.
We ran it through Task Manager and verified the worker changed the title in two spaces.

This builds on [Mike and Rudolf's original PoC](https://github.com/elastic/kibana/pull/309820).
It changes how plugins contribute code, not how workers are scheduled.
[Implementation diff](https://github.com/shahargl/kibana/commit/1ec341cad1b6227a7d4f69c839fa32ea4bbbe3ca) ·
[Tests, timings and reproduction](./compare/README.md)

## 1. Adding a step: what did we stop writing?

Compare the same step, `cases.setTitle`, on both branches. Its
[business logic](../../../x-pack/platform/plugins/shared/cases/server/workflows/steps/simple_steps.ts#L102-L110)
didn't change.

### Before: register the factory locally, then wrap it for the worker

The original [local registry](https://github.com/shahargl/kibana/blob/dc977843cc76/x-pack/platform/plugins/shared/cases/server/workflows/registry.ts#L71)
already listed `setTitleStepDefinition`. But the worker expected a class with
a `run` method. Cases supplied [this wrapper](https://github.com/shahargl/kibana/blob/dc977843cc76/x-pack/platform/plugins/shared/cases/server/remote/set_title_step.ts#L17-L22)
(types shortened):

```ts
export class SetTitleStep implements RemoteWorkflowStep {
  constructor(@inject(CasesClientOperationsToken) private readonly api: CasesClientOperationsApi) {}

  async run(...args) {
    return runCasesStep(this.api, setTitleStepDefinition, ...args);
  }
}
```

That class doesn't set a title. It connects a particular factory to the
shared `runCasesStep` helper. For `setStatus`, the important difference is
just the name of the factory. Each class also needed a
[remote manifest entry](https://github.com/shahargl/kibana/blob/dc977843cc76/x-pack/platform/plugins/shared/cases/server/remote/index.ts#L124-L129):

```ts
{
  kind: WorkflowStepKind,
  stepType: 'cases.setTitle',
  modulePath: require.resolve('./set_title_step'),
  exportName: 'SetTitleStep',
}
```

### Now: register the factory once for both paths

This [one entry](../../../x-pack/platform/plugins/shared/cases/server/workflows/registry.ts#L104-L108)
replaces the local list item, the worker class and the separate manifest entry:

```ts
{
  stepType: 'cases.setTitle',
  modulePath: require.resolve('./steps/simple_steps'),
  exportName: 'setTitleStepDefinition',
}
```

Notice where `modulePath` points now: **the existing step, not a wrapper**.

- **Workflows** marks its [registration helper](../../platform/plugins/shared/workflows_extensions/server/step_registry/worker_step.ts#L25-L35)
  with `'use worker'`. The build recognizes registries declared through that
  helper. Step authors don't put the directive in each handler.
- **Cases** supplies [one adapter](../../../x-pack/platform/plugins/shared/cases/server/remote/run_cases_step.ts#L21-L53)
  that accepts a factory and creates the class the runtime expects. The
  [local registration](../../../x-pack/platform/plugins/shared/cases/server/workflows/index.ts#L36-L42)
  and [remote manifest](../../../x-pack/platform/plugins/shared/cases/server/remote/index.ts#L22-L35)
  consume the same list.

We removed **31 of 33 handwritten Cases step wrappers**, not 31 of 33 steps.
Two still need custom wiring: `addAttachments` builds its schema after other
plugins contribute attachment types, and `createCaseFromTemplate` takes a
flag that changes its lookup behavior. Neither fits the adapter's
`factory(getClient)` signature.

## 2. What if the next step needs a new client operation?

That's a separate cost, paid **once per operation**, not once per step.
The handler runs in the worker, but the real Cases client lives on the
coordinator. Here's how `bulkUpdate` crosses that boundary.

**Before**, Cases wrote a [typed contract](https://github.com/shahargl/kibana/blob/dc977843cc76/x-pack/platform/plugins/shared/cases/server/remote/client_operations_tokens.ts#L29),
a [worker proxy](https://github.com/shahargl/kibana/blob/dc977843cc76/x-pack/platform/plugins/shared/cases/server/remote/create_workflow_client.ts#L36)
and a [coordinator method](https://github.com/shahargl/kibana/blob/dc977843cc76/x-pack/platform/plugins/shared/cases/server/remote/client_operations.ts#L119-L125).
The two ends looked like this (types shortened):

```ts
// Worker: forward the call with the execution scope.
bulkUpdate: (...args) => restoreCasesErrorName(api.caseBulkUpdate(scopeId, args)),

// Coordinator: resolve the scoped client and perform the update.
caseBulkUpdate(scopeId, args) {
  return this.#call(scopeId, 'cases.bulkUpdate', args, (client) =>
    client.cases.bulkUpdate(...args)
  );
}
```

**Now**, Cases explicitly [allows the operation](../../../x-pack/platform/plugins/shared/cases/server/remote/client_operations_source.ts#L20-L25)
and [names it on the wire](../../../x-pack/platform/plugins/shared/cases/server/remote/client_operations_provider.ts#L17):

```ts
// In the 'use coordinator' module
bulkUpdate: (client, ...args) => client.cases.bulkUpdate(...args),

// In the provider map
bulkUpdate: 'caseBulkUpdate',
```

The [shared provider](../../core/packages/remote/common/src/coordinator_directives.ts)
builds both ends of the call. Cases still owns client resolution for each
execution. The directive marks a contract for validation; it doesn't turn
arbitrary imports into remote calls.

## 3. What would make the DX better?

Most of the savings above come from sharing a factory and a registry.
**We haven't shown that those savings require a compiler.** In fact, the new
registration trades a typed reference for a module path and an export string.
That's harder to rename and easier to mistype.

Here's the next experiment, **not implemented on this branch**:

1. **For a step author:** keep a normal typed registration. Workflows declares
   the worker boundary once at the extension point. Tooling derives the entry
   from the reference, including for steps with deferred setup.

   ```ts
   registerStep(setTitleStepDefinition);
   ```

2. **For a plugin owner:** expose one typed function in one place. Derive the
   proxy, binding and RPC name without a second map. Resolve the client using
   the current execution, not the identity that started the plugin.

   ```ts
   'use coordinator';

   export async function updateCase(input: UpdateCaseInput) {
     const client = await getScopedCasesClient();
     return client.cases.bulkUpdate(input);
   }
   ```

3. **For both:** if a handler imports something that can't run in a worker,
   show the import chain and the offending dependency at build time.

The test: can we support the two remaining exceptions and add a new client
operation without moving step-specific wiring into the framework? That's
where a compiler could earn its place over an ordinary shared registry.
