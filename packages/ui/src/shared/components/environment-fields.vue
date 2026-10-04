<template>
    <div class="environment-fields">
        <div class="row">
            <label>
                Environment name
                <input class="input" v-model="model.name" type="text" required placeholder="production" />
            </label>

            <label>
                App branch
                <input class="input" v-model="model.branch" type="text" required placeholder="main" />
                <span class="hint">The branch whose CI pipeline deploys this environment.</span>
            </label>
        </div>

        <label>
            IaC repository
            <VfSmartSelect
                v-model="model.iacId"
                :options="iacs"
                :key-field="'id'"
                :value-field="'id'"
                :label-field="'name'"
                :search-fields="['name', 'repoUrl']"
                placeholder="Select a repository..."
                required
            />
            <span class="hint">Only repositories you can maintain in GitLab are listed. This is what decides who can manage this environment.</span>
        </label>

        <div class="row">
            <label>
                Chart path in IaC repo
                <input class="input" v-model="model.iacPath" type="text" required placeholder="charts/my-service" />
            </label>

            <label>
                IaC branch
                <input
                    class="input"
                    :value="model.iacBranch ?? ''"
                    type="text"
                    placeholder="(default branch)"
                    @input="setNullable('iacBranch', $event)"
                />
            </label>
        </div>

        <div class="targets-header">
            <div>
                <label>Deployment targets</label>
                <span class="hint">Every target is monitored independently; the deployment succeeds only when all of them succeed.</span>
            </div>
            <button class="btn" type="button" @click="addTarget">Add target</button>
        </div>

        <div v-for="(target, index) in model.targets" :key="index" class="target">
            <div class="target-header">
                <strong>Target {{ index + 1 }}</strong>
                <button class="btn danger" v-if="model.targets.length > 1" type="button" @click="removeTarget(index)">Remove</button>
            </div>

            <label>
                Cluster
                <VfSmartSelect
                    v-model="target.clusterId"
                    :options="clusters"
                    :key-field="'id'"
                    :value-field="'id'"
                    :label-field="'name'"
                    :search-fields="['name', 'apiUrl']"
                    placeholder="Select a cluster..."
                    required
                />
            </label>

            <div class="row">
                <label>
                    Helm type
                    <VfSmartSelect
                        v-model="target.helmType"
                        :options="HELM_TYPE_OPTIONS"
                        :key-field="'value'"
                        :value-field="'value'"
                        :label-field="'label'"
                        required
                    />
                </label>

                <label>
                    Helm release name
                    <input
                        class="input"
                        :value="target.helmName ?? ''"
                        type="text"
                        placeholder="my-service"
                        @input="setTargetNullable(index, 'helmName', $event)"
                    />
                </label>

                <label>
                    Namespace
                    <input
                        class="input"
                        :value="target.helmNamespace ?? ''"
                        type="text"
                        placeholder="default"
                        @input="setTargetNullable(index, 'helmNamespace', $event)"
                    />
                </label>
            </div>
            <label>
                Rollout timeout (seconds)
                <input
                    class="input"
                    :value="target.monitorTimeoutSecs ?? ''"
                    type="number"
                    min="1"
                    max="2147483647"
                    step="1"
                    :placeholder="String(sessionUser?.defaultMonitorTimeoutSecs ?? '')"
                    @input="setTargetTimeout(index, $event)"
                />
                <span class="hint"
                    >Leave blank to use the server timeout of {{ sessionUser?.defaultMonitorTimeoutSecs }} seconds. Covers chart detection and rollout
                    on this target.</span
                >
            </label>
        </div>
    </div>
</template>

<script lang="ts" setup>
import { VfSmartSelect } from '@zyno-io/vue-foundation';
import { storeToRefs } from 'pinia';

import type { IClusterResponse, IIacResponse } from '@/openapi-client-generated';

import { blankEnvironmentTarget, type EnvironmentForm, type EnvironmentTargetForm } from '@/shared/environment-form';
import { useStore } from '@/store';

const { sessionUser } = storeToRefs(useStore());

const HELM_TYPE_OPTIONS: { value: EnvironmentTargetForm['helmType']; label: string }[] = [
    { value: 'flux', label: 'Flux (HelmRelease)' },
    { value: 'plain', label: 'Plain Helm' }
];

defineProps<{
    iacs: IIacResponse[];
    clusters: IClusterResponse[];
}>();

const model = defineModel<EnvironmentForm>({ required: true });

/** These columns are nullable server-side; an empty input means "unset", not "empty string". */
function setNullable(field: 'iacBranch', event: Event) {
    const value = (event.target as HTMLInputElement).value.trim();
    model.value[field] = value || null;
}

function addTarget() {
    model.value.targets.push(blankEnvironmentTarget());
}

function removeTarget(index: number) {
    model.value.targets.splice(index, 1);
}

function setTargetNullable(index: number, field: 'helmName' | 'helmNamespace', event: Event) {
    const value = (event.target as HTMLInputElement).value.trim();
    model.value.targets[index][field] = value || null;
}

function setTargetTimeout(index: number, event: Event) {
    const value = (event.target as HTMLInputElement).value;
    model.value.targets[index].monitorTimeoutSecs = value === '' ? null : Number(value);
}
</script>

<style lang="scss" scoped>
.environment-fields {
    display: flex;
    flex-direction: column;
    gap: 14px;
}

.row {
    display: flex;
    gap: 12px;

    > label {
        flex: 1;
        min-width: 0;
    }
}

.targets-header,
.target-header {
    display: flex;
    align-items: flex-start;
    justify-content: space-between;
    gap: 12px;
}

.targets-header {
    margin-top: 4px;
}

.target {
    display: flex;
    flex-direction: column;
    gap: 14px;
    padding: 14px;
    border: 1px solid var(--border);
    border-radius: var(--radius);
    background: var(--surface-2);
}

.hint {
    color: var(--text-3);
    font-size: 12px;
    font-weight: 400;
}

@media (max-width: 480px) {
    .row {
        flex-direction: column;
    }
}
</style>
