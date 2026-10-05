<template>
    <div id="app">
        <div v-if="store.globalError" id="global-error" role="alert"><div class="notice danger" v-text="store.globalError" /></div>

        <div v-else-if="!isReady" id="initial-loader" role="status" aria-label="Checking your session">
            <i class="fa fa-spinner fa-spin" />
        </div>

        <Login v-else-if="!store.sessionUser || $route.path === '/login'" />

        <Layout v-else>
            <router-view />
        </Layout>

        <OverlayContainer />
    </div>
</template>

<script lang="ts" setup>
import { dataFromAsync, OpenApiError } from '@zyno-io/openapi-client-codegen';
import { OverlayContainer } from '@zyno-io/vue-foundation';
import { onMounted, ref } from 'vue';

import { LOCAL_STORAGE_AUTH_KEY } from './openapi-client';
import { SessionApi } from './openapi-client-generated';
import Login from './screens/login.vue';
import Layout from './shared/components/layout.vue';
import { useStore } from './store';

const store = useStore();
const isReady = ref(false);

onMounted(async () => {
    if (localStorage.getItem(LOCAL_STORAGE_AUTH_KEY)) {
        try {
            store.sessionUser = await dataFromAsync(SessionApi.getSessionGetIdentity());

            // This also derives isOperator from the user's GitLab roles.
            await store.loadManageableIacs();
        } catch (err) {
            // A 401 here just means the stored token is stale; the client already cleared it.
            if (!(err instanceof OpenApiError && err.response?.status === 401)) {
                console.error(err);
            }
        }
    }

    isReady.value = true;
});
</script>

<style lang="scss">
#global-error,
#initial-loader {
    flex: 1;
    display: flex;
    justify-content: center;
    align-items: center;
    padding: 24px;
    color: var(--text-3);
}

#initial-loader {
    font-size: 24px;
}
</style>
