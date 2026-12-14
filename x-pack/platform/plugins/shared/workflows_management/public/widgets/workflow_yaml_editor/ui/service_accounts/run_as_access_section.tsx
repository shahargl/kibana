/*
 * Copyright Elasticsearch B.V. and/or licensed to Elasticsearch B.V. under one
 * or more contributor license agreements. Licensed under the Elastic License
 * 2.0; you may not use this file except in compliance with the Elastic License
 * 2.0.
 */

import { EuiButtonGroup, EuiSpacer, EuiText, EuiTitle } from '@elastic/eui';
import React, { useEffect, useState } from 'react';
import { AccessControlForm } from '@kbn/entity-access-control-ui';
import { i18n } from '@kbn/i18n';
import { useDebouncedValue } from '@kbn/react-hooks';
import { useQuery } from '@kbn/react-query';
import { KbnDangerCallout, KbnInfoCallout, KbnWarningCallout } from '@kbn/ui-callout';
import type { UserProfileWithAvatar } from '@kbn/user-profile-components';
import type { WorkflowDetailDto } from '@kbn/workflows';
import { getOwnerName } from './run_as_mode_selector';
import {
  canManageAccess,
  type WorkflowAccessInput,
} from '../../../../entities/workflows/store/workflow_detail/utils/run_as_access';
import { useKibana } from '../../../../hooks/use_kibana';

const roles = [
  {
    value: 'viewer',
    text: i18n.translate('workflows.access.viewerLabel', { defaultMessage: 'Viewer' }),
  },
  {
    value: 'executor',
    text: i18n.translate('workflows.access.executorLabel', { defaultMessage: 'Executor' }),
  },
  {
    value: 'editor',
    text: i18n.translate('workflows.access.editorLabel', { defaultMessage: 'Editor' }),
  },
] as const;

interface AccessProps {
  workflow?: WorkflowDetailDto;
  ownerMode: boolean;
  value: WorkflowAccessInput;
  onChange: (next: WorkflowAccessInput) => void;
}

const ExistingWorkflowAccess = ({
  workflow,
  ownerMode,
  value,
  onChange,
}: AccessProps & { workflow: WorkflowDetailDto }) => {
  const { http, userProfile } = useKibana().services;
  const [search, setSearch] = useState('');
  const debouncedSearch = useDebouncedValue(search, 200);
  const [pickedProfiles, setPickedProfiles] = useState<UserProfileWithAvatar[]>([]);
  const { data: currentProfile, isError: profileError } = useQuery({
    queryKey: ['workflowAccessCurrentProfile'],
    queryFn: () => userProfile.getCurrent<UserProfileWithAvatar['data']>({ dataPath: 'avatar' }),
  });
  const { data: profiles = [], isError: profilesError } = useQuery({
    queryKey: ['workflowAccessProfiles', workflow.id, workflow.lastUpdatedAt],
    queryFn: () =>
      http.get<UserProfileWithAvatar[]>(
        `/internal/workflows/${encodeURIComponent(workflow.id)}/access_control/_profiles`
      ),
  });
  const {
    data: suggestedProfiles = [],
    isFetching,
    isError: searchError,
  } = useQuery({
    queryKey: ['workflowAccessSuggestions', workflow.id, debouncedSearch],
    enabled: value.access_mode === 'private',
    queryFn: () =>
      userProfile.suggest<UserProfileWithAvatar['data']>(
        `/internal/workflows/${encodeURIComponent(workflow.id)}/_suggest_user_profiles`,
        { name: debouncedSearch, size: 20, dataPath: 'avatar' }
      ),
  });
  useEffect(() => {
    if (!suggestedProfiles.length) return;
    setPickedProfiles((previous) => [
      ...previous.filter(({ uid }) => !suggestedProfiles.some((profile) => profile.uid === uid)),
      ...suggestedProfiles,
    ]);
  }, [suggestedProfiles]);

  const ownerId = ownerMode
    ? workflow.run_as_owner?.profile_uid
    : (workflow.owner_id ?? (value.access_mode === 'private' ? currentProfile?.uid : undefined));
  return (
    <>
      {(profileError || profilesError || searchError) && (
        <KbnDangerCallout
          announceOnMount
          size="s"
          title={i18n.translate('workflows.accessAndRunAs.loadUsersErrorMessage', {
            defaultMessage: 'Could not load users. Try again.',
          })}
        />
      )}
      <AccessControlForm
        value={value}
        onChange={onChange}
        ownerId={ownerId}
        currentUserId={currentProfile?.uid}
        canManage={Boolean(currentProfile)}
        profiles={
          currentProfile
            ? [...profiles, ...pickedProfiles, currentProfile]
            : [...profiles, ...pickedProfiles]
        }
        suggestedProfiles={suggestedProfiles}
        onSearch={setSearch}
        roles={roles}
        isSearching={isFetching}
        allowPublicEntries={false}
        privateDescription={i18n.translate('workflows.access.privateDescription', {
          defaultMessage:
            'Only the owner, selected users, and administrators can view this workflow. Administrators must add themselves to edit or run it.',
        })}
        publicDescription={i18n.translate('workflows.access.publicDescription', {
          defaultMessage:
            'Access is controlled by workflow permissions in this space. User-specific restrictions apply only when this workflow is private.',
        })}
      />
      {value.access_mode === 'private' && (
        <EuiText size="xs">
          {i18n.translate('workflows.access.rolesDescription', {
            defaultMessage:
              'Viewers can view. Executors can view and run. Editors can view, run, and edit. Feature privileges still apply.',
          })}
        </EuiText>
      )}
    </>
  );
};

export const RunAsAccessSection = (props: AccessProps): React.ReactElement => {
  const { workflow, ownerMode, value, onChange } = props;
  const isPublic = value.access_mode === 'public';
  const shared = isPublic || value.entries?.some(({ role }) => role !== 'viewer');
  return (
    <div data-test-subj="runAsAccessSection">
      <EuiTitle size="xxxs">
        <h3>
          {i18n.translate('workflows.editor.runAs.accessTitle', {
            defaultMessage: 'Who has access',
          })}
        </h3>
      </EuiTitle>
      <EuiSpacer size="s" />
      {!canManageAccess(workflow) ? (
        <EuiText size="xs" color="subdued">
          {i18n.translate('workflows.editor.runAs.accessHidden', {
            defaultMessage: 'Only users who can manage access can see and change who has access.',
          })}
        </EuiText>
      ) : (
        <>
          {ownerMode && (
            <>
              {shared ? (
                <KbnWarningCallout
                  announceOnMount
                  size="s"
                  title={i18n.translate('workflows.editor.runAs.delegationWarning', {
                    defaultMessage:
                      'Everyone with permission to run this workflow can run it as {name}. Editors can change the steps that run as {name}, including connectors.',
                    values: { name: getOwnerName(workflow) },
                  })}
                />
              ) : (
                <KbnInfoCallout
                  size="s"
                  title={i18n.translate('workflows.editor.runAs.privateDefault', {
                    defaultMessage:
                      'Owner mode uses the permissions of the owner ({name}). By default, only people you add can also edit or run this workflow.',
                    values: { name: getOwnerName(workflow) },
                  })}
                />
              )}
              <EuiSpacer size="s" />
            </>
          )}
          {workflow ? (
            <ExistingWorkflowAccess {...props} workflow={workflow} />
          ) : (
            <>
              <EuiButtonGroup
                legend={i18n.translate('workflows.editor.runAs.visibility', {
                  defaultMessage: 'Visibility',
                })}
                isFullWidth
                idSelected={value.access_mode}
                options={[
                  {
                    id: 'public',
                    label: i18n.translate('workflows.editor.runAs.public', {
                      defaultMessage: 'Public',
                    }),
                  },
                  {
                    id: 'private',
                    label: i18n.translate('workflows.editor.runAs.private', {
                      defaultMessage: 'Private',
                    }),
                  },
                ]}
                onChange={(id) => {
                  if (id === 'private' || id === 'public')
                    onChange({ access_mode: id, entries: [] });
                }}
              />
              <EuiText size="xs" color="subdued">
                {isPublic
                  ? i18n.translate('workflows.editor.runAs.createPublic', {
                      defaultMessage: 'Access is controlled by workflow permissions in this space.',
                    })
                  : i18n.translate('workflows.editor.runAs.createPrivate', {
                      defaultMessage: 'Save the workflow before adding individual users.',
                    })}
              </EuiText>
            </>
          )}
        </>
      )}
    </div>
  );
};
