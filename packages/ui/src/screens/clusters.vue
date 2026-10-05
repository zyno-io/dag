<template>
    <div id="clusters">
        <div class="header page-header">
            <div>
                <h1>Clusters</h1>
                <p class="subtitle">Kubernetes clusters environments deploy into.</p>
            </div>
            <button class="btn primary" @click="openCreate">Add cluster</button>
        </div>

        <LoaderModal v-if="isLoading" />

        <div v-else-if="!clusters.length" class="empty empty-state">
            <i class="fa fa-server" />
            <h2>No clusters yet</h2>
            <p>Add a cluster before configuring an environment to deploy into it.</p>
        </div>

        <div v-else class="table-card">
            <table class="data-table">
                <thead>
                    <tr>
                        <th scope="col">Name</th>
                        <th scope="col">API URL</th>
                        <th scope="col">CA cert</th>
                        <th scope="col">In use by</th>
                        <th scope="col"><span class="sr-only">Actions</span></th>
                    </tr>
                </thead>
                <tbody>
                    <tr v-for="cluster in clusters" :key="cluster.id">
                        <td class="name">{{ cluster.name }}</td>
                        <td class="mono">{{ cluster.apiUrl }}</td>
                        <td>{{ cluster.hasCaCert ? 'Yes' : 'No' }}</td>
                        <td>{{ cluster.environmentCount }} environment(s)</td>
                        <td class="row-actions">
                            <button class="btn" @click="openEdit(cluster)">Edit</button>
                            <button class="btn danger" :disabled="cluster.environmentCount > 0" @click="destroy(cluster)">Delete</button>
                        </td>
                    </tr>
                </tbody>
            </table>
        </div>

        <VfModal scrolls v-if="showForm" @close="showForm = false">
            <div class="form-modal">
                <h2>{{ editingId ? 'Edit cluster' : 'Add cluster' }}</h2>

                <form @submit.prevent="submit">
                    <label>
                        Name
                        <input class="input" v-model="form.name" type="text" required placeholder="prod-eu" />
                    </label>

                    <label>
                        API URL
                        <input class="input" v-model="form.apiUrl" type="url" required placeholder="https://k8s.example.com:6443" />
                    </label>

                    <label>
                        Service account token
                        <input
                            class="input"
                            v-model="form.serviceAccountToken"
                            type="password"
                            :required="!editingId"
                            :placeholder="tokenPlaceholder"
                            autocomplete="off"
                        />
                        <span v-if="editingId" class="hint">Leave blank to keep the current token.</span>
                    </label>

                    <label>
                        CA certificate
                        <textarea class="input" v-model="form.caCert" rows="4" :placeholder="caCertPlaceholder" />
                        <span v-if="editingId && editingHasCaCert" class="hint">A certificate is stored. Leave blank to keep it.</span>
                        <span v-else class="hint">Optional. Required if the cluster uses a private CA.</span>
                    </label>

                    <div class="actions">
                        <button class="btn" type="button" @click="showForm = false">Cancel</button>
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
import { computed, onMounted, reactive, ref } from 'vue';

import { ClustersApi, type IClusterResponse } from '@/openapi-client-generated';
import LoaderModal from '@/shared/components/loader-modal.vue';

const clusters = ref<IClusterResponse[]>([]);
const isLoading = ref(true);
const isSubmitting = ref(false);

const showForm = ref(false);
const editingId = ref<number | null>(null);
const editingHasCaCert = ref(false);
const form = reactive({ name: '', apiUrl: '', serviceAccountToken: '', caCert: '' });

// The server never returns the stored token or cert, so there is nothing to prefill with.
const tokenPlaceholder = computed(() => (editingId.value ? '••••••••••••' : 'eyJhbGciOi...'));
const caCertPlaceholder = computed(() => (editingId.value && editingHasCaCert.value ? '•••• stored ••••' : '-----BEGIN CERTIFICATE-----'));

async function load() {
    try {
        isLoading.value = true;
        clusters.value = await dataFromAsync(ClustersApi.getClustersIndex());
    } catch (err) {
        handleErrorAndAlert(err);
    } finally {
        isLoading.value = false;
    }
}

function reset() {
    form.name = '';
    form.apiUrl = '';
    form.serviceAccountToken = '';
    form.caCert = '';
}

function openCreate() {
    editingId.value = null;
    editingHasCaCert.value = false;
    reset();
    showForm.value = true;
}

function openEdit(cluster: IClusterResponse) {
    editingId.value = cluster.id;
    editingHasCaCert.value = cluster.hasCaCert;
    reset();
    form.name = cluster.name;
    form.apiUrl = cluster.apiUrl;
    showForm.value = true;
}

async function submit() {
    try {
        isSubmitting.value = true;

        if (editingId.value) {
            const caCert = form.caCert.trim();
            await dataFromAsync(
                ClustersApi.putClustersUpdate({
                    path: { id: editingId.value },
                    body: {
                        name: form.name,
                        apiUrl: form.apiUrl,
                        // Both secrets are write-only: omit when blank so a rename can't wipe the
                        // stored token or CA cert. Send a value only when the user typed one.
                        ...(form.serviceAccountToken ? { serviceAccountToken: form.serviceAccountToken } : {}),
                        ...(caCert ? { caCert } : {})
                    }
                })
            );
        } else {
            await dataFromAsync(
                ClustersApi.postClustersCreate({
                    body: { name: form.name, apiUrl: form.apiUrl, serviceAccountToken: form.serviceAccountToken, caCert: form.caCert.trim() || null }
                })
            );
        }

        showForm.value = false;
        await load();
    } catch (err) {
        handleErrorAndAlert(err);
    } finally {
        isSubmitting.value = false;
    }
}

async function destroy(cluster: IClusterResponse) {
    const confirmed = await showConfirmDestroy('Delete cluster', `Delete "${cluster.name}"?`);
    if (!confirmed) return;

    try {
        await dataFromAsync(ClustersApi.deleteClustersDestroy({ path: { id: cluster.id } }));
        await load();
    } catch (err) {
        handleErrorAndAlert(err);
    }
}

onMounted(load);
</script>

<style lang="scss" scoped>
#clusters {
    display: flex;
    flex-direction: column;
    gap: 16px;
}

.subtitle {
    margin-top: 4px;
    color: var(--text-3);
    font-size: 12.5px;
}

.name {
    font-weight: 600;
}

.row-actions {
    white-space: nowrap;

    button + button {
        margin-left: 8px;
    }
}
</style>
