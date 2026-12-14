/*
 * Copyright Elasticsearch B.V. and/or licensed to Elasticsearch B.V. under one
 * or more contributor license agreements. Licensed under the Elastic License
 * 2.0; you may not use this file except in compliance with the Elastic License
 * 2.0.
 */

import { SavedObjectsErrorHelpers } from '@kbn/core/server';
import type {
  ConcreteTaskInstance,
  ExecutionCredentialStoreContract,
  TaskManagerStartContract,
} from '@kbn/task-manager-plugin/server';
import type {
  ScheduleOptions,
  TaskInstanceWithDeprecatedFields,
} from '@kbn/task-manager-plugin/server/task';
import { createPartialMock } from './create_partial_mock';

type TaskManagerStartMock = Omit<jest.Mocked<TaskManagerStartContract>, 'credentials'> & {
  credentials: jest.Mocked<ExecutionCredentialStoreContract>;
};

export class TaskManagerMock implements Partial<TaskManagerStartContract> {
  public static create(): TaskManagerStartMock {
    return createPartialMock<TaskManagerStartMock>({
      schedule: jest.fn().mockImplementation(this.schedule),
      removeIfExists: jest.fn().mockResolvedValue(undefined),
      get: jest
        .fn()
        .mockRejectedValue(SavedObjectsErrorHelpers.createGenericNotFoundError('task', 'missing')),
      credentials: {
        create: jest.fn().mockResolvedValue(undefined),
        replace: jest.fn().mockResolvedValue(undefined),
        removeIfExists: jest.fn().mockResolvedValue(undefined),
        getFakeRequest: jest.fn(),
      },
    });
  }

  private static async schedule(
    taskInstance: TaskInstanceWithDeprecatedFields,
    options?: ScheduleOptions | undefined
  ): Promise<ConcreteTaskInstance> {
    const taskId = taskInstance.id ?? 'fake_task_id';

    return {
      id: taskId,
      taskType: taskInstance.taskType,
      params: taskInstance.params,
      state: taskInstance.state,
      attempts: 0,
      runAt: taskInstance.runAt ?? new Date(),
      scheduledAt: new Date(),
      startedAt: null,
    } as ConcreteTaskInstance;
  }
}
