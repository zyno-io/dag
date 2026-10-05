<template>
    <div id="app-detail">
        <LoaderModal v-if="isLoading" />

        <template v-else-if="app">
            <div class="header page-header">
                <div>
                    <h1>{{ app.name }}</h1>
                    <a :href="app.repoUrl" target="_blank" rel="noopener" class="repo">{{ app.repoUrl }}</a>
                </div>
                <div class="header-actions">
                    <button class="btn" v-if="app.canManage" @click="openEditApp">Edit</button>
                    <button v-if="app.canManage" class="btn danger" @click="destroyApp">Delete</button>
                </div>
            </div>

            <section>
                <div class="section-header">
                    <h2>Environments</h2>
                    <button class="btn" v-if="canAddEnvironment" @click="openCreateEnvironment">Add environment</button>
                </div>

                <div class="environments">
                    <div v-for="env in app.environments" :key="env.id" class="environment card">
                        <div class="env-header">
                            <div>
                                <span class="env-name">{{ env.name }}</span>
                                <span class="env-branch">{{ env.branch }}</span>
                            </div>
                            <div v-if="env.canManage" class="env-actions">
                                <button class="btn" @click="openEditEnvironment(env)">Edit</button>
                                <button class="btn danger" :disabled="app.environments.length <= 1" @click="destroyEnvironment(env)">Delete</button>
                            </div>
                        </div>

                        <dl class="env-fields">
                            <div>
                                <dt>IaC repo</dt>
                                <dd>{{ env.iacName }}</dd>
                            </div>
                            <div>
                                <dt>Chart path</dt>
                                <dd class="mono">{{ env.iacPath }}</dd>
                            </div>
                            <div>
                                <dt>IaC branch</dt>
                                <dd>{{ env.iacBranch ?? 'default' }}</dd>
                            </div>
                            <div class="targets">
                                <dt>Deployment targets</dt>
                                <dd>
                                    <ul>
                                        <li
                                            v-for="target in env.targets"
                                            :key="target.id ?? `${target.clusterId}-${target.helmType}-${target.helmNamespace}-${target.helmName}`"
                                        >
                                            <strong>{{ target.clusterName }}</strong>
                                            <span
                                                >{{ target.helmType }} · {{ target.helmName }} / {{ target.helmNamespace }} ·
                                                {{ target.monitorTimeoutSecs ?? sessionUser?.defaultMonitorTimeoutSecs }}s timeout</span
                                            >
                                        </li>
                                    </ul>
                                </dd>
                            </div>
                        </dl>
                    </div>
                </div>
            </section>

            <section>
                <h2>Recent deployments</h2>
                <DeploymentTable :deployments="deployments" empty-text="No deployments yet." />
            </section>
        </template>

        <VfModal v-if="showAppForm" @close="showAppForm = false">
            <div class="form-modal">
                <h2>Edit app</h2>
                <form @submit.prevent="submitApp">
                    <label>
                        App name
                        <input class="input" v-model="appForm.name" type="text" required />
                    </label>
                    <label>
                        Repository URL
                        <input class="input" v-model="appForm.repoUrl" type="url" required />
                    </label>
                    <div class="actions">
                        <button class="btn" type="button" @click="showAppForm = false">Cancel</button>
                        <button type="submit" class="btn primary" :disabled="isSubmitting">{{ isSubmitting ? 'Saving...' : 'Save' }}</button>
                    </div>
                </form>
            </div>
        </VfModal>

        <VfModal v-if="showEnvironmentForm" scrolls @close="showEnvironmentForm = false">
            <div class="form-modal">
                <h2>{{ editingEnvironmentId ? 'Edit environment' : 'Add environment' }}</h2>
                <form @submit.prevent="submitEnvironment">
                    <EnvironmentFields v-model="environmentForm" :iacs="manageableIacs" :clusters="clusters" />
                    <div class="actions">
                        <button class="btn" type="button" @click="showEnvironmentForm = false">Cancel</button>
                        <button type="submit" class="btn primary" :disabled="isSubmitting">{{ isSubmitting ? 'Saving...' : 'Save' }}</button>
                    </div>
                </form>
            </div>
        </VfModal>
    </div>
</template>

<script lang="ts" setup>
import { dataFromAsync } from '@zyno-io/openapi-client-codegen';
import { handleErrorAndAlert, showConfirmDestroy, VfModal } from '@zyno-io/vue-foundation';
import { storeToRefs } from 'pinia';
import { computed, onMounted, ref } from 'vue';
import { useRoute, useRouter } from 'vue-router';

import {
    AppsApi,
    ClustersApi,
    DeploymentsApi,
    EnvironmentsApi,
    type IAppDetailResponse,
    type IClusterResponse,
    type IDeploymentResponse,
    type IEnvironmentResponse
} from '@/openapi-client-generated';
import DeploymentTable from '@/shared/components/deployment-table.vue';
import EnvironmentFields from '@/shared/components/environment-fields.vue';
import LoaderModal from '@/shared/components/loader-modal.vue';
import { blankEnvironment, toEnvironmentForm, type EnvironmentForm } from '@/shared/environment-form';
import { useStore } from '@/store';

const route = useRoute();
const router = useRouter();
const store = useStore();
const { manageableIacs, sessionUser } = storeToRefs(store);

const appId = Number(route.params.appId);

const app = ref<IAppDetailResponse>();
const deployments = ref<IDeploymentResponse[]>([]);
const clusters = ref<IClusterResponse[]>([]);

const isLoading = ref(true);
const isSubmitting = ref(false);

const showAppForm = ref(false);
const appForm = ref({ name: '', repoUrl: '' });

const showEnvironmentForm = ref(false);
const editingEnvironmentId = ref<number | null>(null);
const environmentForm = ref<EnvironmentForm>(blankEnvironment());

// Adding an environment needs manage on the app itself (the server enforces requireManage), not
// merely manage on some unrelated repo. The manageable IaC list is loaded globally at sign-in.
const canAddEnvironment = computed(() => !!app.value?.canManage && manageableIacs.value.length > 0);

async function load() {
    try {
        app.value = await dataFromAsync(AppsApi.getAppsShow({ path: { id: appId } }));
        deployments.value = await dataFromAsync(DeploymentsApi.getDeploymentsIndex({ query: { appId } }));
    } catch (err) {
        handleErrorAndAlert(err);
    } finally {
        isLoading.value = false;
    }
}

/** Only needed to populate the environment form's pickers. */
async function loadFormOptions() {
    try {
        clusters.value = await dataFromAsync(ClustersApi.getClustersIndex());
    } catch (err) {
        handleErrorAndAlert(err);
    }
}

function openEditApp() {
    if (!app.value) return;
    appForm.value = { name: app.value.name, repoUrl: app.value.repoUrl };
    showAppForm.value = true;
}

async function submitApp() {
    try {
        isSubmitting.value = true;
        await dataFromAsync(
            AppsApi.putAppsUpdate({
                path: { id: appId },
                // Preserve the stored provider — the form doesn't edit it, and hardcoding 'gitlab'
                // would silently convert an existing GitHub app.
                body: { name: appForm.value.name, gitProvider: app.value?.gitProvider ?? 'gitlab', repoUrl: appForm.value.repoUrl }
            })
        );
        showAppForm.value = false;
        await load();
    } catch (err) {
        handleErrorAndAlert(err);
    } finally {
        isSubmitting.value = false;
    }
}

async function destroyApp() {
    if (!app.value) return;
    const confirmed = await showConfirmDestroy('Delete app', `Delete "${app.value.name}" and all of its environments and deployment history?`);
    if (!confirmed) return;

    try {
        await dataFromAsync(AppsApi.deleteAppsDestroy({ path: { id: appId } }));
        await router.push({ name: 'apps' });
    } catch (err) {
        handleErrorAndAlert(err);
    }
}

async function openCreateEnvironment() {
    editingEnvironmentId.value = null;
    environmentForm.value = blankEnvironment();
    showEnvironmentForm.value = true;
    await loadFormOptions();
}

async function openEditEnvironment(environment: IEnvironmentResponse) {
    editingEnvironmentId.value = environment.id;
    environmentForm.value = toEnvironmentForm(environment);
    showEnvironmentForm.value = true;
    await loadFormOptions();
}

async function submitEnvironment() {
    try {
        isSubmitting.value = true;

        if (editingEnvironmentId.value) {
            await dataFromAsync(
                EnvironmentsApi.putEnvironmentsUpdate({
                    path: { appId, id: editingEnvironmentId.value },
                    body: environmentForm.value
                })
            );
        } else {
            await dataFromAsync(EnvironmentsApi.postEnvironmentsCreate({ path: { appId }, body: environmentForm.value }));
        }

        showEnvironmentForm.value = false;
        await load();
    } catch (err) {
        handleErrorAndAlert(err);
    } finally {
        isSubmitting.value = false;
    }
}

async function destroyEnvironment(environment: IEnvironmentResponse) {
    const confirmed = await showConfirmDestroy('Delete environment', `Delete "${environment.name}" and its deployment history?`);
    if (!confirmed) return;

    try {
        await dataFromAsync(EnvironmentsApi.deleteEnvironmentsDestroy({ path: { appId, id: environment.id } }));
        await load();
    } catch (err) {
        handleErrorAndAlert(err);
    }
}

onMounted(load);
</script>

<style lang="scss" scoped>
#app-detail {
    display: flex;
    flex-direction: column;
    gap: 24px;
}

.header {
    .repo {
        color: var(--text-3);
        font-size: 12px;
        overflow-wrap: anywhere;
    }

    .header-actions {
        display: flex;
        gap: 8px;
        flex-shrink: 0;
    }
}

section,
.environments {
    display: flex;
    flex-direction: column;
    gap: 12px;
}

.section-header {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 12px;
}

.environment {
    padding: 16px 18px;

    .env-header {
        display: flex;
        flex-wrap: wrap;
        align-items: center;
        justify-content: space-between;
        gap: 12px;
        padding-bottom: 14px;
        border-bottom: 1px solid var(--border);
    }

    .env-name {
        font-weight: 600;
    }

    .env-branch {
        margin-left: 8px;
        color: var(--text-3);
        font-family: var(--font-mono);
        font-size: 12px;
    }

    .env-actions {
        display: flex;
        gap: 8px;
    }

    .env-fields {
        display: grid;
        grid-template-columns: repeat(3, minmax(0, 1fr));
        gap: 16px 24px;
        margin-top: 14px;
        font-size: 13px;

        dt {
            margin-bottom: 4px;
            color: var(--text-3);
            font-size: 11px;
            font-weight: 600;
            letter-spacing: 0.045em;
            text-transform: uppercase;
        }

        dd {
            overflow-wrap: anywhere;
        }

        .targets {
            grid-column: 1 / -1;

            ul {
                display: flex;
                flex-direction: column;
                gap: 6px;
                margin: 0;
                padding: 0;
                list-style: none;
            }

            li {
                display: flex;
                flex-wrap: wrap;
                gap: 4px 8px;

                span {
                    color: var(--text-2);
                }
            }
        }
    }
}

@media (max-width: 640px) {
    .environment .env-fields {
        grid-template-columns: repeat(2, minmax(0, 1fr));
    }
}
</style>
