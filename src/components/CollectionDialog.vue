<template>
  <NcDialog
    :name="collection
      ? t('nc_bitwarden', 'Rename shared folder')
      : parentCollection
        ? t('nc_bitwarden', 'New shared subfolder')
        : t('nc_bitwarden', 'New shared folder')"
    size="small"
    @close="$emit('close')"
  >
    <div class="bw-collection-dialog">
      <p class="bw-collection-dialog__hint">
        {{ t('nc_bitwarden', 'Shared folders are organization collections. Your personal folders stay separate.') }}
      </p>
      <div class="bw-collection-dialog__field">
        <label for="bw-collection-organization">
          {{ t('nc_bitwarden', 'Organization') }}
        </label>

        <select
          id="bw-collection-organization"
          v-model="organizationId"
          :disabled="saving || Boolean(collection)"
        >
          <option
            v-for="organization in availableOrganizations"
            :key="organization.id"
            :value="organization.id"
          >
            {{ organization.name }}
          </option>
        </select>
      </div>

      <div class="bw-collection-dialog__field">
        <label for="bw-collection-parent">
          {{ t('nc_bitwarden', 'Parent folder') }}
        </label>

        <NcSelect
          v-model="parentPath"
          input-id="bw-collection-parent"
          :options="parentOptions"
          label="label"
          :reduce="option => option.value"
          :clearable="false"
          :searchable="true"
          :disabled="saving || Boolean(collection && !canCreateAtTopLevel)"
          :placeholder="t('nc_bitwarden', 'Search shared folders…')"
        />
      </div>

      <NcTextField
        v-model="name"
        :label="t('nc_bitwarden', 'Folder name')"
        :disabled="saving"
        @keyup.enter="save"
      />

      <p class="bw-collection-dialog__preview">
        {{ t('nc_bitwarden', 'Full path:') }}
        <strong>{{ completePath || '–' }}</strong>
      </p>

      <p v-if="error" class="bw-collection-dialog__error">
        {{ error }}
      </p>
    </div>

    <template #actions>
      <NcButton
        :disabled="saving"
        @click="$emit('close')"
      >
        {{ t('nc_bitwarden', 'Cancel') }}
      </NcButton>

      <NcButton
        variant="primary"
        :disabled="saving || !canSave"
        @click="save"
      >
        {{ saving
          ? t('nc_bitwarden', 'Saving…')
          : t('nc_bitwarden', 'Save')
        }}
      </NcButton>
    </template>
  </NcDialog>
</template>

<script setup>
import { computed, ref, watch } from 'vue'
import { t } from '@nextcloud/l10n'
import NcDialog from '@nextcloud/vue/components/NcDialog'
import NcButton from '@nextcloud/vue/components/NcButton'
import NcTextField from '@nextcloud/vue/components/NcTextField'
import NcSelect from '@nextcloud/vue/components/NcSelect'
import { VaultwardenApi } from '../services/api.js'
import {
  decryptEncString,
  encryptString,
} from '../services/crypto.js'

const props = defineProps({
  collection: {
    type: Object,
    default: null,
  },
  parentCollection: {
    type: Object,
    default: null,
  },
  collections: {
    type: Array,
    default: () => [],
  },
  organizations: {
    type: Array,
    default: () => [],
  },
  organizationKeys: {
    type: Object,
    required: true,
  },
})

const emit = defineEmits(['close', 'saved'])

const existingParts = String(props.collection?.name ?? '')
  .split('/')
  .filter(Boolean)

const name = ref(existingParts.pop() ?? '')
const parentPath = ref(props.collection
  ? existingParts.join('/')
  : (props.parentCollection?.path ?? props.parentCollection?.name ?? ''))

const initialOrganization = props.collection?.organizationId
  ?? props.parentCollection?.organizationId
  ?? props.organizations.find(org => org.canCreateCollections)?.id
  ?? props.organizations[0]?.id
  ?? ''

const organizationId = ref(initialOrganization)
const saving = ref(false)
const error = ref('')
const canCreateAtTopLevel = computed(() => props.organizations.some(org =>
  normalizeId(org.id) === normalizeId(organizationId.value) && org.canCreateCollections,
))
const scopedRename = computed(() => props.collection?.manageFolders === true)
const scopedParentMatches = computed(() => props.collections.filter(parent =>
  normalizeId(parent.organizationId) === normalizeId(organizationId.value)
    && parent.name === parentPath.value && parent.manageFolders === true,
))
const selectedParent = computed(() => {
  const initial = props.parentCollection
  const exact = scopedParentMatches.value.find(parent => normalizeId(parent.id) === normalizeId(initial?.id))
  return exact ?? (scopedParentMatches.value.length === 1 ? scopedParentMatches.value[0] : null)
})

const availableOrganizations = computed(() => {
  if (props.collection) {
    return props.organizations.filter(org =>
      normalizeId(org.id) === normalizeId(props.collection.organizationId),
    )
  }

  return props.organizations.filter(org => org.canCreateCollections
    || (normalizeId(org.id) === normalizeId(props.parentCollection?.organizationId)
      && props.parentCollection?.manageFolders === true))
})

const availableParents = computed(() => {
  const currentPath = String(props.collection?.name ?? '')

  return props.collections
    .filter(candidate =>
      normalizeId(candidate.organizationId)
        === normalizeId(organizationId.value),
    )
    .filter(candidate => canCreateAtTopLevel.value || candidate.manageFolders === true)
    .filter(candidate =>
      normalizeId(candidate.id)
        !== normalizeId(props.collection?.id),
    )
    .filter(candidate =>
      !currentPath
      || !String(candidate.name).startsWith(`${currentPath}/`),
    )
    .sort((a, b) =>
      String(a.name).localeCompare(String(b.name), undefined, {
        sensitivity: 'base',
        numeric: true,
      }),
    )
})

const parentOptions = computed(() => {
  const options = availableParents.value.map(parent => ({
    value: parent.name,
    label: parent.name,
  }))
  const initialParent = props.parentCollection
  const path = initialParent?.path ?? initialParent?.name
  // A visible intermediate folder can have children without its own stored collection.
  if (!props.collection && path
    && normalizeId(initialParent.organizationId) === normalizeId(organizationId.value)
    && !options.some(option => option.value === path)) {
    options.push({ value: path, label: path })
  }
  if (props.collection && !canCreateAtTopLevel.value) {
    const originalParent = existingParts.join('/')
    return [{ value: originalParent, label: originalParent || t('nc_bitwarden', 'Top level') }]
  }
  return canCreateAtTopLevel.value
    ? [{ value: '', label: t('nc_bitwarden', 'Top level') }, ...options]
    : options
})

const completePath = computed(() => {
  const cleanName = name.value.trim()
  const cleanParent = parentPath.value.trim().replace(/^\/+|\/+$/g, '')

  if (!cleanName) {
    return ''
  }

  return cleanParent
    ? `${cleanParent}/${cleanName}`
    : cleanName
})

const canSave = computed(() =>
  Boolean(
    organizationId.value
    && completePath.value
    && !(scopedParentMatches.value.length > 1 && !selectedParent.value)
    && (props.collection || canCreateAtTopLevel.value || selectedParent.value)
    && props.organizationKeys[organizationId.value],
  ),
)

watch(organizationId, () => {
  if (!props.collection) {
    parentPath.value = ''
  }
})

function normalizeId(value) {
  return String(value ?? '').trim().toLowerCase()
}

function responseValue(response, pascalName, camelName) {
  return response?.[pascalName] ?? response?.[camelName] ?? null
}

async function buildCollectionUpdatePayload(
  collectionId,
  encryptedName,
) {
  const details = await VaultwardenApi.getCollectionDetails(
    organizationId.value,
    collectionId,
  )

  return {
    name: encryptedName,
    groups: details?.groups ?? details?.Groups ?? [],
    users: details?.users ?? details?.Users ?? [],
    externalId:
      details?.externalId
      ?? details?.ExternalId
      ?? null,
  }
}

async function save() {
  if (saving.value || !canSave.value) {
    return
  }

  saving.value = true
  error.value = ''

  try {
    const orgKey = props.organizationKeys[organizationId.value]

    if (!orgKey) {
      throw new Error(
        t(
          'nc_bitwarden',
          'The organization key is not available.',
        ),
      )
    }

    const newPath = completePath.value
    const oldPath = String(props.collection?.name ?? '')
      .trim()
      .replace(/^\/+|\/+$/g, '')

    const encryptedName = await encryptString(
      newPath,
      orgKey.encKey,
      orgKey.macKey,
    )

    /*
     * Alle untergeordneten Sammlungen vorbereiten, bevor die
     * erste Änderung an Vaultwarden gesendet wird.
     */
    const descendantUpdates = []

    if (
      props.collection
      && oldPath
      && oldPath !== newPath
    ) {
      const oldPrefix = `${oldPath}/`

      const descendants = props.collections
        .filter(candidate =>
          normalizeId(candidate.organizationId)
            === normalizeId(organizationId.value),
        )
        .filter(candidate =>
          normalizeId(candidate.id)
            !== normalizeId(props.collection.id),
        )
        .filter(candidate =>
          String(candidate.name).startsWith(oldPrefix),
        )
        .sort((a, b) =>
          String(a.name).localeCompare(
            String(b.name),
            undefined,
            {
              sensitivity: 'base',
              numeric: true,
            },
          ),
        )

      for (const descendant of descendants) {
        const relativePath = String(descendant.name)
          .slice(oldPrefix.length)

        const renamedPath = relativePath
          ? `${newPath}/${relativePath}`
          : newPath

        const encryptedDescendantName = await encryptString(
          renamedPath,
          orgKey.encKey,
          orgKey.macKey,
        )

        if (scopedRename.value && descendant.manageFolders !== true) {
          throw new Error(t('nc_bitwarden', 'You cannot rename this folder because a subfolder is outside your managed area.'))
        }
        const descendantPayload = scopedRename.value
          ? { name: encryptedDescendantName }
          : await buildCollectionUpdatePayload(
            descendant.id,
            encryptedDescendantName,
          )

        descendantUpdates.push({
          collection: descendant,
          payload: descendantPayload,
          renamedPath,
        })
      }
    }

    let raw

    if (props.collection && scopedRename.value) {
      const response = await VaultwardenApi.renameSharedFolders(organizationId.value, [
        { id: props.collection.id, name: encryptedName },
        ...descendantUpdates.map(update => ({ id: update.collection.id, name: update.payload.name })),
      ])
      raw = (response?.Data ?? response?.data ?? []).find(entry =>
        normalizeId(responseValue(entry, 'Id', 'id')) === normalizeId(props.collection.id),
      )
    } else if (props.collection) {
      const payload = await buildCollectionUpdatePayload(
        props.collection.id,
        encryptedName,
      )

      raw = await VaultwardenApi.updateCollection(
        organizationId.value,
        props.collection.id,
        payload,
      )

      /*
       * Nach der übergeordneten Sammlung sämtliche Nachkommen
       * auf den neuen vollständigen Pfad umstellen.
       */
      for (const update of descendantUpdates) {
        await VaultwardenApi.updateCollection(
          organizationId.value,
          update.collection.id,
          update.payload,
        )
      }
    } else if (selectedParent.value) {
      raw = await VaultwardenApi.createSharedSubfolder(organizationId.value, selectedParent.value.id, encryptedName)
    } else {
      raw = await VaultwardenApi.createCollection(
        organizationId.value,
        {
          name: encryptedName,
          groups: [],
          users: [],
          externalId: null,
        },
      )
    }

    const returnedName = responseValue(
      raw,
      'Name',
      'name',
    )

    if (!returnedName) {
      throw new Error(
        t(
          'nc_bitwarden',
          'Vaultwarden did not return a complete collection.',
        ),
      )
    }

    const decryptedName = await decryptEncString(
      returnedName,
      orgKey.encKey,
      orgKey.macKey,
    )

    emit('saved', {
      id:
        responseValue(raw, 'Id', 'id')
        ?? props.collection?.id,

      organizationId:
        responseValue(
          raw,
          'OrganizationId',
          'organizationId',
        )
        ?? organizationId.value,

      name: decryptedName,

      readOnly:
        responseValue(raw, 'ReadOnly', 'readOnly')
        ?? props.collection?.readOnly
        ?? false,

      hidePasswords:
        responseValue(
          raw,
          'HidePasswords',
          'hidePasswords',
        )
        ?? props.collection?.hidePasswords
        ?? false,

      manage:
        responseValue(raw, 'Manage', 'manage')
        ?? props.collection?.manage
        ?? false,

      manageFolders:
        responseValue(raw, 'ManageFolders', 'manageFolders')
        ?? props.collection?.manageFolders
        ?? false,

      type:
        responseValue(raw, 'Type', 'type')
        ?? props.collection?.type
        ?? 0,
    })
  } catch (exception) {
    console.error(
      '[nc_bitwarden] Collection could not be saved:',
      exception,
    )

    error.value =
      exception?.response?.data?.error
      || exception?.response?.data?.message
      || exception?.message
      || t(
        'nc_bitwarden',
        'The collection could not be saved.',
      )
  } finally {
    saving.value = false
  }
}
</script>

<style scoped>
.bw-collection-dialog {
  display: flex;
  min-width: 380px;
  flex-direction: column;
  gap: 1rem;
  padding: 1rem;
}

.bw-collection-dialog__field {
  display: flex;
  flex-direction: column;
  gap: 0.3rem;
}

.bw-collection-dialog__field label {
  color: var(--color-text-maxcontrast);
  font-size: 0.8rem;
  font-weight: 600;
}

.bw-collection-dialog__field select {
  width: 100%;
  padding: 0.5rem;
  border: 1px solid var(--color-border-dark);
  border-radius: var(--border-radius);
  background: var(--color-main-background);
  color: var(--color-main-text);
}

.bw-collection-dialog__hint {
  margin: 0 0 0.75rem;
  color: var(--color-text-maxcontrast);
}

.bw-collection-dialog__preview {
  margin: 0;
  color: var(--color-text-maxcontrast);
  font-size: 0.8rem;
}

.bw-collection-dialog__preview strong {
  color: var(--color-main-text);
}

.bw-collection-dialog__error {
  margin: 0;
  color: var(--color-error);
}

/*
 * The collection dialog must never become wider than its modal.
 * Only vertical scrolling is useful here.
 */
form,
[class*="collection-dialog"],
[class*="collection-form"],
[class*="collectionDialog"],
[class*="collectionForm"] {
  width: 100%;
  min-width: 0;
  max-width: 100%;
  box-sizing: border-box;
  overflow-x: hidden;
}

form *,
[class*="collection-dialog"] *,
[class*="collection-form"] *,
[class*="collectionDialog"] *,
[class*="collectionForm"] * {
  box-sizing: border-box;
}

form > *,
form input,
form select,
form textarea,
form button,
[class*="collection-dialog"] > *,
[class*="collection-form"] > * {
  min-width: 0;
  max-width: 100%;
}

/*
 * Nextcloud modal containers can otherwise retain horizontal
 * overflow generated by a child element.
 */
:deep(.modal-container__content),
:deep(.modal-container__body),
:deep(.dialog__content),
:deep(.dialog__body) {
  min-width: 0 !important;
  max-width: 100% !important;
  overflow-x: hidden !important;
}

/*
 * Keep actions inside the available dialog width.
 */
form footer,
form [class*="actions"],
form [class*="footer"] {
  min-width: 0;
  max-width: 100%;
  flex-wrap: wrap;
}

#bw-collection-organization {
  width: 100%;
  min-width: 0;
  max-width: 100%;
  padding-right: 2.25rem;

  appearance: auto !important;
  -webkit-appearance: menulist !important;

  color: var(--color-main-text);
  background-color: var(--color-main-background);
  cursor: pointer;
}

#bw-collection-organization:not(:disabled) {
  border-color: var(--color-border-dark);
}

#bw-collection-organization:focus-visible {
  outline: 2px solid var(--color-primary-element);
  outline-offset: 1px;
}

#bw-collection-organization:disabled {
  cursor: default;
}
</style>
