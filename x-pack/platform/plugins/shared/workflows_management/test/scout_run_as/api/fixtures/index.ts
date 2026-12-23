/*
 * Copyright Elasticsearch B.V. and/or licensed to Elasticsearch B.V. under one
 * or more contributor license agreements. Licensed under the Elastic License
 * 2.0; you may not use this file except in compliance with the Elastic License
 * 2.0.
 */

import { randomUUID } from 'node:crypto';
import type { ApiClientFixture } from '@kbn/scout';
import { apiTest as base } from '@kbn/scout';
import { expect } from '@kbn/scout/api';
import { NonTerminalExecutionStatuses } from '@kbn/workflows';
import type {
  CreateWorkflowCommand,
  UpdateWorkflowCommand,
  WorkflowDetailDto,
  WorkflowExecutionDto,
} from '@kbn/workflows';

export const RUN_TIMEOUT = 90_000;
export const MULTI_RUN_TIMEOUT = 120_000;
export const CONTINUATION_TIMEOUT = 150_000;
export const EXECUTION_TIMEOUT = 60_000;
export const SEARCH_TIMEOUT = 15_000;
export const workflowPath = 'api/workflows/workflow';
export const publicAccess = { access_mode: 'public' as const, entries: [] };
export const privateAccess = (user: Actor, role: 'editor' | 'executor' | 'viewer') => ({
  access_mode: 'private' as const,
  entries: [{ type: 'user' as const, id: user.uid, role }],
});

export const authenticationStep = `  - name: authenticate
    type: elasticsearch.request
    with:
      method: GET
      path: /_security/_authenticate?filter_path=username
`;

const readMarker = (index: string) => `  - name: read_marker
    type: elasticsearch.request
    with:
      method: GET
      path: /${index}/_doc/marker
`;

export const workflowYaml = (
  mode: 'owner' | 'initiator' | undefined,
  trigger = 'manual',
  steps = authenticationStep
): string => `name: Scout run as ${mode ?? 'legacy'}
enabled: true
${mode ? `settings:\n  run_as: ${mode}\n` : ''}triggers:
  - type: ${trigger}
steps:
${steps}`;

export interface Actor {
  headers: Record<string, string>;
  uid: string;
  username: string;
}

export const workflowRole = {
  elasticsearch: { cluster: [] },
  kibana: [
    {
      base: [],
      feature: { workflowsManagement: ['all'] },
      spaces: ['default'],
    },
  ],
};

const getUser = async (
  apiClient: ApiClientFixture,
  cookieHeader: Record<string, string>
): Promise<Actor> => {
  const headers = {
    ...cookieHeader,
    'kbn-xsrf': 'scout',
    'x-elastic-internal-origin': 'kibana',
    'elastic-api-version': '2023-10-31',
  };
  const profile = await apiClient.get('internal/security/user_profile', {
    headers,
  });
  expect(profile).toHaveStatusCode(200);
  const { uid, user } = profile.body;
  return { headers, uid, username: user.username };
};

export const readWorkflow = async (
  apiClient: ApiClientFixture,
  id: string,
  user: Actor
): Promise<WorkflowDetailDto> => {
  const response = await apiClient.get(`${workflowPath}/${id}`, {
    headers: user.headers,
  });
  expect(response).toHaveStatusCode(200);
  return response.body;
};

const makeWorkflows = (apiClient: ApiClientFixture, creator: Actor) => {
  const created = new Map<string, Actor>();
  const track = (id: string, user: Actor) => {
    created.set(id, user);
  };
  const create = async (
    body: CreateWorkflowCommand,
    user = creator
  ): Promise<WorkflowDetailDto> => {
    const response = await apiClient.post(workflowPath, {
      headers: user.headers,
      body: { id: `scout-run-as-${randomUUID()}`, ...body },
    });
    expect(response, response.body.message).toHaveStatusCode(200);
    track(response.body.id, user);
    expect(response.body.valid, JSON.stringify(response.body.validationErrors)).toBe(true);
    return response.body;
  };

  const read = (id: string, user = creator) => readWorkflow(apiClient, id, user);

  const update = async (id: string, body: UpdateWorkflowCommand, user = creator) => {
    const response = await apiClient.put(`${workflowPath}/${id}`, {
      headers: user.headers,
      body,
    });
    expect(response, response.body.message).toHaveStatusCode(200);
    return read(id, user);
  };

  const start = async (id: string, user = creator): Promise<string> => {
    const response = await apiClient.post(`${workflowPath}/${id}/run`, {
      headers: user.headers,
      body: { inputs: {} },
    });
    expect(response, response.body.message).toHaveStatusCode(200);
    return response.body.workflowExecutionId;
  };

  const wait = async (
    id: string,
    status = 'completed',
    user = creator,
    outputStep = 'authenticate'
  ) => {
    const get = async (): Promise<WorkflowExecutionDto> => {
      const response = await apiClient.get(`api/workflows/executions/${id}?includeOutput=true`, {
        headers: user.headers,
      });
      expect(response).toHaveStatusCode(200);
      return response.body;
    };
    // Execution status and step outputs become searchable independently.
    await expect
      .poll(
        async () => {
          const execution = await get();
          if (execution.status === 'failed' && status !== 'failed') {
            throw new Error(JSON.stringify(execution.error));
          }
          if (status === 'completed' && execution.status === 'completed') {
            const step = execution.stepExecutions.find(({ stepId }) => stepId === outputStep);
            if (!step?.output) return 'waiting for step output';
          }
          if (
            status === 'waiting_for_input' &&
            !execution.stepExecutions.some((step) => step.stepId === 'approval' && step.id)
          ) {
            return 'waiting for approval step';
          }
          return execution.status;
        },
        { timeout: EXECUTION_TIMEOUT }
      )
      .toBe(status);
    return get();
  };

  const cleanup = async (failed: boolean) => {
    // Hard delete checks the search index, which can lag the real-time execution GET.
    const query = new URLSearchParams(NonTerminalExecutionStatuses.map((s) => ['statuses', s]));
    for (const [id, { headers }] of Array.from(created).reverse()) {
      const path = `${workflowPath}/${id}`;
      if (failed) {
        const active = await apiClient.get(`${path}/executions?${query}`, {
          headers,
        });
        if (active.body.total > 0) {
          const cancel = await apiClient.post(`${path}/executions/cancel`, {
            headers,
          });
          expect(cancel).toHaveStatusCode(200);
        }
      }
      await expect
        .poll(
          async () => {
            const list = await apiClient.get(`${path}/executions?${query}`, {
              headers,
            });
            expect(list).toHaveStatusCode(200);
            return list.body.total;
          },
          { timeout: SEARCH_TIMEOUT }
        )
        .toBe(0);
      const removed = await apiClient.delete(`${path}?force=true&acknowledgeAclLoss=true`, {
        headers,
      });
      expect(removed).toHaveStatusCode(200);
    }
  };
  return { create, track, read, update, start, wait, cleanup };
};

export type Workflows = ReturnType<typeof makeWorkflows>;

export const apiTest = base.extend<
  { workflows: Workflows; marker: { index: string; steps: string } },
  { creator: Actor; editor: Actor; admin: Actor; apiCaller: Actor }
>({
  marker: async ({ esClient }, use) => {
    const index = `scout-run-as-${randomUUID()}`;
    await esClient.index({ index, id: 'marker', document: { label: index } });
    try {
      await use({ index, steps: authenticationStep + readMarker(index) });
    } finally {
      await esClient.indices.delete({ index });
    }
  },
  creator: [
    async ({ apiClient, samlAuth }, use) => {
      const session = await samlAuth.asInteractiveUser('editor');
      await use(await getUser(apiClient, session.cookieHeader));
    },
    { scope: 'worker' },
  ],
  editor: [
    async ({ apiClient, samlAuth, creator }, use) => {
      const session = await samlAuth.asInteractiveUser(workflowRole);
      const editor = await getUser(apiClient, session.cookieHeader);
      expect(editor.username).not.toBe(creator.username);
      expect(editor.uid).not.toBe(creator.uid);
      await use(editor);
    },
    { scope: 'worker' },
  ],
  admin: [
    async ({ apiClient, samlAuth }, use) => {
      const session = await samlAuth.asInteractiveUser('admin');
      await use(await getUser(apiClient, session.cookieHeader));
    },
    { scope: 'worker' },
  ],
  apiCaller: [
    async ({ requestAuth, admin }, use) => {
      // Scout issues scoped keys for the admin profile. Do not include the session cookie.
      const { apiKeyHeader } = await requestAuth.getApiKeyForCustomRole(workflowRole);
      await use({
        ...admin,
        headers: {
          ...apiKeyHeader,
          'kbn-xsrf': 'scout',
          'elastic-api-version': '2023-10-31',
        },
      });
    },
    { scope: 'worker' },
  ],
  workflows: async ({ apiClient, creator }, use, testInfo) => {
    const workflows = makeWorkflows(apiClient, creator);
    await use(workflows);
    await workflows.cleanup(testInfo.status !== testInfo.expectedStatus);
  },
});
