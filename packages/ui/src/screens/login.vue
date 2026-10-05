<template>
    <div id="login" class="login">
        <div class="backdrop" aria-hidden="true" />
        <div class="corner"><ThemeMenu /></div>
        <main class="login-card card" aria-labelledby="login-title">
            <div class="mark" aria-hidden="true"><i class="fa-solid fa-diagram-project" /></div>
            <h1 id="login-title">DAG</h1>
            <p class="tagline">GitOps deployments</p>

            <div v-if="isExchanging" class="status notice info" role="status">
                <i class="fa fa-spinner fa-spin" />
                Signing you in...
            </div>

            <div v-else-if="!isConfigured" class="status error notice warning" role="status">
                <i class="fa fa-triangle-exclamation" />
                <div>
                    <p>GitLab sign-in is not configured on this server.</p>
                    <p class="hint">Set <code>GITLAB_OAUTH_CLIENT_ID</code> and <code>GITLAB_OAUTH_CLIENT_SECRET</code>.</p>
                </div>
            </div>

            <button v-else class="btn primary lg gitlab" :disabled="isRedirecting" @click="signIn">
                <i class="fa-brands fa-gitlab" />
                {{ isRedirecting ? 'Redirecting...' : 'Sign in with GitLab' }}
            </button>

            <p class="note">
                App visibility follows your source repository access. Deployment configuration remains controlled by IaC repository permissions.
            </p>
        </main>
        <footer class="login-footer">GitOps deployments with DAG</footer>
    </div>
</template>

<script lang="ts" setup>
import { dataFromAsync } from '@zyno-io/openapi-client-codegen';
import { handleErrorAndAlert } from '@zyno-io/vue-foundation';
import { onMounted, ref } from 'vue';
import { useRoute, useRouter } from 'vue-router';

import { LOCAL_STORAGE_AUTH_KEY } from '@/openapi-client';
import { SessionApi } from '@/openapi-client-generated';
import ThemeMenu from '@/shared/components/theme-menu.vue';
import { useStore } from '@/store';

const route = useRoute();
const router = useRouter();
const store = useStore();

const isConfigured = ref(true);
const isRedirecting = ref(false);
const isExchanging = ref(false);

function redirectUri(): string {
    // Must match exactly what the server allow-lists, and what GitLab has registered.
    return `${window.location.origin}/login`;
}

async function signIn() {
    try {
        isRedirecting.value = true;
        const returnPath = (route.query.returnPath as string) || '/apps';
        const { url } = await dataFromAsync(SessionApi.getSessionGetLoginUrl({ query: { redirectUri: redirectUri(), returnPath } }));
        window.location.href = url;
    } catch (err) {
        isRedirecting.value = false;
        handleErrorAndAlert(err);
    }
}

/** GitLab sends the user back here with ?code=&state=; trade them for a session. */
async function completeLogin(code: string, state: string) {
    try {
        isExchanging.value = true;
        const { jwt, returnPath } = await dataFromAsync(SessionApi.postSessionLogin({ body: { code, state } }));

        localStorage.setItem(LOCAL_STORAGE_AUTH_KEY, jwt);
        store.sessionUser = await dataFromAsync(SessionApi.getSessionGetIdentity());

        await store.loadManageableIacs();

        await router.replace(returnPath || '/apps');
    } catch (err) {
        isExchanging.value = false;
        // Strip the spent code/state so a refresh doesn't retry a code GitLab has already burned.
        await router.replace({ name: 'login' });
        handleErrorAndAlert(err);
    }
}

onMounted(async () => {
    const { code, state } = route.query;
    if (typeof code === 'string' && typeof state === 'string') {
        await completeLogin(code, state);
        return;
    }

    try {
        const status = await dataFromAsync(SessionApi.getSessionGetStatus());
        isConfigured.value = status.isConfigured;
    } catch {
        // If we can't reach the server, let the button fail loudly rather than hiding it.
        isConfigured.value = true;
    }
});
</script>

<style lang="scss" scoped>
.login {
    position: relative;
    isolation: isolate;
    flex: 1;
    display: flex;
    flex-direction: column;
    align-items: center;
    justify-content: center;
    gap: 24px;
    padding: 48px 16px 24px;
    overflow: hidden;
}

.backdrop {
    position: absolute;
    inset: 0;
    z-index: -1;
    background:
        radial-gradient(circle at 50% -10%, var(--accent-soft), transparent 55%),
        linear-gradient(var(--border) 1px, transparent 1px) 0 0 / 32px 32px,
        linear-gradient(90deg, var(--border) 1px, transparent 1px) 0 0 / 32px 32px;
    mask-image: radial-gradient(ellipse at 50% 35%, #000 20%, transparent 70%);
    opacity: 0.7;
}

.corner {
    position: absolute;
    top: 14px;
    right: 16px;

    :deep(.icon-trigger) {
        justify-content: center;
        width: 32px;
        padding: 0;
    }
}

.login-card {
    display: flex;
    flex-direction: column;
    align-items: stretch;
    gap: 14px;
    width: 100%;
    max-width: 400px;
    padding: 32px 30px 28px;
    box-shadow: var(--shadow-lg);
    text-align: center;
}

.mark {
    display: grid;
    place-items: center;
    width: 44px;
    height: 44px;
    margin: 0 auto 2px;
    border-radius: 12px;
    background: var(--text);
    color: var(--bg);
    font-size: 19px;
}

h1 {
    font-size: 20px;
    font-weight: 650;
    letter-spacing: -0.015em;
}

.notice {
    text-align: left;
}

.login-footer {
    color: var(--text-3);
    font-size: 12px;
}

.tagline {
    margin-top: -8px;
    color: var(--text-2);
    font-size: 13.5px;
}

.gitlab {
    width: 100%;
    margin-top: 6px;
}

.status {
    text-align: left;

    .hint {
        margin-top: 4px;
        color: var(--text-3);
        font-size: 12px;
    }
}

.note {
    color: var(--text-3);
    font-size: 12px;
}
</style>
