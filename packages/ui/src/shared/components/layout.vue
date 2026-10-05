<template>
    <div class="shell">
        <a class="skip-link" href="#main">Skip to content</a>
        <header class="topbar">
            <div class="topbar-inner">
                <RouterLink to="/" class="brand" aria-label="DAG home">
                    <span class="brand-mark" aria-hidden="true"><i class="fa-solid fa-diagram-project" /></span>
                    <span class="brand-name">DAG</span>
                </RouterLink>

                <nav class="nav" aria-label="Primary">
                    <RouterLink to="/apps" class="nav-link" active-class="active">Apps</RouterLink>
                    <RouterLink to="/deployments" class="nav-link" active-class="active">Deployments</RouterLink>
                </nav>

                <div class="topbar-right">
                    <ThemeMenu />
                    <DropdownMenu v-if="store.isOperator" label="Infrastructure" trigger-class="icon-trigger">
                        <template #trigger><i class="fa-solid fa-gear" aria-hidden="true" /></template>
                        <div class="menu-label">Infrastructure</div>
                        <RouterLink to="/clusters" class="menu-item" role="menuitem">
                            <i class="fa-solid fa-server" aria-hidden="true" /> Clusters
                        </RouterLink>
                        <RouterLink to="/iacs" class="menu-item" role="menuitem">
                            <i class="fa-solid fa-book" aria-hidden="true" /> IaC repositories
                        </RouterLink>
                    </DropdownMenu>
                    <DropdownMenu label="Account menu" trigger-class="user-trigger">
                        <template #trigger>
                            <span class="avatar initials" aria-hidden="true">{{ initials }}</span>
                            <span class="user-name">{{ store.sessionUser?.name }}</span>
                            <i class="fa-solid fa-chevron-down chevron" aria-hidden="true" />
                        </template>
                        <div class="menu-meta">
                            <strong>{{ store.sessionUser?.name }}</strong>
                        </div>
                        <div class="menu-separator" role="separator" />
                        <button type="button" class="menu-item" role="menuitem" @click="logout">
                            <i class="fa-solid fa-arrow-right-from-bracket" aria-hidden="true" /> Log out
                        </button>
                    </DropdownMenu>
                </div>
            </div>
        </header>

        <main id="main" tabindex="-1"><slot /></main>
    </div>
</template>

<script lang="ts" setup>
import { dataFromAsync } from '@zyno-io/openapi-client-codegen';
import { computed } from 'vue';

import { LOCAL_STORAGE_AUTH_KEY } from '@/openapi-client';
import { SessionApi } from '@/openapi-client-generated';
import { useStore } from '@/store';

import DropdownMenu from './dropdown-menu.vue';
import ThemeMenu from './theme-menu.vue';

const store = useStore();
const initials = computed(() =>
    (store.sessionUser?.name ?? '?')
        .split(/\s+/)
        .slice(0, 2)
        .map(part => part.charAt(0).toUpperCase())
        .join('')
);

async function logout() {
    try {
        // Invalidate cached source/IaC grants while the JWT is still available. If the server
        // cannot be reached, local logout must still succeed.
        await dataFromAsync(SessionApi.postSessionLogout());
    } catch {
        // The local session is cleared below either way.
    } finally {
        store.sessionUser = null;
        store.clearManageableIacs();
        localStorage.removeItem(LOCAL_STORAGE_AUTH_KEY);
    }
}
</script>

<style lang="scss" scoped>
.shell {
    flex: 1;
    display: flex;
    flex-direction: column;
    min-width: 0;
}

.skip-link {
    position: absolute;
    left: 12px;
    top: -40px;
    z-index: 100;
    padding: 8px 12px;
    border-radius: var(--radius);
    background: var(--accent);
    color: var(--accent-text);

    &:focus {
        top: 10px;
    }
}

.topbar {
    position: sticky;
    top: 0;
    z-index: 40;
    height: var(--header-h);
    border-bottom: 1px solid var(--border);
    background: color-mix(in srgb, var(--surface) 88%, transparent);
    backdrop-filter: saturate(1.4) blur(10px);
}

.topbar-inner {
    display: flex;
    align-items: center;
    gap: 18px;
    height: 100%;
    padding: 0 16px;
}

.brand {
    display: inline-flex;
    align-items: center;
    gap: 9px;
    color: var(--text);
    font-weight: 650;
    font-size: 14px;
    letter-spacing: -0.01em;
    text-decoration: none !important;
}

.brand-mark {
    display: grid;
    place-items: center;
    width: 24px;
    height: 24px;
    border-radius: 7px;
    background: var(--text);
    color: var(--bg);
    font-size: 11px;
}

.demo-tag {
    margin-left: 2px;
}

.nav {
    display: flex;
    gap: 2px;
}

.nav-link {
    padding: 6px 10px;
    border-radius: var(--radius-sm);
    color: var(--text-2);
    font-size: 13px;
    font-weight: 500;
    text-decoration: none !important;

    &:hover {
        background: var(--surface-2);
        color: var(--text);
    }

    &.active {
        background: var(--surface-3);
        color: var(--text);
    }
}

.topbar-right {
    display: flex;
    align-items: center;
    gap: 6px;
    margin-left: auto;

    :deep(.icon-trigger) {
        justify-content: center;
        width: 32px;
        padding: 0;
    }
}

.avatar {
    width: 24px;
    height: 24px;
    border-radius: 50%;
    object-fit: cover;
    background: var(--surface-3);

    &.initials {
        display: grid;
        place-items: center;
        color: var(--text-2);
        font-size: 10.5px;
        font-weight: 600;
    }
}

.user-name {
    max-width: 160px;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
}

.chevron {
    color: var(--text-3);
    font-size: 9px;
}

main {
    flex: 1;
    display: flex;
    flex-direction: column;
    min-width: 0;
    width: 100%;
    max-width: 1200px;
    margin: 0 auto;
    padding: 24px 20px;

    &:focus {
        outline: none;
    }
}

@media (max-width: 900px) {
    .user-name,
    .chevron {
        display: none;
    }
}

@media (max-width: 640px) {
    .topbar-inner {
        gap: 10px;
        padding: 0 12px;
    }

    .brand-name {
        display: none;
    }

    .nav-link {
        padding: 6px 8px;
    }
}

@media (max-width: 640px) {
    main {
        padding: 20px 12px;
    }
}
</style>
