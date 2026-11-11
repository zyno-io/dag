import * as k8s from '@kubernetes/client-node';
import { HelmDeploymentTarget, isValidDeployMonitorTimeout } from '@zyno-io/dag-shared';
import { ScopedLogger } from '@zyno-io/ts-server-foundation';
import { gunzipSync } from 'node:zlib';

import { ClusterEntity } from '../entities/cluster.entity';
import { decryptField } from '../helpers/crypto';

class HelmReleaseFailedError extends Error {
    constructor(message: string) {
        super(message);
        this.name = 'HelmReleaseFailedError';
    }
}

export interface MonitorCallbacks {
    onStatusChange: (message: string) => Promise<void>;
}

export interface PreDeploySnapshot {
    fluxRevision?: string;
    plainVersion?: number;
    /**
     * Set when the chart was identical to the IaC state and nothing was pushed. Instead of waiting
     * for a revision change, targets wait until the deployed chart reports this version.
     */
    expectedChartVersion?: string;
}

/** Semver core + prerelease, with a leading `v` stripped, build metadata dropped and missing minor/patch padded. */
function normalizeChartVersion(version: string): string {
    const withoutMeta = version.trim().replace(/^[vV]/, '').split('+')[0];
    const match = withoutMeta.match(/^(\d+)(?:\.(\d+))?(?:\.(\d+))?(-.+)?$/);
    if (!match) return withoutMeta;
    return `${Number(match[1])}.${Number(match[2] ?? 0)}.${Number(match[3] ?? 0)}${match[4] ?? ''}`;
}

/**
 * Build metadata Flux writes in place of the chart's own: `<12-hex digest>[.<generation>]`
 * (reconcileStrategy Revision, OCI chartRef) or `<generation>` (valuesFiles).
 */
const FLUX_GENERATED_METADATA = /^(?:[0-9a-f]{12}(?:\.\d+)?|\d+)$/;

/**
 * Whether a Flux HelmRelease's `lastAttemptedRevision` is the deployed chart version. Flux
 * normalizes the version (`v1.2` → `1.2.0`) and may replace build metadata with its own, so
 * metadata is ignored only when it has the shape Flux generates; otherwise versions that differ
 * only in metadata (e.g. `1.0.0+<ci-sha>`) must not match.
 */
export function fluxRevisionMatchesChartVersion(revision: string | undefined, expected: string): boolean {
    if (!revision) return false;
    if (revision === expected) return true;
    if (normalizeChartVersion(revision) !== normalizeChartVersion(expected)) return false;
    const plusIndex = revision.indexOf('+');
    if (plusIndex === -1) return !expected.includes('+');
    return FLUX_GENERATED_METADATA.test(revision.slice(plusIndex + 1));
}

/** Decode `chart.metadata.version` from a Helm v3 release secret's `release` field. */
export function decodeHelmReleaseChartVersion(secretData: string): string | undefined {
    try {
        // Kubernetes base64-encodes secret data; Helm itself stores base64(gzip(json)).
        let payload = Buffer.from(Buffer.from(secretData, 'base64').toString('utf-8'), 'base64');
        if (payload[0] === 0x1f && payload[1] === 0x8b) payload = gunzipSync(payload);
        const release = JSON.parse(payload.toString('utf-8')) as { chart?: { metadata?: { version?: unknown } } };
        const version = release.chart?.metadata?.version;
        return typeof version === 'string' ? version : undefined;
    } catch {
        return undefined;
    }
}

export type { HelmDeploymentTarget } from '@zyno-io/dag-shared';

export class K8sMonitorService {
    constructor(private logger: ScopedLogger) {}

    async capturePreDeployState(cluster: ClusterEntity, target: HelmDeploymentTarget): Promise<PreDeploySnapshot | null> {
        try {
            const kc = await this.createKubeConfig(cluster);
            const namespace = target.helmNamespace;
            const helmName = target.helmName;

            if (target.helmType === 'flux') {
                const customApi = kc.makeApiClient(k8s.CustomObjectsApi);
                const response = await customApi.getNamespacedCustomObject({
                    group: 'helm.toolkit.fluxcd.io',
                    version: 'v2',
                    namespace,
                    plural: 'helmreleases',
                    name: helmName
                });
                const status = (response as Record<string, unknown>)?.status as Record<string, unknown> | undefined;
                return { fluxRevision: status?.lastAttemptedRevision as string | undefined };
            } else {
                const coreApi = kc.makeApiClient(k8s.CoreV1Api);
                const secrets = await coreApi.listNamespacedSecret({
                    namespace,
                    labelSelector: `name=${helmName},owner=helm`
                });
                let maxVersion = 0;
                for (const secret of secrets.items) {
                    const v = parseInt(secret.metadata?.labels?.['version'] ?? '0');
                    if (v > maxVersion) maxVersion = v;
                }
                return { plainVersion: maxVersion };
            }
        } catch (err) {
            this.logger.warn('Failed to capture pre-deploy state, skipping change detection:', err);
            return null;
        }
    }

    async watchDeployment(
        cluster: ClusterEntity,
        target: HelmDeploymentTarget,
        callbacks: MonitorCallbacks,
        preDeploySnapshot?: PreDeploySnapshot | null
    ): Promise<void> {
        if (!isValidDeployMonitorTimeout(target.monitorTimeoutSecs)) {
            throw new Error('Invalid deployment target monitor timeout');
        }
        const timeoutMs = target.monitorTimeoutSecs * 1000;

        if (target.helmType === 'flux') {
            await this.watchFluxHelmRelease(cluster, target, callbacks, timeoutMs, preDeploySnapshot);
        } else {
            await this.watchPlainHelmRelease(cluster, target, callbacks, timeoutMs, preDeploySnapshot);
        }
    }

    private async createKubeConfig(cluster: ClusterEntity): Promise<k8s.KubeConfig> {
        const token = await decryptField(cluster, 'serviceAccountToken');
        const kc = new k8s.KubeConfig();
        kc.loadFromOptions({
            clusters: [
                {
                    name: cluster.name,
                    server: cluster.apiUrl,
                    caData: cluster.caCert ? Buffer.from(cluster.caCert).toString('base64') : undefined
                }
            ],
            users: [
                {
                    name: 'service-account',
                    token
                }
            ],
            contexts: [
                {
                    name: 'default',
                    cluster: cluster.name,
                    user: 'service-account'
                }
            ],
            currentContext: 'default'
        });
        return kc;
    }

    private async pollKubernetes<T>(deadline: number, poll: (options: k8s.ConfigurationOptions) => Promise<T>): Promise<T> {
        const remainingMs = deadline - Date.now();
        if (remainingMs <= 0) throw new Error('Deployment target monitor budget expired');

        const controller = new AbortController();
        const configuration = k8s.createConfiguration({
            promiseMiddleware: [
                {
                    pre: async request => {
                        request.setSignal(controller.signal);
                        return request;
                    },
                    post: async response => response
                }
            ]
        });
        let timer: ReturnType<typeof setTimeout> | undefined;
        // Bound each request as well as the overall monitor budget. Retrying a stalled
        // request must not consume the target's entire budget or overflow a Node timer.
        const timeout = new Promise<never>((_resolve, reject) => {
            timer = setTimeout(
                () => {
                    controller.abort();
                    reject(new Error('Kubernetes polling request timed out'));
                },
                Math.min(30_000, remainingMs)
            );
        });
        try {
            const response = await Promise.race([poll({ middleware: configuration.middleware, middlewareMergeStrategy: 'append' }), timeout]);
            if (Date.now() >= deadline) throw new Error('Deployment target monitor budget expired');
            return response;
        } finally {
            clearTimeout(timer);
        }
    }

    private async waitForNextPoll(deadline: number): Promise<void> {
        const remainingMs = deadline - Date.now();
        if (remainingMs > 0) await new Promise(resolve => setTimeout(resolve, Math.min(5000, remainingMs)));
    }

    private async watchFluxHelmRelease(
        cluster: ClusterEntity,
        target: HelmDeploymentTarget,
        callbacks: MonitorCallbacks,
        timeoutMs: number,
        preDeploySnapshot?: PreDeploySnapshot | null
    ): Promise<void> {
        const kc = await this.createKubeConfig(cluster);
        const customApi = kc.makeApiClient(k8s.CustomObjectsApi);
        const namespace = target.helmNamespace;
        const helmReleaseName = target.helmName;
        const clusterLabel = `cluster ${cluster.id} (${cluster.apiUrl})`;

        this.logger.info(`Watching Flux HelmRelease ${namespace}/${helmReleaseName} on ${clusterLabel}`);

        const startTime = Date.now();

        // Phase 1a: Chart was unchanged — wait for the HelmRelease to reach the expected chart version
        const expectedVersion = preDeploySnapshot?.expectedChartVersion;
        if (expectedVersion !== undefined) {
            this.logger.info(`Chart unchanged; waiting for HelmRelease ${namespace}/${helmReleaseName} to reach chart version ${expectedVersion}`);
            await callbacks.onStatusChange(`Chart unchanged, verifying HelmRelease is at version ${expectedVersion}...`);

            let lastSeen: string | undefined;
            while (Date.now() - startTime < timeoutMs) {
                try {
                    const response = await this.pollKubernetes(startTime + timeoutMs, options =>
                        customApi.getNamespacedCustomObject(
                            {
                                group: 'helm.toolkit.fluxcd.io',
                                version: 'v2',
                                namespace,
                                plural: 'helmreleases',
                                name: helmReleaseName
                            },
                            options
                        )
                    );
                    const status = (response as Record<string, unknown>)?.status as Record<string, unknown> | undefined;
                    lastSeen = status?.lastAttemptedRevision as string | undefined;

                    if (fluxRevisionMatchesChartVersion(lastSeen, expectedVersion)) {
                        this.logger.info(`HelmRelease ${namespace}/${helmReleaseName} is at expected revision ${lastSeen}`);
                        await callbacks.onStatusChange(`HelmRelease is at chart version ${expectedVersion}, checking readiness...`);
                        break;
                    }
                } catch (err) {
                    this.logger.warn(`Error during revision check for ${namespace}/${helmReleaseName}:`, err);
                }

                await callbacks.onStatusChange(
                    `Waiting for HelmRelease to reach chart version ${expectedVersion} (current: ${lastSeen ?? 'none'})...`
                );
                await this.waitForNextPoll(startTime + timeoutMs);
            }

            if (Date.now() - startTime >= timeoutMs) {
                throw new Error(
                    `Timeout waiting for HelmRelease ${helmReleaseName} on ${clusterLabel} to reach chart version ${expectedVersion} (current: ${lastSeen ?? 'none'}) after ${timeoutMs / 1000}s`
                );
            }
        }
        // Phase 1b: Wait for Flux to pick up the new revision
        else if (preDeploySnapshot) {
            this.logger.info(`Waiting for Flux to detect new revision (current: ${preDeploySnapshot.fluxRevision ?? 'none'})`);
            await callbacks.onStatusChange(`Waiting for Flux to detect new chart version...`);

            while (Date.now() - startTime < timeoutMs) {
                try {
                    const response = await this.pollKubernetes(startTime + timeoutMs, options =>
                        customApi.getNamespacedCustomObject(
                            {
                                group: 'helm.toolkit.fluxcd.io',
                                version: 'v2',
                                namespace,
                                plural: 'helmreleases',
                                name: helmReleaseName
                            },
                            options
                        )
                    );
                    const obj = response as Record<string, unknown>;
                    const status = obj?.status as Record<string, unknown> | undefined;
                    const currentRevision = status?.lastAttemptedRevision as string | undefined;

                    if (currentRevision !== preDeploySnapshot.fluxRevision) {
                        this.logger.info(`Flux detected new revision: ${currentRevision} (was: ${preDeploySnapshot.fluxRevision ?? 'none'})`);
                        await callbacks.onStatusChange(`Flux detected new chart version, waiting for reconciliation...`);
                        break;
                    }
                } catch (err) {
                    this.logger.warn(`Error during change detection for ${namespace}/${helmReleaseName}:`, err);
                }

                await callbacks.onStatusChange(`Waiting for Flux to detect new chart version...`);
                await this.waitForNextPoll(startTime + timeoutMs);
            }

            if (Date.now() - startTime >= timeoutMs) {
                throw new Error(
                    `Timeout waiting for Flux to detect new revision for ${helmReleaseName} on ${clusterLabel} after ${timeoutMs / 1000}s`
                );
            }
        }

        // Phase 2: Wait for ready
        while (Date.now() - startTime < timeoutMs) {
            try {
                const response = await this.pollKubernetes(startTime + timeoutMs, options =>
                    customApi.getNamespacedCustomObject(
                        {
                            group: 'helm.toolkit.fluxcd.io',
                            version: 'v2',
                            namespace,
                            plural: 'helmreleases',
                            name: helmReleaseName
                        },
                        options
                    )
                );

                const obj = response as Record<string, unknown>;
                const status = obj?.status as Record<string, unknown> | undefined;
                const conditions: Array<{ type: string; status: string; message: string }> =
                    (status?.conditions as Array<{ type: string; status: string; message: string }>) ?? [];

                const readyCondition = conditions.find(c => c.type === 'Ready');
                const reconcilingCondition = conditions.find(c => c.type === 'Reconciling');

                const readyStatus = readyCondition?.status ?? 'n/a';
                const reconcilingStatus = reconcilingCondition?.status ?? 'n/a';
                this.logger.log(`HelmRelease ${namespace}/${helmReleaseName} conditions: Ready=${readyStatus}, Reconciling=${reconcilingStatus}`);

                if (readyCondition) {
                    if (readyCondition.status === 'True') {
                        this.logger.info(`HelmRelease ${namespace}/${helmReleaseName} reconciled successfully on ${clusterLabel}`);
                        await callbacks.onStatusChange(`HelmRelease ${helmReleaseName} reconciled successfully on ${cluster.name}`);
                        return;
                    }

                    if (readyCondition.status === 'False' && !reconcilingCondition) {
                        this.logger.error(`HelmRelease ${namespace}/${helmReleaseName} failed on ${clusterLabel}: ${readyCondition.message}`);
                        throw new HelmReleaseFailedError(`HelmRelease failed: ${readyCondition.message}`);
                    }
                }

                await callbacks.onStatusChange(
                    `HelmRelease ${helmReleaseName} on ${cluster.name}: Ready=${readyStatus}, Reconciling=${reconcilingStatus}`
                );
            } catch (err: unknown) {
                if (err instanceof HelmReleaseFailedError) {
                    throw err;
                } else if (err instanceof Error && 'code' in err && (err as Record<string, unknown>).code === 404) {
                    this.logger.log(`HelmRelease ${namespace}/${helmReleaseName} not found yet on ${clusterLabel}`);
                    await callbacks.onStatusChange(`HelmRelease ${helmReleaseName} not found yet on ${cluster.name}`);
                } else {
                    this.logger.warn(`Error polling HelmRelease ${namespace}/${helmReleaseName} on ${clusterLabel}:`, err);
                    await callbacks.onStatusChange(`Error polling HelmRelease ${helmReleaseName} on ${cluster.name}, retrying...`);
                }
            }

            await this.waitForNextPoll(startTime + timeoutMs);
        }

        throw new Error(`Timeout waiting for HelmRelease ${helmReleaseName} on ${clusterLabel} after ${timeoutMs / 1000}s`);
    }

    private async watchPlainHelmRelease(
        cluster: ClusterEntity,
        target: HelmDeploymentTarget,
        callbacks: MonitorCallbacks,
        timeoutMs: number,
        preDeploySnapshot?: PreDeploySnapshot | null
    ): Promise<void> {
        const kc = await this.createKubeConfig(cluster);
        const coreApi = kc.makeApiClient(k8s.CoreV1Api);
        const namespace = target.helmNamespace;
        const helmName = target.helmName;
        const clusterLabel = `cluster ${cluster.id} (${cluster.apiUrl})`;

        const expectedChartVersion = preDeploySnapshot?.expectedChartVersion;

        this.logger.info(`Watching plain Helm release ${namespace}/${helmName} on ${clusterLabel}`);

        const startTime = Date.now();

        // Phase 1: Wait for new Helm release version
        if (preDeploySnapshot?.plainVersion !== undefined) {
            this.logger.info(`Waiting for new Helm release version (current: v${preDeploySnapshot.plainVersion})`);
            await callbacks.onStatusChange(`Waiting for new Helm release version (current: v${preDeploySnapshot.plainVersion})...`);

            while (Date.now() - startTime < timeoutMs) {
                try {
                    const secrets = await this.pollKubernetes(startTime + timeoutMs, options =>
                        coreApi.listNamespacedSecret(
                            {
                                namespace,
                                labelSelector: `name=${helmName},owner=helm`
                            },
                            options
                        )
                    );
                    let maxVersion = 0;
                    for (const secret of secrets.items) {
                        const v = parseInt(secret.metadata?.labels?.['version'] ?? '0');
                        if (v > maxVersion) maxVersion = v;
                    }

                    if (maxVersion > preDeploySnapshot.plainVersion) {
                        this.logger.info(`New Helm release version detected: v${maxVersion} (was: v${preDeploySnapshot.plainVersion})`);
                        await callbacks.onStatusChange(`New Helm release version v${maxVersion} detected, checking status...`);
                        break;
                    }
                } catch (err) {
                    this.logger.warn(`Error during change detection for ${namespace}/${helmName}:`, err);
                }

                await callbacks.onStatusChange(`Waiting for new Helm release version (current: v${preDeploySnapshot.plainVersion})...`);
                await this.waitForNextPoll(startTime + timeoutMs);
            }

            if (Date.now() - startTime >= timeoutMs) {
                throw new Error(`Timeout waiting for new Helm release version for ${helmName} on ${clusterLabel} after ${timeoutMs / 1000}s`);
            }
        }

        // Phase 2: Wait for deployed status
        while (Date.now() - startTime < timeoutMs) {
            try {
                // Helm stores release info as secrets with name pattern: sh.helm.release.v1.<name>.v<revision>
                const secrets = await this.pollKubernetes(startTime + timeoutMs, options =>
                    coreApi.listNamespacedSecret(
                        {
                            namespace,
                            labelSelector: `name=${helmName},owner=helm`
                        },
                        options
                    )
                );

                if (secrets.items.length > 0) {
                    // Get the latest release secret (highest version)
                    const sorted = secrets.items.sort((a, b) => {
                        const vA = parseInt(a.metadata?.labels?.['version'] ?? '0');
                        const vB = parseInt(b.metadata?.labels?.['version'] ?? '0');
                        return vB - vA;
                    });

                    const latest = sorted[0];
                    const releaseData = latest.data?.['release'];
                    if (releaseData) {
                        const status = latest.metadata?.labels?.['status'];
                        const version = latest.metadata?.labels?.['version'] ?? '?';
                        this.logger.log(`Helm release ${namespace}/${helmName} v${version} status=${status} on ${clusterLabel}`);

                        if (status === 'failed') {
                            this.logger.error(`Helm release ${namespace}/${helmName} failed on ${clusterLabel}`);
                            throw new HelmReleaseFailedError(`Helm release ${helmName} failed`);
                        }

                        // Unchanged chart: a deployed release only counts if it is this chart version.
                        const chartVersion = expectedChartVersion !== undefined ? decodeHelmReleaseChartVersion(releaseData) : undefined;
                        if (status === 'deployed' && expectedChartVersion !== undefined && chartVersion !== expectedChartVersion) {
                            await callbacks.onStatusChange(
                                `Waiting for Helm release ${helmName} on ${cluster.name} to reach chart version ${expectedChartVersion} (current: ${chartVersion ?? 'unknown'})...`
                            );
                        } else if (status === 'deployed') {
                            this.logger.info(`Helm release ${namespace}/${helmName} deployed successfully on ${clusterLabel}`);
                            await callbacks.onStatusChange(`Helm release ${helmName} deployed successfully on ${cluster.name}`);
                            return;
                        } else {
                            await callbacks.onStatusChange(`Helm release ${helmName} v${version} on ${cluster.name}: ${status}`);
                        }
                    } else {
                        await callbacks.onStatusChange(`Helm release ${helmName} found on ${cluster.name}, waiting for status...`);
                    }
                } else {
                    this.logger.log(`No Helm release secrets found for ${namespace}/${helmName} on ${clusterLabel}`);
                    await callbacks.onStatusChange(`Helm release ${helmName} not found yet on ${cluster.name}`);
                }
            } catch (err: unknown) {
                if (err instanceof HelmReleaseFailedError) {
                    throw err;
                }
                this.logger.warn(`Error polling Helm release ${namespace}/${helmName} on ${clusterLabel}:`, err);
                await callbacks.onStatusChange(`Error polling Helm release ${helmName} on ${cluster.name}, retrying...`);
            }

            await this.waitForNextPoll(startTime + timeoutMs);
        }

        const versionSuffix = expectedChartVersion !== undefined ? ` to reach chart version ${expectedChartVersion}` : '';
        throw new Error(`Timeout waiting for Helm release ${helmName} on ${clusterLabel}${versionSuffix} after ${timeoutMs / 1000}s`);
    }
}
