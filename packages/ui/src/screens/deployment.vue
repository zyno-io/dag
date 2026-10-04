<template>
    <div id="deployment">
        <LoaderModal v-if="isLoading" />

        <template v-else-if="deployment">
            <div class="header page-header">
                <div>
                    <div class="breadcrumb">
                        <RouterLink :to="{ name: 'app', params: { appId: deployment.appId } }">{{ deployment.appName }}</RouterLink>
                        <span>/</span>
                        <span>{{ deployment.environmentName }}</span>
                    </div>
                    <h1>{{ deployment.version }}</h1>
                </div>
                <StatusChip :status="status" />
            </div>

            <div v-if="isLive" class="live-banner notice info">
                <i class="fa fa-tower-broadcast" />
                Live — this deployment is still running.
            </div>

            <dl class="facts card">
                <div>
                    <dt>Branch</dt>
                    <dd>{{ deployment.branch }}</dd>
                </div>
                <div>
                    <dt>Started</dt>
                    <dd>{{ formatDate(deployment.createdAt) }}</dd>
                </div>
                <div>
                    <dt>CI job</dt>
                    <dd>
                        <a v-if="deployment.jobUrl" :href="deployment.jobUrl" target="_blank" rel="noopener">#{{ deployment.ciJobId }}</a>
                        <span v-else>#{{ deployment.ciJobId }}</span>
                    </dd>
                </div>
                <div>
                    <dt>App commit</dt>
                    <dd class="mono">{{ deployment.sourceCommitSha?.slice(0, 12) ?? '—' }}</dd>
                </div>
                <div>
                    <dt>IaC commit</dt>
                    <dd>
                        <a v-if="commitUrl" :href="commitUrl" target="_blank" rel="noopener" class="mono">view</a>
                        <span v-else>—</span>
                    </dd>
                </div>
            </dl>

            <section>
                <h2>Cluster targets</h2>
                <div v-if="deployment.targets.length" class="targets">
                    <div v-for="target in deployment.targets" :key="target.id" class="target card">
                        <div>
                            <strong>{{ target.clusterName }}</strong>
                            <span
                                >{{ target.helmType }} · {{ target.helmName }} / {{ target.helmNamespace }} · {{ target.monitorTimeoutSecs }}s
                                timeout</span
                            >
                        </div>
                        <div class="target-status">
                            <StatusChip :status="target.status" />
                            <span v-if="target.statusMessage">{{ target.statusMessage }}</span>
                        </div>
                    </div>
                </div>
                <p v-else class="empty-targets">This deployment predates per-cluster result tracking.</p>
            </section>

            <section>
                <h2>Progress</h2>
                <ol class="timeline card">
                    <li v-for="(entry, i) in timeline" :key="i" :class="entry.status">
                        <span class="dot" />
                        <div class="entry">
                            <span class="entry-status">{{ entry.status }}</span>
                            <span v-if="entry.message" class="entry-message">{{ entry.message }}</span>
                        </div>
                    </li>
                </ol>
            </section>
        </template>
    </div>
</template>

<script lang="ts" setup>
import type { DeploymentStatusEvent as StatusEvent, DeploymentTargetStatusEvent as TargetStatusEvent } from '@zyno-io/dag-shared';

import { dataFromAsync } from '@zyno-io/openapi-client-codegen';
import { handleErrorAndAlert } from '@zyno-io/vue-foundation';
import { format } from 'date-fns';
import { computed, onMounted, onUnmounted, ref } from 'vue';
import { useRoute } from 'vue-router';

import { DeploymentsApi, type IDeploymentResponse } from '@/openapi-client-generated';
import LoaderModal from '@/shared/components/loader-modal.vue';
import StatusChip from '@/shared/components/status-chip.vue';
import { isTerminal, type DeploymentStatus } from '@/shared/deployment-status';

interface TimelineEntry {
    status: DeploymentStatus;
    message: string;
}

const route = useRoute();
const deploymentId = String(route.params.deploymentId);

const deployment = ref<IDeploymentResponse>();
const isLoading = ref(true);

const status = ref<DeploymentStatus>('pending');
const commitUrl = ref<string | null>(null);
const timeline = ref<TimelineEntry[]>([]);

let source: EventSource | undefined;

const isLive = computed(() => !isTerminal(status.value));

function formatDate(date: string | Date): string {
    return format(new Date(date), 'PPp');
}

function record(event: StatusEvent) {
    status.value = event.status;
    if (event.commitUrl) commitUrl.value = event.commitUrl;

    // The server re-sends the current status on connect and on every change; collapse repeats
    // so a slow poll doesn't fill the timeline with identical lines.
    const last = timeline.value[timeline.value.length - 1];
    if (last && last.status === event.status && last.message === event.message) return;

    timeline.value.push({ status: event.status, message: event.message });
}

function recordTarget(event: TargetStatusEvent) {
    if (!deployment.value) return;

    const target = deployment.value.targets.find(candidate => candidate.id === event.target.id);
    if (!target) return;

    target.status = event.target.status;
    target.statusMessage = event.target.message;
}

/**
 * The same SSE endpoint the CLI streams. It replays the current status on connect and closes
 * itself once the deployment reaches a terminal state, so a finished deployment just yields one
 * event and a clean close.
 */
function stream() {
    source = new EventSource(`/api/deployments/${deploymentId}/events`);

    source.addEventListener('status', message => {
        try {
            record(JSON.parse((message as MessageEvent).data) as StatusEvent);
        } catch {
            // A malformed frame shouldn't tear down the stream.
        }

        if (isTerminal(status.value)) close();
    });

    source.addEventListener('target', message => {
        try {
            recordTarget(JSON.parse((message as MessageEvent).data) as TargetStatusEvent);
        } catch {
            // A malformed frame shouldn't tear down the stream.
        }
    });

    source.addEventListener('error', () => {
        // EventSource retries on its own; only give up once there's nothing left to wait for.
        if (isTerminal(status.value)) close();
    });
}

function close() {
    source?.close();
    source = undefined;
}

onMounted(async () => {
    try {
        deployment.value = await dataFromAsync(DeploymentsApi.getDeploymentsShow({ path: { id: deploymentId } }));

        status.value = deployment.value.status;
        commitUrl.value = deployment.value.commitUrl;
        timeline.value = [{ status: deployment.value.status, message: deployment.value.statusMessage ?? '' }];

        // The SSE endpoint itself is unauthenticated (the CLI streams it with a bare EventSource,
        // which can't send a bearer token), so the id acts as a capability. We only reach it
        // after the authorized detail fetch above succeeds, and only when there's still something
        // to watch.
        if (isLive.value) stream();
    } catch (err) {
        handleErrorAndAlert(err);
    } finally {
        isLoading.value = false;
    }
});

onUnmounted(close);
</script>

<style lang="scss" scoped>
#deployment {
    display: flex;
    flex-direction: column;
    gap: 20px;
}

.breadcrumb {
    display: flex;
    align-items: center;
    gap: 8px;
    margin-bottom: 4px;
    color: var(--text-3);
    font-size: 12px;
}

.live-banner {
    align-items: center;
    color: var(--info);
}

.facts {
    display: grid;
    grid-template-columns: repeat(5, minmax(0, 1fr));
    gap: 16px 24px;
    padding: 16px 18px;

    dt {
        color: var(--text-3);
        font-size: 11px;
        font-weight: 600;
        letter-spacing: 0.045em;
        text-transform: uppercase;
    }

    dd {
        margin-top: 4px;
        font-size: 13px;
        overflow-wrap: anywhere;
    }
}

section,
.targets {
    display: flex;
    flex-direction: column;
    gap: 12px;
}

.target {
    display: flex;
    flex-wrap: wrap;
    align-items: flex-start;
    justify-content: space-between;
    gap: 12px;
    padding: 14px 18px;
    font-size: 13px;

    > div:first-child {
        display: flex;
        flex-direction: column;
        gap: 3px;

        span {
            color: var(--text-3);
            font-size: 12px;
        }
    }
}

.target-status {
    display: flex;
    flex-direction: column;
    align-items: flex-end;
    gap: 4px;
    text-align: right;

    span {
        max-width: 440px;
        color: var(--text-3);
        font-size: 12px;
        overflow-wrap: anywhere;
    }
}

.empty-targets {
    color: var(--text-3);
    font-size: 13px;
}

.timeline {
    display: flex;
    flex-direction: column;
    margin: 0;
    padding: 16px 18px;
    list-style: none;

    li {
        position: relative;
        display: flex;
        gap: 12px;
        padding: 0 0 18px 4px;

        &:last-child {
            padding-bottom: 0;
        }

        &:not(:last-child)::before {
            content: '';
            position: absolute;
            left: 8px;
            top: 12px;
            bottom: 0;
            width: 1px;
            background: var(--border-strong);
        }

        .dot {
            z-index: 1;
            flex-shrink: 0;
            width: 9px;
            height: 9px;
            margin-top: 5px;
            border-radius: 50%;
            background: var(--neutral);
        }

        &.deployed .dot {
            background: var(--success);
        }

        &.failed .dot {
            background: var(--danger);
        }

        &.monitoring .dot,
        &.pushed .dot {
            background: var(--info);
        }
    }

    .entry {
        display: flex;
        flex-direction: column;
        gap: 3px;
        min-width: 0;
    }

    .entry-status {
        color: var(--text-3);
        font-size: 11px;
        font-weight: 600;
        letter-spacing: 0.045em;
        text-transform: uppercase;
    }

    .entry-message {
        font-size: 13px;
        overflow-wrap: anywhere;
    }
}

@media (max-width: 900px) {
    .facts {
        grid-template-columns: repeat(2, minmax(0, 1fr));
    }
}
</style>
