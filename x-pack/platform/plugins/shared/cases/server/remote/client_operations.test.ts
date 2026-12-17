/*
 * Copyright Elasticsearch B.V. and/or licensed to Elasticsearch B.V. under one
 * or more contributor license agreements. Licensed under the Elastic License
 * 2.0; you may not use this file except in compliance with the Elastic License
 * 2.0.
 */

import { MessageChannel } from 'node:worker_threads';
import { expose, openPortSession } from '@kbn/core-remote-common';
import { ExecutionError } from '@kbn/workflows-runtime';
import { httpServerMock } from '@kbn/core/server/mocks';
import type { KibanaRequest } from '@kbn/core/server';
import { createCasesClientMock } from '../client/mocks';
import { CaseSchema } from '../../common/types/domain/case/v1';
import { createCaseResponseFixture } from '../../common/fixtures/create_case';
import { CasesClientOperations } from './client_operations';
import { casesProvider } from './client_operations_provider';
import type { CasesClientOperationsApi } from './client_operations_tokens';
import { createWorkflowCasesClient } from './create_workflow_client';

const runState = {
  workflowRunId: 'trusted-run',
  workflowId: 'trusted-workflow',
  workflowName: 'Persisted workflow',
  spaceId: 'trusted-space',
  admittedChildren: new Set<string>(),
};
const expectedSource = {
  type: 'workflow',
  id: 'trusted-workflow',
  name: 'Persisted workflow',
  run_id: 'trusted-run',
};

const setup = () => {
  const request = httpServerMock.createKibanaRequest();
  const controller = new AbortController();
  const client = createCasesClientMock();
  const getClient = jest.fn(async () => client);
  const scopes = {
    get: jest.fn().mockImplementation((scopeId: string) => {
      if (scopeId !== 'run') throw new Error('Foreign scope');
      return request;
    }),
    getRunState: jest.fn().mockReturnValue(runState),
    getRunDefinitionFacts: jest.fn(),
    resolveStepType: jest.fn(),
    resolveStepOutputLimit: jest.fn(),
    admitChild: jest.fn(),
    getAbortSignal: (scopeId: string) => {
      if (scopeId !== 'run') throw new Error('Foreign scope');
      return controller.signal;
    },
  };
  const api = new CasesClientOperations(scopes, getClient, true, () => false);
  return { api, client, request, controller, getClient, scopes };
};

it('binds get and find to the original request-scoped Cases client', async () => {
  const { api, client, request, getClient } = setup();
  const response = CaseSchema.parse({
    ...createCaseResponseFixture,
    comments: [],
    assignees: [],
    category: null,
    customFields: [],
  });
  client.cases.get.mockResolvedValue(response);
  await expect(api.caseGet('run', [{ id: 'case', includeComments: false }])).resolves.toEqual(
    response
  );
  expect(getClient).toHaveBeenCalledWith(request, { actionSource: expectedSource });
  expect(client.cases.get).toHaveBeenCalledWith({ id: 'case', includeComments: false });
  await api.caseFind('run', [{ owner: ['cases'], search: 'original' }]);
  expect(client.cases.find).toHaveBeenCalledWith({ owner: ['cases'], search: 'original' });
  expect('invoke' in api).toBe(false);
});

it('isolates concurrent writes for two users and spaces and reacquires clients over RPC', async () => {
  const { scopes, controller } = setup();
  const alice = httpServerMock.createKibanaRequest({ path: '/s/blue/api/cases' });
  const bob = httpServerMock.createKibanaRequest({ path: '/s/red/api/cases' });
  const blue = createCasesClientMock();
  const red = createCasesClientMock();
  blue.cases.bulkUpdate.mockResolvedValue([]);
  red.cases.bulkUpdate.mockRejectedValue(new Error('Bob cannot update this case'));
  blue.cases.getTags.mockResolvedValue(['blue-tag']);
  const getClient = jest.fn(async (request: KibanaRequest) => {
    if (request === alice) return blue;
    if (request === bob) return red;
    throw new Error('Unexpected request');
  });
  scopes.get.mockImplementation((id: string) => (id === 'blue' ? alice : bob));
  scopes.getRunState.mockImplementation((id: string) => ({
    ...runState,
    spaceId: id,
    workflowId: `${id}-workflow`,
    workflowRunId: `${id}-run`,
    workflowName: `${id} workflow`,
  }));
  const api = new CasesClientOperations(
    { ...scopes, getAbortSignal: () => controller.signal },
    getClient,
    true,
    () => false
  );
  const { port1, port2 } = new MessageChannel();
  try {
    const remote = openPortSession<CasesClientOperationsApi>(port1);
    openPortSession(port2, expose(api));
    const first = createWorkflowCasesClient(remote, 'blue');
    const second = createWorkflowCasesClient(remote, 'red');
    const patch = (title: string) => ({ cases: [{ id: 'same-id', version: 'v1', title }] });
    await Promise.all([
      expect(first.cases.bulkUpdate(patch('Alice'))).resolves.toEqual([]),
      expect(second.cases.bulkUpdate(patch('Bob'))).rejects.toThrow('Bob cannot update'),
    ]);
    await expect(first.cases.getTags({ owner: ['cases'] })).resolves.toEqual(['blue-tag']);
    expect(blue.cases.bulkUpdate.mock.calls).toEqual([[patch('Alice')]]);
    expect(red.cases.bulkUpdate.mock.calls).toEqual([[patch('Bob')]]);
    expect(red.cases.getTags).not.toHaveBeenCalled();
    expect(getClient).toHaveBeenCalledTimes(3);
    for (const [id, request] of [
      ['blue', alice],
      ['red', bob],
    ] as const) {
      expect(getClient).toHaveBeenCalledWith(request, {
        actionSource: {
          type: 'workflow',
          id: `${id}-workflow`,
          name: `${id} workflow`,
          run_id: `${id}-run`,
        },
      });
    }
  } finally {
    port1.close();
    port2.close();
  }
});

it('rejects the write result if the scope closed during bulkUpdate', async () => {
  const { api, client, controller } = setup();
  client.cases.bulkUpdate.mockImplementationOnce(async () => {
    controller.abort();
    return [];
  });
  const facade = createWorkflowCasesClient(api, 'run');
  await expect(facade.cases.bulkUpdate({ cases: [] })).rejects.toMatchObject({
    name: 'AbortError',
  });
  expect(client.cases.bulkUpdate).toHaveBeenCalledTimes(1);
});

it('shares the same named capability with a tag picker outside the workflow facade', async () => {
  const { api, client, getClient } = setup();
  client.cases.getTags.mockResolvedValue(['triage']);
  const picker = casesProvider.client(api, 'run');
  const workflow = createWorkflowCasesClient(api, 'run');
  await expect(picker.cases.getTags({ owner: ['cases'] })).resolves.toEqual(['triage']);
  await expect(workflow.cases.getTags({ owner: ['cases'] })).resolves.toEqual(['triage']);
  expect(getClient).toHaveBeenCalledTimes(2);
  expect(picker).not.toHaveProperty('assertConditionalStep');
  expect(picker.cases).not.toHaveProperty('invoke');
});

it('preserves original Cases authorization errors and refuses foreign or closed scopes', async () => {
  const { api, client, controller, getClient } = setup();
  const denied = new Error('Original Cases authorization denied');
  client.cases.get.mockRejectedValueOnce(denied);
  await expect(api.caseGet('run', [{ id: 'case' }])).rejects.toMatchObject({
    name: denied.name,
    message: denied.message,
  });
  await expect(api.caseGet('foreign', [{ id: 'case' }])).rejects.toThrow('Foreign scope');
  controller.abort();
  await expect(api.caseGet('run', [{ id: 'case' }])).rejects.toThrow();
  expect(getClient).toHaveBeenCalledTimes(1);
});

it('refuses business calls if the scope closed while acquiring the client', async () => {
  const { api, client, controller, getClient } = setup();
  getClient.mockImplementationOnce(async () => {
    controller.abort();
    return client;
  });
  await expect(api.caseGet('run', [{ id: 'case' }])).rejects.toThrow();
  expect(client.cases.get).not.toHaveBeenCalled();
});

it('keeps template feature configuration coordinator-owned and scoped', async () => {
  const { api, controller } = setup();
  await expect(api.templatesEnabled('run')).resolves.toBe(true);
  controller.abort();
  await expect(api.templatesEnabled('run')).rejects.toThrow();
});

it('preserves feature-gated workflow registration before any business call', async () => {
  const { api, getClient } = setup();
  await expect(
    api.assertConditionalStep('run', 'cases.setExtendedFields')
  ).resolves.toBeUndefined();
  await expect(api.assertConditionalStep('run', 'cases.addAttachments')).rejects.toThrow(
    'not registered'
  );
  expect(getClient).not.toHaveBeenCalled();
});

it('does not expose a generic client callback over RPC', () => {
  const { api } = setup();
  const methods = Object.getOwnPropertyNames(Object.getPrototypeOf(expose(api)));
  expect(methods).toContain('caseCreate');
  expect(methods).toContain('caseFind');
  expect(methods).not.toContain('call');
});

it.each(['CaseError', 'TypeError'])('preserves %s through actual serialized RPC', async (name) => {
  const { api, client } = setup();
  const denied =
    name === 'TypeError' ? new TypeError('Original failure') : new Error('Original failure');
  denied.name = name;
  client.cases.get.mockRejectedValue(denied);
  const { port1, port2 } = new MessageChannel();
  try {
    const remote = openPortSession<CasesClientOperationsApi>(port1);
    openPortSession(port2, expose(api));
    const facade = createWorkflowCasesClient(remote, 'run');
    await expect(facade.cases.get({ id: 'case' })).rejects.toMatchObject({
      name,
      message: 'Original failure',
    });
    try {
      await facade.cases.get({ id: 'case' });
    } catch (error) {
      if (!(error instanceof Error)) throw error;
      expect(ExecutionError.fromError(error).toSerializableObject()).toMatchObject({ type: name });
      if (name === 'TypeError') expect(error).toBeInstanceOf(TypeError);
    }
  } finally {
    port1.close();
    port2.close();
  }
});

it('does not export private service metadata or authorization headers on errors', async () => {
  const { api, client } = setup();
  const original = Object.assign(new TypeError('Original validation failure'), {
    meta: { request: { headers: { authorization: 'fake-private-authorization' } } },
  });
  client.cases.get.mockRejectedValue(original);
  const { port1, port2 } = new MessageChannel();
  try {
    const remote = openPortSession<CasesClientOperationsApi>(port1);
    openPortSession(port2, expose(api));
    const facade = createWorkflowCasesClient(remote, 'run');
    try {
      await facade.cases.get({ id: 'case' });
      throw new Error('Expected original failure');
    } catch (error) {
      expect(error).toBeInstanceOf(TypeError);
      expect(error).toMatchObject({ name: 'TypeError', message: 'Original validation failure' });
      expect(JSON.stringify(error)).not.toMatch(/authorization|fake-private|headers|request/);
    }
    expect(original.meta.request.headers.authorization).toBe('fake-private-authorization');
  } finally {
    port1.close();
    port2.close();
  }
});

it('ignores a forged serialized ActionSource and derives provenance entirely from the coordinator sidecar', async () => {
  const { api, getClient, request, scopes } = setup();
  const { port1, port2 } = new MessageChannel();
  try {
    const remote = openPortSession<CasesClientOperationsApi>(port1);
    openPortSession(port2, expose(api));
    await Reflect.apply(remote.caseFind, remote, [
      'run',
      [{ owner: ['cases'] }],
      {
        type: 'agent',
        id: 'forged-workflow',
        name: 'Forged',
        run_id: 'forged-run',
      },
    ]);
    expect(scopes.getRunState).toHaveBeenCalledWith('run');
    expect(getClient).toHaveBeenCalledWith(request, { actionSource: expectedSource });
    expect(JSON.stringify(getClient.mock.calls)).not.toContain('forged');
  } finally {
    port1.close();
    port2.close();
  }
});

it('refuses a missing coordinator sidecar before acquiring a Cases client', async () => {
  const { api, getClient, scopes } = setup();
  scopes.getRunState.mockImplementation(() => {
    throw new Error('Unknown remote run scope');
  });
  await expect(api.caseFind('run', [{}])).rejects.toThrow('Unknown remote run scope');
  expect(getClient).not.toHaveBeenCalled();
});
