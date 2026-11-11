import * as k8s from '@kubernetes/client-node';
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { gzipSync } from 'node:zlib';

import { ClusterEntity } from '../../entities/cluster.entity';
import {
    decodeHelmReleaseChartVersion,
    fluxRevisionMatchesChartVersion,
    HelmDeploymentTarget,
    K8sMonitorService
} from '../../services/k8s-monitor.service';

const cluster = { id: 1, name: 'test-cluster', apiUrl: 'https://k8s.example.test' } as ClusterEntity;
const flush = () => new Promise<void>(resolve => setImmediate(resolve));

function monitorWithApi(api: unknown): K8sMonitorService {
    const service = new K8sMonitorService({ info: () => {}, log: () => {}, warn: () => {}, error: () => {} } as any);
    (service as any).createKubeConfig = async () => ({ makeApiClient: () => api });
    return service;
}

function target(helmType: 'flux' | 'plain', monitorTimeoutSecs: number): HelmDeploymentTarget {
    return { helmType, helmNamespace: 'default', helmName: 'my-app', monitorTimeoutSecs };
}

const callbacks = { onStatusChange: async () => {} };

/** A Helm v3 release secret's `release` value as the Kubernetes API returns it. */
function helmReleaseData(chartVersion: string): string {
    const helmEncoded = gzipSync(JSON.stringify({ chart: { metadata: { version: chartVersion } } })).toString('base64');
    return Buffer.from(helmEncoded).toString('base64');
}

describe('K8sMonitorService target budgets', () => {
    it('lets a longer target succeed after an independent shorter target times out', async t => {
        t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: 0 });
        const service = monitorWithApi({
            getNamespacedCustomObject: async () => ({ status: { conditions: [{ type: 'Reconciling', status: 'True' }] } }),
            listNamespacedSecret: async () => ({
                items: [
                    {
                        metadata: { labels: { version: '2', status: Date.now() >= 15000 ? 'deployed' : 'pending-upgrade' } },
                        data: { release: 'release' }
                    }
                ]
            })
        });
        const short = service.watchDeployment(cluster, target('flux', 10), callbacks);
        const shortFailure = assert.rejects(short, /after 10s/);
        let longFinished = false;
        const long = service.watchDeployment({ ...cluster, id: 2 } as ClusterEntity, target('plain', 20), callbacks).then(() => {
            longFinished = true;
        });
        await flush();
        for (let i = 0; i < 2; i++) {
            t.mock.timers.tick(5000);
            await flush();
        }
        await shortFailure;
        assert.equal(longFinished, false);
        t.mock.timers.tick(5000);
        await long;
        assert.equal(longFinished, true);
    });

    for (const helmType of ['flux', 'plain'] as const) {
        for (const detectRevision of [false, true]) {
            it(`expires the ${helmType} budget during a stalled ${detectRevision ? 'revision detection' : 'readiness'} request`, async t => {
                t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: 0 });
                const stalled = () => new Promise<never>(() => {});
                const service = monitorWithApi({ getNamespacedCustomObject: stalled, listNamespacedSecret: stalled });
                const monitoring = service.watchDeployment(
                    cluster,
                    target(helmType, 5),
                    callbacks,
                    detectRevision ? { fluxRevision: 'old', plainVersion: 1 } : undefined
                );
                const failed = assert.rejects(monitoring, /Timeout waiting for .* after 5s/);
                await flush();
                t.mock.timers.tick(5000);
                await failed;
                assert.equal(Date.now(), 5000);
            });
        }

        it(`does not accept a ${helmType} success returned after the budget expires`, async t => {
            t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: 0 });
            const api = {
                getNamespacedCustomObject: async () => {
                    t.mock.timers.tick(6000);
                    return { status: { conditions: [{ type: 'Ready', status: 'True' }] } };
                },
                listNamespacedSecret: async () => {
                    t.mock.timers.tick(6000);
                    return { items: [{ metadata: { labels: { status: 'deployed' } }, data: { release: 'release' } }] };
                }
            };
            const service = monitorWithApi(api);
            await assert.rejects(service.watchDeployment(cluster, target(helmType, 5), callbacks), /Timeout waiting for .* after 5s/);
        });

        it(`uses one ${helmType} budget across revision detection and readiness`, async t => {
            t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: 0 });
            const service = monitorWithApi({
                getNamespacedCustomObject: async () => ({
                    status: { lastAttemptedRevision: Date.now() >= 5000 ? 'new' : 'old', conditions: [{ type: 'Reconciling', status: 'True' }] }
                }),
                listNamespacedSecret: async () => ({
                    items: [
                        { metadata: { labels: { version: Date.now() >= 5000 ? '2' : '1', status: 'pending-upgrade' } }, data: { release: 'release' } }
                    ]
                })
            });
            const monitoring = service.watchDeployment(cluster, target(helmType, 10), callbacks, { fluxRevision: 'old', plainVersion: 1 });
            const failed = assert.rejects(monitoring, /after 10s/);
            await flush();
            t.mock.timers.tick(5000);
            await flush();
            t.mock.timers.tick(5000);
            await failed;
        });

        it(`reports the ${helmType} target budget when revision detection times out`, async t => {
            t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: 0 });
            const service = monitorWithApi({
                getNamespacedCustomObject: async () => ({ status: { lastAttemptedRevision: 'old' } }),
                listNamespacedSecret: async () => ({ items: [] })
            });
            const monitoring = service.watchDeployment(cluster, target(helmType, 5), callbacks, { fluxRevision: 'old', plainVersion: 1 });
            const failed = assert.rejects(monitoring, /Timeout waiting for .* after 5s/);
            await flush();
            t.mock.timers.tick(5000);
            await failed;
        });
    }

    it('aborts the Kubernetes transport when a polling request exhausts the budget', async t => {
        t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: 0 });
        let signal: AbortSignal | undefined;
        const api = new k8s.CustomObjectsApi(
            k8s.createConfiguration({
                baseServer: new k8s.ServerConfiguration(cluster.apiUrl, {}),
                authMethods: {
                    default: {
                        getName: () => 'test-auth',
                        applySecurityAuthentication: async request => request.setHeaderParam('Authorization', 'Bearer test-token')
                    }
                },
                httpApi: {
                    send: request => {
                        assert.equal(request.getHeaders().Authorization, 'Bearer test-token');
                        signal = request.getSignal();
                        return new k8s.Observable(
                            new Promise<k8s.ResponseContext>((_resolve, reject) => {
                                signal?.addEventListener('abort', () => reject(new Error('aborted')), { once: true });
                            })
                        );
                    }
                }
            })
        );
        const service = monitorWithApi(api);
        const monitoring = service.watchDeployment(cluster, target('flux', 5), callbacks);
        const failed = assert.rejects(monitoring, /after 5s/);
        await flush();
        assert.equal(signal?.aborted, false);
        t.mock.timers.tick(5000);
        await failed;
        assert.equal(signal?.aborted, true);
    });

    it('retries a stalled request while the target still has budget', async t => {
        t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: 0 });
        let requests = 0;
        const service = monitorWithApi({
            getNamespacedCustomObject: () => {
                requests++;
                if (requests === 1) return new Promise<never>(() => {});
                return Promise.resolve({ status: { conditions: [{ type: 'Ready', status: 'True' }] } });
            }
        });
        const monitoring = service.watchDeployment(cluster, target('flux', 60), callbacks);
        await flush();
        t.mock.timers.tick(30000);
        await flush();
        t.mock.timers.tick(5000);
        await monitoring;
        assert.equal(requests, 2);
    });

    it('does not overshoot a short budget by sleeping for the full polling interval', async t => {
        t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: 0 });
        const service = monitorWithApi({ getNamespacedCustomObject: async () => ({ status: {} }) });
        const monitoring = service.watchDeployment(cluster, target('flux', 1), callbacks);
        const failed = assert.rejects(monitoring, /after 1s/);
        await flush();
        t.mock.timers.tick(1000);
        await failed;
        assert.equal(Date.now(), 1000);
    });

    it('rejects invalid snapshot budgets before polling Kubernetes', async () => {
        const service = monitorWithApi({});
        for (const budget of [0, -1, 1.5, NaN, Infinity, 2147483648]) {
            await assert.rejects(service.watchDeployment(cluster, target('flux', budget), callbacks), /Invalid deployment target monitor timeout/);
        }
    });
});

describe('K8sMonitorService unchanged chart verification', () => {
    it('matches Flux revisions the way Flux rewrites chart versions', () => {
        const digest = '0a1b2c3d4e5f';
        assert.equal(fluxRevisionMatchesChartVersion('1.2.3', '1.2.3'), true);
        assert.equal(fluxRevisionMatchesChartVersion('1.0.0+aaa', '1.0.0+aaa'), true);
        // reconcileStrategy Revision / OCI chartRef / valuesFiles replace build metadata
        assert.equal(fluxRevisionMatchesChartVersion(`1.2.3+${digest}`, '1.2.3'), true);
        assert.equal(fluxRevisionMatchesChartVersion(`1.2.3+${digest}.4`, '1.2.3'), true);
        assert.equal(fluxRevisionMatchesChartVersion('1.2.3+4', '1.2.3'), true);
        assert.equal(fluxRevisionMatchesChartVersion(`1.2.3+${digest}`, '1.2.3+build'), true);
        // semver normalization drops a leading v and pads missing parts
        assert.equal(fluxRevisionMatchesChartVersion(`1.2.3+${digest}`, 'v1.2.3'), true);
        assert.equal(fluxRevisionMatchesChartVersion('1.2.0+4', '1.2'), true);
        assert.equal(fluxRevisionMatchesChartVersion(`1.2.3-rc.1+${digest}`, 'v1.2.3-rc.1'), true);
        // versions that differ only in user build metadata are different deploys
        assert.equal(fluxRevisionMatchesChartVersion('1.0.0+aaa', '1.0.0+bbb'), false);
        assert.equal(fluxRevisionMatchesChartVersion('0.0.0+3f2a9c1', '0.0.0+9e8d7c6'), false);
        assert.equal(fluxRevisionMatchesChartVersion('1.0.0', '1.0.0+bbb'), false);
        assert.equal(fluxRevisionMatchesChartVersion('1.2.30', '1.2.3'), false);
        assert.equal(fluxRevisionMatchesChartVersion('1.2.3-rc.1', '1.2.3'), false);
        assert.equal(fluxRevisionMatchesChartVersion(undefined, '1.2.3'), false);
    });

    it('decodes the chart version from a Helm release secret', () => {
        assert.equal(decodeHelmReleaseChartVersion(helmReleaseData('1.2.3')), '1.2.3');
        assert.equal(decodeHelmReleaseChartVersion('not-a-release'), undefined);
    });

    it('accepts a v-prefixed deploy version once Flux reports the normalized revision', async () => {
        const service = monitorWithApi({
            getNamespacedCustomObject: async () => ({
                status: { lastAttemptedRevision: '1.2.3+0a1b2c3d4e5f', conditions: [{ type: 'Ready', status: 'True' }] }
            })
        });
        await service.watchDeployment(cluster, target('flux', 10), callbacks, { expectedChartVersion: 'v1.2.3' });
    });

    it('succeeds immediately when the Flux HelmRelease is already at the expected version and Ready', async () => {
        const service = monitorWithApi({
            getNamespacedCustomObject: async () => ({
                status: { lastAttemptedRevision: '1.2.3+0a1b2c3d4e5f', conditions: [{ type: 'Ready', status: 'True' }] }
            })
        });
        await service.watchDeployment(cluster, target('flux', 10), callbacks, { expectedChartVersion: '1.2.3' });
    });

    it('waits for the Flux HelmRelease to reach the expected version before checking readiness', async t => {
        t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: 0 });
        const service = monitorWithApi({
            getNamespacedCustomObject: async () => ({
                status: {
                    lastAttemptedRevision: Date.now() >= 5000 ? '1.2.3' : '1.2.2',
                    conditions: [{ type: 'Ready', status: 'True' }]
                }
            })
        });
        let finished = false;
        const monitoring = service
            .watchDeployment(cluster, target('flux', 60), callbacks, { expectedChartVersion: '1.2.3' })
            .then(() => (finished = true));
        await flush();
        assert.equal(finished, false);
        t.mock.timers.tick(5000);
        await monitoring;
        assert.equal(finished, true);
    });

    it('times out when the Flux HelmRelease never reaches the expected version', async t => {
        t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: 0 });
        const service = monitorWithApi({
            getNamespacedCustomObject: async () => ({
                status: { lastAttemptedRevision: '1.2.2', conditions: [{ type: 'Ready', status: 'True' }] }
            })
        });
        const monitoring = service.watchDeployment(cluster, target('flux', 5), callbacks, { expectedChartVersion: '1.2.3' });
        const failed = assert.rejects(monitoring, /reach chart version 1\.2\.3 \(current: 1\.2\.2\) after 5s/);
        await flush();
        t.mock.timers.tick(5000);
        await failed;
    });

    it('fails when the Flux HelmRelease is at the expected version but has failed', async () => {
        const service = monitorWithApi({
            getNamespacedCustomObject: async () => ({
                status: { lastAttemptedRevision: '1.2.3', conditions: [{ type: 'Ready', status: 'False', message: 'upgrade retries exhausted' }] }
            })
        });
        await assert.rejects(
            service.watchDeployment(cluster, target('flux', 10), callbacks, { expectedChartVersion: '1.2.3' }),
            /HelmRelease failed: upgrade retries exhausted/
        );
    });

    it('accepts a deployed plain Helm release at the expected chart version', async () => {
        const service = monitorWithApi({
            listNamespacedSecret: async () => ({
                items: [{ metadata: { labels: { version: '4', status: 'deployed' } }, data: { release: helmReleaseData('1.2.3') } }]
            })
        });
        await service.watchDeployment(cluster, target('plain', 10), callbacks, { expectedChartVersion: '1.2.3' });
    });

    it('does not accept a plain Helm release whose chart version differs only in build metadata', async t => {
        t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: 0 });
        const service = monitorWithApi({
            listNamespacedSecret: async () => ({
                items: [{ metadata: { labels: { version: '3', status: 'deployed' } }, data: { release: helmReleaseData('1.0.0+aaa') } }]
            })
        });
        const monitoring = service.watchDeployment(cluster, target('plain', 5), callbacks, { expectedChartVersion: '1.0.0+bbb' });
        const failed = assert.rejects(monitoring, /to reach chart version 1\.0\.0\+bbb after 5s/);
        await flush();
        t.mock.timers.tick(5000);
        await failed;
    });

    it('does not accept a deployed plain Helm release at an older chart version', async t => {
        t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: 0 });
        const service = monitorWithApi({
            listNamespacedSecret: async () => ({
                items: [{ metadata: { labels: { version: '3', status: 'deployed' } }, data: { release: helmReleaseData('1.2.2') } }]
            })
        });
        const monitoring = service.watchDeployment(cluster, target('plain', 5), callbacks, { expectedChartVersion: '1.2.3' });
        const failed = assert.rejects(monitoring, /to reach chart version 1\.2\.3 after 5s/);
        await flush();
        t.mock.timers.tick(5000);
        await failed;
    });
});
