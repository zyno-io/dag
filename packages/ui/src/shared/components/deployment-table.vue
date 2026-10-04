<template>
    <div class="deployment-table table-card">
        <div v-if="!deployments.length" class="empty empty-state">{{ emptyText }}</div>

        <table v-else class="data-table" aria-label="Deployments">
            <thead>
                <tr>
                    <th scope="col">Status</th>
                    <th scope="col" v-if="showApp">App</th>
                    <th scope="col">Environment</th>
                    <th scope="col">Version</th>
                    <th scope="col">Started</th>
                    <th scope="col">Duration</th>
                    <th scope="col"><span class="sr-only">Details</span></th>
                </tr>
            </thead>
            <tbody>
                <tr v-for="deployment in deployments" :key="deployment.id" @click="open(deployment)">
                    <td>
                        <RouterLink
                            :to="{ name: 'deployment', params: { deploymentId: deployment.id } }"
                            :aria-label="`Open deployment ${deployment.version} for ${deployment.environmentName}`"
                            ><StatusChip :status="deployment.status"
                        /></RouterLink>
                    </td>
                    <td v-if="showApp">{{ deployment.appName }}</td>
                    <td>
                        {{ deployment.environmentName }}
                        <span class="branch">{{ deployment.branch }}</span>
                    </td>
                    <td class="mono">{{ deployment.version }}</td>
                    <td :title="new Date(deployment.createdAt).toString()">{{ formatRelative(deployment.createdAt) }}</td>
                    <td>{{ formatDuration(deployment) }}</td>
                    <td class="chevron"><i class="fa fa-chevron-right" /></td>
                </tr>
            </tbody>
        </table>
    </div>
</template>

<script lang="ts" setup>
import { formatDistanceToNow } from 'date-fns';
import { useRouter } from 'vue-router';

import type { IDeploymentResponse } from '@/openapi-client-generated';

import StatusChip from '@/shared/components/status-chip.vue';
import { isTerminal } from '@/shared/deployment-status';

withDefaults(
    defineProps<{
        deployments: IDeploymentResponse[];
        emptyText?: string;
        showApp?: boolean;
    }>(),
    { emptyText: 'No deployments.', showApp: false }
);

const router = useRouter();

function open(deployment: IDeploymentResponse) {
    router.push({ name: 'deployment', params: { deploymentId: deployment.id } });
}

function formatRelative(date: string | Date): string {
    return formatDistanceToNow(new Date(date), { addSuffix: true });
}

function formatDuration(deployment: IDeploymentResponse): string {
    // While in flight, updatedAt is just the last status change — not an end time.
    if (!isTerminal(deployment.status)) return '—';

    const seconds = Math.max(0, Math.round((new Date(deployment.updatedAt).getTime() - new Date(deployment.createdAt).getTime()) / 1000));
    if (seconds < 60) return `${seconds}s`;
    return `${Math.floor(seconds / 60)}m ${seconds % 60}s`;
}
</script>

<style lang="scss" scoped>
.empty {
    font-size: 13px;
}

table {
    tbody tr {
        cursor: pointer;
    }

    a {
        text-decoration: none;
    }

    td {
        white-space: nowrap;
    }

    .branch {
        margin-left: 6px;
        color: var(--text-3);
        font-size: 12px;
    }

    .chevron {
        width: 24px;
        color: var(--text-3);
        font-size: 11px;
    }
}
</style>
