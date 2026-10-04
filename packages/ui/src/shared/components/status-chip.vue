<template>
    <span class="status-chip tag" :class="status">
        <i aria-hidden="true" v-if="isInFlight" class="fa fa-circle-notch fa-spin" />
        <i aria-hidden="true" v-else-if="status === 'deployed'" class="fa fa-check" />
        <i aria-hidden="true" v-else-if="status === 'failed'" class="fa fa-xmark" />
        {{ status }}
    </span>
</template>

<script lang="ts" setup>
import { computed } from 'vue';

import { IN_FLIGHT_STATUSES, type DeploymentStatus } from '@/shared/deployment-status';

const props = defineProps<{ status: DeploymentStatus }>();

const isInFlight = computed(() => IN_FLIGHT_STATUSES.includes(props.status));
</script>

<style lang="scss" scoped>
.status-chip {
    height: 22px;
    gap: 5px;
    padding: 0 7px;
    border-radius: var(--radius-sm);
    text-transform: capitalize;

    &.deployed {
        border-color: var(--success-border);
        background: var(--success-soft);
        color: var(--success);
    }

    &.failed {
        border-color: var(--danger-border);
        background: var(--danger-soft);
        color: var(--danger);
    }

    &.monitoring,
    &.pushed {
        border-color: var(--info-border);
        background: var(--info-soft);
        color: var(--info);
    }

    &.pending,
    &.validating,
    &.pushing {
        border-color: var(--warning-border);
        background: var(--warning-soft);
        color: var(--warning);
    }
}
</style>
