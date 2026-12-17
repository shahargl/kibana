# Compiler-driven Workflows PoC

The original `@remotable` runtime still owns placement, leases and transport.
There is no generation step before starting development Kibana.

1. Workflows declares `'use worker'` on `defineWorkerSteps`. A plugin lists
   each ordinary step once with its ID, module, factory export and optional
   feature flag. Local registration uses the same descriptor as the remote
   manifest. Only entries reachable from that manifest are bundled. Unused
   calls are ignored. Cases and Alerting exercise this convention.
2. The plugin supplies one adapter for turning factories into runnable steps.
   The static reader checks named exports without evaluating plugin code.
   Discovery is not activation: a disabled feature must still be rejected
   when executing the step. Special registrations can keep legacy wrappers.
3. Cases exposes explicitly allowed scoped methods via `'use coordinator'`
   in `server/remote/client_operations_source.ts`. Its sibling `_provider.ts`
   maps method names to stable RPC names. Both sides derive their types and
   implementation from this contract; only the coordinator loads handlers.
   This is a constrained provider API, not an arbitrary import transform.

## Migration cost

The baseline at `dc977843cc76` had 41 files under `cases/server/remote`,
including 33 step wrappers, shared client bindings and tests. That was not
41 files per step. The registry replaces 31 wrappers (689 physical lines
including headers) and the corresponding manifest blocks. The custom
`addAttachments` and `createCaseFromTemplate` registrations remain. These
are gross deletions, not net savings after framework and registry changes.

For an ordinary step that uses an existing operation, the previous
`cases.setTitle` pattern needed a normal factory registration, a separate
22-line worker class and a six-line contribution in `remote/index.ts`.
Now only the ordinary definition and the shared registry entry are needed.
The entry names the module and factory via `require.resolve` and an export
string, so trade type-safe static imports for build-time validation. No
step-specific class, token, manifest edit or generator command is required.

The first step in a new plugin is more work: expose a scoped provider, bind
it at startup and supply a factory adapter. For a new operation on an existing
provider, add its handler and stable wire name. Test and fixture updates are
separate from these infrastructure counts.

Inspect the declarations without running a full bundle build:

```sh
node -r @kbn/setup-node-env src/dev/remote_bundles/cli.ts --check
```

To exercise a freshly bundled worker with two concurrent fixture scopes:

```sh
node -r @kbn/setup-node-env src/dev/remote_bundles/cli.ts workflows .scratch/directives/workflows
node -r @kbn/setup-node-env src/dev/remote_bundles/probe_directives.ts .scratch/directives/workflows cases.markReviewed
```

This probe runs an actual worker and RPC transport with a fixture client. It
does not measure scheduling, persistence, or real user attribution. Removing
the `cases.markReviewed` descriptor removes the entry from both registries
on reload. No generated files need to be removed. Rebuild any packaged
bundle before retesting. The original control is `dc977843cc76`.

## Compare Workflows on running Kibana stacks

Use disposable development stacks only. Provision two distinct spaces on each
with Workflows and Cases enabled. The caller needs permission to create, run,
inspect, cancel and permanently delete workflows and to create/read/delete
Cases (owner `cases`) in both spaces. Use equivalent permissions across stacks.
By default this checks two spaces with one caller. To verify audit attribution
set `KBN_GENERATED_SECOND_AUTHORIZATION` for the second space and
`KBN_GENERATED_EXPECTED_ACTORS` to the two expected usernames in space order,
separated by a comma. This requires permission to read Cases user actions.
The harness checks the actor and workflow run ID of each title update.

Run from a bootstrapped checkout root using `.nvmrc` Node. No direct
Elasticsearch access is needed by the client. Supply the **complete** Authorization
header value through a secret manager as `KBN_AUTHORIZATION` or separately as
`KBN_LOCAL_AUTHORIZATION`, `KBN_HANDWRITTEN_AUTHORIZATION` and
`KBN_GENERATED_AUTHORIZATION`. Prefer separate values for separate stacks.
Do not put credentials in URLs or arguments. HTTP is limited to loopback;
use HTTPS and trusted certificates elsewhere. URLs may include a base path.

```sh
export KBN_LOCAL_URL=http://127.0.0.1:5601
export KBN_HANDWRITTEN_URL=http://127.0.0.1:5602
export KBN_GENERATED_URL=http://127.0.0.1:5603
node scripts/compare_remote_workflows.js --spaces default,bench-b --rounds 3 > comparison.json
```

Profiles run sequentially. To reuse a port across restarts, select one
`--profiles local`, `--profiles handwritten` or `--profiles generated` per run
and keep each JSON file. Record source revision, bundle identity, stack
configuration, host and pool sizes separately. The names are **operator labels**,
not inferred implementations. Use the same load, hardware and warmup policy;
run a separate unmeasured round to warm each stack if appropriate. All requested
rounds, including the first, count. Rotate order across repetitions.

Each round creates four enabled manual definitions with unique markers and
submits 13 executions via `POST /s/{space}/api/workflows/workflow/{id}/run`
with `{ "inputs": {} }`. No scheduling override, test endpoint or direct
executor calls. The server chooses normal scheduling, which may include Task
Manager `scheduleNow` (`direct`) instead of `schedule` (`task_manager`).

- `baseline`: `data.set` and check its output in the first space.
- `wait10`: submit ten executions of one definition together, each waiting
  2s (below the engine's parking threshold), then check a final marker. This
  measures offered concurrency, not proof that all ten slept simultaneously.
- `cases`: submit `cases.createCase` followed by `cases.setTitle` in each space.
  Read each created ID via Cases, check owner and the renamed title, then require a 404 for that ID
  in the opposite space before cleanup. A 403 does not count as success.

`submitMs` measures the run POST. `completionMs` starts before that POST and
ends on the first observed completed status (250ms polling, including API and
queue latency). Step outputs may arrive later. `batchMs` includes verification
and drain, excluding definition creation and deletion. Summary p50/p95 are
nearest-rank completion times of verified samples only. Inspect expected counts,
errors and raw samples; small runs are smoke tests, not reliable tail estimates.
`--timeout-ms` defaults to 120000 per submission plus polling; separate setup,
Case requests and cleanup have 30s request limits.

## Placement evidence

Start each server with its own `KBN_REMOTE_TIMING_LOG` absolute JSONL path.
Make each stack's coordinator and worker events available together to the CLI
at the matching path below. Use one host/PID namespace per stack for meaningful
PID comparisons. Apply instrumentation consistently; it adds synchronous I/O.

```sh
export KBN_LOCAL_TIMING_LOG=/tmp/local.jsonl
export KBN_HANDWRITTEN_TIMING_LOG=/tmp/handwritten.jsonl
export KBN_GENERATED_TIMING_LOG=/tmp/generated.jsonl
node scripts/compare_remote_workflows.js --spaces default,bench-b --require-evidence > measured.json
node scripts/compare_remote_workflows.js --spaces default,bench-b --profiles generated --fourth-step --rounds 1 --require-evidence
node scripts/compare_remote_workflows.js --spaces default,bench-b --profiles generated --rounds 2 --require-evidence --dispatch task_manager --cpu
```

The fourth-step run only creates and updates two Cases. It substitutes
`cases.markReviewed` for `cases.setTitle`, verifies the `[reviewed]` prefix
in persisted data and, with `--require-evidence`, rejects same-thread or
missing handler evidence. For remote execution set
`workflowsExecutionEngine.remoteExecution.enabled=true` and supply the pinned
PoC's `KBN_RUNNER_ES_NODE` and `KBN_RUNNER_INTERNAL_HEADERS` to Kibana using
the isolated test stack's internal client configuration. Do not reuse a
workflow caller's identity for the internal client.

For matched scheduling set `workflowsExecutionEngine.remoteExecution.directDispatch=false`
on both remote stacks. `--dispatch task_manager` requires scheduling evidence
for every submission. `leaseQueueMs` measures request to acquisition and
`leaseHeldMs` acquisition to release, not CPU usage. Absent events remain
unreported, not zero. `--cpu` adds four 1,500-item `data.map` operations,
validates the last output, and records sequential workflow GET latencies
while the run is outstanding. These include HTTP, authorization and storage
time and are not a direct measurement of event-loop lag.

The CLI joins timing events by execution ID. It reports `task_scheduling`
dispatch, first `claimed` vs first `step_start` PID/thread, observed remote
`received`, and scheduling/claim/step intervals. These locate the engine's
first step. `titleHandler` separately identifies the PID/thread of the
`cases.setTitle` handler when the runtime records `cases_native_handler`.
No matching events means unknown placement/dispatch; absence of a receipt
does not prove local execution. `--require-evidence` fails on missing placement
or dispatch; it does not impose a placement based on a profile name.

Any setup, execution, verification, cleanup or configured log read error
produces a nonzero exit. Check JSON even on failure. The client attempts
cancellation of unfinished known executions, deletes only Cases it read back
with the expected marker and owner, and hard-deletes its created definitions.
Interruptions, missing IDs or late writes may leave `compare-` resources;
inspect both spaces after failures. Server responses and request headers are
not dumped.

Mock HTTP tests (no stack required):

```sh
node --test src/dev/remote_bundles/compare/benchmark.spec.ts
```

## Single-registry smoke test (2026-12-17)

At `dc977843cc76`, run local, then the modified registry, then the unmodified
worker with the same Task Manager dispatch (`--dispatch task_manager --cpu
--rounds 2 --require-evidence`). Each verified 28/28 executions. The local
result is a rerun after cold setup timeouts. Host load varied substantially.

- Ten concurrent two-second waits per round: local 11.42 / 11.05 seconds,
  handwritten 42.47 / 40.60, single registry 47.04 / 43.94.
- For those 20 waits, median queue time was 16.06 seconds handwritten and
  17.03 seconds with the registry. Median lease duration was 4.04 and 4.30
  seconds respectively. The registration change does not solve serialization.
- The extra `cases.markReviewed` run verified two worker writes, persisted
  results, opposite-space 404s, and audit actor and workflow run IDs. Both
  spaces used the same user. Distinct live identities remain unverified.

The lifecycle tests exercise cooperative scope cancellation and recovery
after discarding a stalled worker. Aborting the acquisition signal alone
does not cancel a running handler. The surviving neighbor uses a separate
graph; these tests do not establish isolation within a shared worker.

For the separate task-bundle branch, use `--profiles task_process` with
`KBN_TASK_PROCESS_URL` and `KBN_TASK_PROCESS_AUTHORIZATION`. It lacks the
remote timing events; verify placement separately before comparing results.
At `e015a8765ead`, the `workflow_run` bundle passed 28/28 checks. Task
Manager logged child process starts for `workflow:run`, not individual
execution IDs. The wait batches took 7.15 / 8.90 seconds. This was Kibana
9.6 with fresh data, a different pool and different host load, not a
controlled comparison against Kibana 9.7. The packaged registry probe
separately verified both fixture writes on thread 1.

## Earlier generated-file prototype (2026-12-16)

Node 24.22.1, Elasticsearch 9.7.0 snapshot, one API-only Kibana at a time,
two spaces, one caller. Same pinned revision with remoting disabled, then
handwritten vs generated wiring with remoting enabled. Actual run order:
generated, handwritten, local. No concurrent-lease override.

All three verified 13/13 executions. Batch wall times in seconds, ordered
local / handwritten / generated:

- Single `data.set`: 1.40 / 1.27 / 1.93.
- Ten concurrent submissions waiting two seconds each: 5.27 / 39.52 / 39.30.
- Two create + rename sequences including readback: 3.79 / 5.81 / 6.87.

The local result is the clean rerun after an earlier definition cleanup
failure. Local dispatch recorded `task_manager`, both remote profiles
recorded `direct` via Task Manager. These are end-to-end smoke timings, not
a controlled compiler overhead estimate. One round is insufficient for a
performance threshold. Both remote profiles still serialize work.

The separate `cases.markReviewed` run verified both renamed cases in their
own space, 404 in the opposite space, and handler execution on worker thread
1 rather than coordinator thread 0. This is not proof of two-user audit
attribution. The packaged worker probe used fixture clients; the live API
checks used development workers.
