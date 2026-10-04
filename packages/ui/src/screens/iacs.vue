<template>
    <div id="iacs">
        <div class="header page-header">
            <h1>IaC repositories</h1>
            <p class="subtitle">
                Provisioned out of band — they hold the credentials DAG writes your infrastructure with. Your role on each comes straight from GitLab.
            </p>
        </div>

        <LoaderModal v-if="isLoading" />

        <div v-else-if="!iacs.length" class="empty empty-state">
            <i class="fa fa-book" />
            <h2>No IaC repositories</h2>
            <p>Either none are configured, or you have no GitLab access to the ones that are.</p>
        </div>

        <div v-else class="table-card">
            <table class="data-table">
                <thead>
                    <tr>
                        <th scope="col">Name</th>
                        <th scope="col">Repository</th>
                        <th scope="col">Your role</th>
                    </tr>
                </thead>
                <tbody>
                    <tr v-for="iac in iacs" :key="iac.id">
                        <td class="name">{{ iac.name }}</td>
                        <td>
                            <a :href="iac.repoUrl" target="_blank" rel="noopener">{{ iac.repoUrl }}</a>
                        </td>
                        <td>
                            <span class="role tag" :class="iac.role">{{ ROLE_LABELS[iac.role] }}</span>
                        </td>
                    </tr>
                </tbody>
            </table>
        </div>
    </div>
</template>

<script lang="ts" setup>
import { dataFromAsync } from '@zyno-io/openapi-client-codegen';
import { handleErrorAndAlert } from '@zyno-io/vue-foundation';
import { onMounted, ref } from 'vue';

import { IacsApi, type IIacResponse } from '@/openapi-client-generated';
import LoaderModal from '@/shared/components/loader-modal.vue';

const ROLE_LABELS: Record<string, string> = {
    read: 'Read',
    operate: 'Operate',
    manage: 'Manage'
};

const iacs = ref<IIacResponse[]>([]);
const isLoading = ref(true);

onMounted(async () => {
    try {
        iacs.value = await dataFromAsync(IacsApi.getIacsIndex());
    } catch (err) {
        handleErrorAndAlert(err);
    } finally {
        isLoading.value = false;
    }
});
</script>

<style lang="scss" scoped>
#iacs {
    display: flex;
    flex-direction: column;
    gap: 16px;
}

.header {
    display: block;
}

.subtitle {
    max-width: 680px;
    margin-top: 4px;
    color: var(--text-3);
    font-size: 12.5px;
}

.name {
    font-weight: 600;
}

.role {
    &.manage {
        border-color: var(--success-border);
        background: var(--success-soft);
        color: var(--success);
    }

    &.operate {
        border-color: var(--info-border);
        background: var(--info-soft);
        color: var(--info);
    }
}
</style>
