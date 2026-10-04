<template>
    <div id="apps">
        <div class="header page-header">
            <h1>Apps</h1>
            <button v-if="canCreate" class="btn primary" @click="openCreate">Add app</button>
        </div>

        <LoaderModal v-if="isLoading" />

        <template v-else>
            <div v-if="apps.length" class="search-bar">
                <i class="fa fa-magnifying-glass" />
                <input class="input" v-model="search" type="search" aria-label="Search apps" placeholder="Search apps..." />
            </div>

            <div class="app-list">
                <div v-if="!apps.length" class="empty empty-state">
                    <i class="fa fa-cubes" />
                    <h2>No apps yet</h2>
                    <p v-if="canCreate">Add an app to start deploying it from CI.</p>
                    <p v-else>You'll see apps whose source or IaC repositories you can access in GitLab.</p>
                </div>
                <div v-else-if="!visibleApps.length" class="empty empty-state">
                    <i class="fa fa-magnifying-glass" />
                    <h2>No matching apps</h2>
                </div>

                <RouterLink v-for="app in visibleApps" :key="app.id" class="app" :to="{ name: 'app', params: { appId: app.id } }">
                    <div class="app-main">
                        <div class="app-name">{{ app.name }}</div>
                        <div class="app-repo">{{ app.repoUrl }}</div>
                    </div>
                    <div class="app-meta">
                        <span class="env-count">{{ app.environmentCount }} {{ app.environmentCount === 1 ? 'environment' : 'environments' }}</span>
                        <span v-if="!app.canManage" class="read-only tag" title="Deployment configuration requires IaC maintainer access"
                            >read-only</span
                        >
                    </div>
                </RouterLink>
            </div>
        </template>

        <VfModal v-if="showCreate" scrolls @close="showCreate = false">
            <div class="create-form">
                <h2>Add app</h2>

                <form @submit.prevent="submitCreate">
                    <label>
                        App name
                        <input class="input" v-model="form.name" type="text" required placeholder="my-service" />
                    </label>

                    <label>
                        Repository URL
                        <input class="input" v-model="form.repoUrl" type="url" required placeholder="https://gitlab.example.com/org/my-service" />
                    </label>

                    <p class="section-note">An app needs an environment before it can deploy. Its IaC repository controls who may configure it.</p>

                    <EnvironmentFields v-model="form.environment" :iacs="manageableIacs" :clusters="clusters" />

                    <div class="actions">
                        <button class="btn" type="button" @click="showCreate = false">Cancel</button>
                        <button type="submit" class="btn primary" :disabled="isSubmitting">
                            {{ isSubmitting ? 'Creating...' : 'Create app' }}
                        </button>
                    </div>
                </form>
            </div>
        </VfModal>
    </div>
</template>

<script lang="ts" setup>
import { dataFromAsync } from '@zyno-io/openapi-client-codegen';
import { handleErrorAndAlert, VfModal } from '@zyno-io/vue-foundation';
import { storeToRefs } from 'pinia';
import { computed, onMounted, reactive, ref } from 'vue';
import { useRouter } from 'vue-router';

import { AppsApi, ClustersApi, type IAppResponse, type IClusterResponse } from '@/openapi-client-generated';
import EnvironmentFields from '@/shared/components/environment-fields.vue';
import LoaderModal from '@/shared/components/loader-modal.vue';
import { blankEnvironment, type EnvironmentForm } from '@/shared/environment-form';
import { useStore } from '@/store';

const router = useRouter();
const store = useStore();
const { manageableIacs } = storeToRefs(store);

const apps = ref<IAppResponse[]>([]);
const clusters = ref<IClusterResponse[]>([]);
const isLoading = ref(true);
const showCreate = ref(false);
const isSubmitting = ref(false);
const search = ref('');

const visibleApps = computed(() => {
    const sorted = [...apps.value].sort((a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: 'base' }));
    const query = search.value.trim().toLocaleLowerCase();
    if (!query) return sorted;
    return sorted.filter(app => app.name.toLocaleLowerCase().includes(query) || app.repoUrl.toLocaleLowerCase().includes(query));
});

const form = reactive<{ name: string; repoUrl: string; environment: EnvironmentForm }>({
    name: '',
    repoUrl: '',
    environment: blankEnvironment()
});

const canCreate = computed(() => manageableIacs.value.length > 0);

async function load() {
    try {
        apps.value = await dataFromAsync(AppsApi.getAppsIndex());
    } catch (err) {
        handleErrorAndAlert(err);
    } finally {
        isLoading.value = false;
    }
}

async function openCreate() {
    form.name = '';
    form.repoUrl = '';
    form.environment = blankEnvironment();
    showCreate.value = true;

    try {
        // Only an operator reaches this, and only an operator may list clusters.
        clusters.value = await dataFromAsync(ClustersApi.getClustersIndex());
    } catch (err) {
        handleErrorAndAlert(err);
    }
}

async function submitCreate() {
    try {
        isSubmitting.value = true;
        const app = await dataFromAsync(
            AppsApi.postAppsCreate({
                body: {
                    name: form.name,
                    gitProvider: 'gitlab',
                    repoUrl: form.repoUrl,
                    environment: form.environment
                }
            })
        );
        showCreate.value = false;
        await router.push({ name: 'app', params: { appId: app.id } });
    } catch (err) {
        handleErrorAndAlert(err);
    } finally {
        isSubmitting.value = false;
    }
}

onMounted(load);
</script>

<style lang="scss" scoped>
#apps {
    display: flex;
    flex-direction: column;
    gap: 16px;
}

.search-bar {
    position: relative;
    max-width: 380px;

    > i {
        position: absolute;
        top: 10px;
        left: 11px;
        color: var(--text-3);
        font-size: 12px;
    }

    input {
        padding-left: 32px;
    }
}

.app-list {
    display: flex;
    flex-direction: column;
    gap: 8px;
}

.app {
    display: flex;
    justify-content: space-between;
    align-items: center;
    gap: 16px;
    padding: 14px 18px;
    border: 1px solid var(--border);
    border-radius: var(--radius-lg);
    background: var(--surface);
    box-shadow: var(--shadow-sm);
    cursor: pointer;
    transition:
        background-color 0.12s,
        border-color 0.12s;

    &:hover {
        text-decoration: none;
        background: var(--surface-hover);
        border-color: var(--border-strong);
    }
}

.app-main {
    min-width: 0;
}

.app-name {
    color: var(--text);
    font-size: 14px;
    font-weight: 600;
}

.app-repo {
    margin-top: 3px;
    color: var(--text-3);
    font-size: 12px;
    overflow-wrap: anywhere;
}

.app-meta {
    display: flex;
    align-items: center;
    gap: 12px;
    color: var(--text-3);
    font-size: 12px;
    white-space: nowrap;
}

@media (max-width: 640px) {
    .app {
        flex-direction: column;
        align-items: flex-start;
        gap: 10px;
    }
}
</style>
