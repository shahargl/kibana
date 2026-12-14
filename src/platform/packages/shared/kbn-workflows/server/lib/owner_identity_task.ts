/*
 * Copyright Elasticsearch B.V. and/or licensed to Elasticsearch B.V. under one
 * or more contributor license agreements. Licensed under the "Elastic License
 * 2.0", the "GNU Affero General Public License v3.0 only", and the "Server Side
 * Public License v 1"; you may not use this file except in compliance with, at
 * your election, the "Elastic License 2.0", the "GNU Affero General Public
 * License v3.0 only", or the "Server Side Public License, v 1".
 */

import type { RunAsOwner } from '../../common/run_as_permissions';

export const OWNER_IDENTITY_TASK_TYPE = 'workflow:owner-identity';

export type OwnerIdentityTaskParams = Readonly<{
  workflowUid: string;
  activationId: string;
  spaceId: string;
  owner: RunAsOwner & { profile_uid: string };
}>;

export const getOwnerIdentityTaskId = ({
  workflowUid,
  activationId,
}: Pick<OwnerIdentityTaskParams, 'workflowUid' | 'activationId'>): string =>
  `workflow:${workflowUid}:owner-identity:${activationId}`;

/** Build the same expectation for storage and retrieval, without copying any extra fields. */
export const getOwnerIdentityTaskParams = (
  {
    workflowUid,
    run_as_activation_id: activationId,
    run_as_owner: owner,
  }: {
    workflowUid?: string;
    run_as_activation_id?: string;
    run_as_owner?: RunAsOwner;
  },
  spaceId: string
): OwnerIdentityTaskParams | undefined => {
  if (
    !workflowUid ||
    !activationId ||
    !spaceId ||
    !owner?.profile_uid ||
    !owner.username ||
    !owner.realm
  ) {
    return undefined;
  }
  return {
    workflowUid,
    activationId,
    spaceId,
    owner: {
      profile_uid: owner.profile_uid,
      username: owner.username,
      realm: owner.realm,
    },
  };
};
