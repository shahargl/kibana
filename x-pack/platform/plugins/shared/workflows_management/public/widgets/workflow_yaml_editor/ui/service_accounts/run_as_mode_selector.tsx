/*
 * Copyright Elasticsearch B.V. and/or licensed to Elasticsearch B.V. under one
 * or more contributor license agreements. Licensed under the Elastic License
 * 2.0; you may not use this file except in compliance with the Elastic License
 * 2.0.
 */

import { EuiButtonGroup, EuiSpacer, EuiText, EuiTitle } from '@elastic/eui';
import React from 'react';
import { i18n } from '@kbn/i18n';
import type { RunAsPermissions, WorkflowDetailDto } from '@kbn/workflows';
import { noInitiatorMessage } from '../../../../entities/workflows/store/workflow_detail/utils/run_as_access';

export type RunAsPickerMode = keyof RunAsPermissions;

export const runAsLabels = {
  owner: i18n.translate('workflows.editor.runAs.ownerLabel', { defaultMessage: 'Owner' }),
  initiator: i18n.translate('workflows.editor.runAs.initiatorLabel', {
    defaultMessage: 'Initiator',
  }),
  service_account: i18n.translate('workflows.editor.runAs.serviceAccountLabel', {
    defaultMessage: 'Service account',
  }),
};

export const getOwnerName = (workflow?: WorkflowDetailDto): string =>
  workflow
    ? (workflow.run_as_owner?.username ??
      i18n.translate('workflows.editor.runAs.unknownOwner', { defaultMessage: 'Unknown owner' }))
    : i18n.translate('workflows.editor.runAs.you', { defaultMessage: 'You' });

const getReason = (
  permission: RunAsPermissions[RunAsPickerMode] | undefined,
  ownerName: string
): string | undefined => {
  if (permission?.allowed) return;
  switch (permission?.reason) {
    case 'not_owner':
      return i18n.translate('workflows.editor.runAs.ownerOnly', {
        defaultMessage: 'Only {name} can choose Owner or Initiator.',
        values: { name: ownerName },
      });
    case 'owner_has_no_profile':
      return i18n.translate('workflows.editor.runAs.noOwnerProfile', {
        defaultMessage: 'A verified workflow owner profile is required.',
      });
    case 'has_schedule':
    case 'has_event_trigger':
    case 'has_alert_action':
      return noInitiatorMessage;
    case 'needs_bind_permission':
      return i18n.translate('workflows.editor.runAs.needsBindPermission', {
        defaultMessage: 'Choosing a service account needs the manage_security privilege.',
      });
    default:
      return i18n.translate('workflows.editor.runAs.unavailable', {
        defaultMessage: 'This option is not available for this workflow.',
      });
  }
};

const choices = [
  { id: 'owner', 'data-test-subj': 'runAsModeOwner' },
  { id: 'initiator', 'data-test-subj': 'runAsModeInitiator' },
  { id: 'service_account', 'data-test-subj': 'runAsModeServiceAccount' },
] as const;

export const RunAsModeSelector = ({
  mode,
  ownerName,
  permissions,
  onChange,
}: {
  mode?: RunAsPickerMode;
  ownerName: string;
  permissions?: RunAsPermissions;
  onChange: (mode: RunAsPickerMode) => void;
}): React.ReactElement => (
  <div data-test-subj="runAsModeSelector">
    <EuiTitle size="xxxs">
      <h3>{i18n.translate('workflows.editor.runAs.title', { defaultMessage: 'Run as' })}</h3>
    </EuiTitle>
    <EuiSpacer size="xs" />
    <EuiButtonGroup
      legend={i18n.translate('workflows.editor.runAs.legend', {
        defaultMessage: 'Whose permissions the workflow runs with',
      })}
      buttonSize="compressed"
      isFullWidth
      idSelected={mode ?? ''}
      onChange={(id) => {
        const choice = choices.find((item) => item.id === id);
        if (choice && permissions?.[choice.id].allowed && choice.id !== mode) onChange(choice.id);
      }}
      options={choices.map((choice) => ({
        ...choice,
        label: runAsLabels[choice.id],
        isDisabled: !permissions?.[choice.id].allowed,
        toolTipContent: getReason(permissions?.[choice.id], ownerName),
      }))}
    />
    <EuiSpacer size="xs" />
    <EuiText size="xs" color="subdued" data-test-subj="runAsModeDescription">
      {mode === 'owner' &&
        i18n.translate('workflows.editor.runAs.ownerDescription', {
          defaultMessage: 'Runs as the workflow owner ({name}), no matter who starts it.',
          values: { name: ownerName },
        })}
      {mode === 'initiator' &&
        i18n.translate('workflows.editor.runAs.initiatorDescription', {
          defaultMessage: 'Runs with the permissions of whoever starts each run.',
        })}
      {mode === 'service_account' &&
        i18n.translate('workflows.editor.runAs.serviceAccountDescription', {
          defaultMessage: 'Runs with the roles of the selected service account.',
        })}
      {!mode &&
        i18n.translate('workflows.editor.runAs.notSetDescription', {
          defaultMessage: 'Not set. Choose whose permissions this workflow runs with.',
        })}
    </EuiText>
  </div>
);
