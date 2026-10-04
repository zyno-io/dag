<template>
    <div class="loader" role="status" aria-label="Loading">
        <i class="fa fa-circle-notch fa-spin" aria-hidden="true" />
    </div>
</template>

<style lang="scss" scoped>
.loader {
    display: flex;
    align-items: center;
    justify-content: center;
    padding: 48px 0;
    color: var(--text-3);

    i {
        font-size: 24px;
    }
}
</style>
