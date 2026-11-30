import { Crypto } from '@zyno-io/ts-server-foundation';
import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { describe, it, beforeEach, afterEach } from 'node:test';
import { simpleGit } from 'simple-git';

import { AppConfig } from '../../config';
import { IacEntity } from '../../entities/iac.entity';
import { ChartService } from '../../services/chart.service';
import { IacRepoService } from '../../services/iac-repo.service';

describe('IacRepoService', () => {
    let service: IacRepoService;
    let tempDir: string;
    let bareRepoPath: string;
    let mockIac: IacEntity;

    beforeEach(async () => {
        tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'iac-test-'));

        // Create a bare repo to simulate remote
        bareRepoPath = path.join(tempDir, 'remote.git');
        await simpleGit().raw(['init', '--bare', '--initial-branch=main', bareRepoPath]);

        // Create an initial commit in a temp clone so the bare repo has a branch
        const initClonePath = path.join(tempDir, 'init-clone');
        await simpleGit().clone(bareRepoPath, initClonePath);
        const initGit = simpleGit(initClonePath);
        await initGit.addConfig('user.name', 'DAG tests');
        await initGit.addConfig('user.email', 'dag-tests@example.invalid');
        await initGit.addConfig('commit.gpgsign', 'false');
        fs.writeFileSync(path.join(initClonePath, 'README.md'), '# IAC Repo');
        await initGit.add('.');
        await initGit.commit('Initial commit');
        await initGit.push('origin', 'main');

        const config = new AppConfig();
        config.DATA_DIR = path.join(tempDir, 'data');

        const chartService = new ChartService();
        const logger = { log: () => {}, warn: () => {}, error: () => {} } as any;

        service = new IacRepoService(config, chartService, logger);

        mockIac = {
            id: 1,
            name: 'test-iac',
            repoUrl: bareRepoPath,
            accessToken: ''
        } as IacEntity;
    });

    afterEach(() => {
        fs.rmSync(tempDir, { recursive: true, force: true });
    });

    it('should clone repo on first call', async () => {
        const localPath = await service.ensureRepo(mockIac);
        assert.ok(fs.existsSync(path.join(localPath, '.git')));
        assert.ok(fs.existsSync(path.join(localPath, 'README.md')));
    });

    it('should fetch and reset on subsequent calls', async () => {
        const localPath = await service.ensureRepo(mockIac);
        fs.writeFileSync(path.join(localPath, 'local-only.txt'), 'should be removed');

        const localPath2 = await service.ensureRepo(mockIac);
        assert.equal(localPath2, localPath);
        assert.ok(!fs.existsSync(path.join(localPath2, 'local-only.txt')));
    });

    it('should commit and push changes', async () => {
        const localPath = await service.ensureRepo(mockIac);
        const localGit = simpleGit(localPath);
        await localGit.addConfig('user.name', 'DAG tests');
        await localGit.addConfig('user.email', 'dag-tests@example.invalid');
        await localGit.addConfig('commit.gpgsign', 'false');

        fs.mkdirSync(path.join(localPath, 'charts', 'my-app'), { recursive: true });
        fs.writeFileSync(path.join(localPath, 'charts', 'my-app', 'Chart.yaml'), 'apiVersion: v2');

        const { commitSha: sha, changed } = await service.commitAndPush(localPath, mockIac, 'test: add chart', 'charts/my-app');
        assert.equal(changed, true);
        assert.ok(sha);
        assert.ok(sha.length > 6);

        const verifyClone = path.join(tempDir, 'verify');
        await simpleGit().clone(bareRepoPath, verifyClone);
        assert.ok(fs.existsSync(path.join(verifyClone, 'charts', 'my-app', 'Chart.yaml')));
    });

    it('should pass HTTP authentication and identity to git without persisting credentials', async t => {
        const localPath = await service.ensureRepo(mockIac);
        const accessToken = 'test-iac-access-token';
        t.mock.method(Crypto, 'decrypt', () => accessToken);
        const httpIac = {
            ...mockIac,
            repoUrl: 'https://git.example.invalid/iac.git',
            accessToken: 'enc:test-ciphertext'
        } as IacEntity;

        const git = await service['createAuthGit'](localPath, httpIac);
        const header = await git.raw(['config', '--get', 'http.extraHeader']);
        const identity = await git.raw(['var', 'GIT_AUTHOR_IDENT']);
        const basicAuth = Buffer.from(`token:${accessToken}`).toString('base64');
        assert.equal(header.trim(), `Authorization: Basic ${basicAuth}`);
        assert.match(identity, /^DAG <dag@automated>/);

        const config = fs.readFileSync(path.join(localPath, '.git', 'config'), 'utf8');
        assert.ok(!config.includes('Authorization'));
        assert.ok(!config.includes(accessToken));
        assert.ok(!config.includes(basicAuth));
    });

    it('reuses the original chart commit on an identical retry after the IaC branch advances', async () => {
        const branch = 'production';
        const otherGit = simpleGit(path.join(tempDir, 'init-clone'));
        await otherGit.checkoutLocalBranch(branch);
        await otherGit.push('origin', branch);

        const localPath = await service.ensureRepo(mockIac, branch);
        const localGit = simpleGit(localPath);
        await localGit.addConfig('user.name', 'DAG tests');
        await localGit.addConfig('user.email', 'dag-tests@example.invalid');
        await localGit.addConfig('commit.gpgsign', 'false');

        const chartPath = 'charts/my-[app]';
        const chartDir = path.join(localPath, chartPath);
        fs.mkdirSync(chartDir, { recursive: true });
        fs.writeFileSync(path.join(chartDir, 'Chart.yaml'), 'apiVersion: v2');
        const first = await service.commitAndPush(localPath, mockIac, 'test: add chart', chartPath, branch);
        assert.equal(first.changed, true);

        await otherGit.pull('origin', branch, ['--ff-only']);
        const otherChartDir = path.join(tempDir, 'init-clone', 'charts', 'my-a');
        fs.mkdirSync(otherChartDir, { recursive: true });
        fs.writeFileSync(path.join(otherChartDir, 'Chart.yaml'), 'apiVersion: v2');
        await otherGit.add('.');
        await otherGit.commit('test: add another chart');
        await otherGit.push('origin', branch);
        const advancedHead = await otherGit.revparse(['HEAD']);
        assert.notEqual(advancedHead, first.commitSha);

        const retryPath = await service.ensureRepo(mockIac, branch);
        fs.writeFileSync(path.join(retryPath, chartPath, 'Chart.yaml'), 'apiVersion: v2');
        const retry = await service.commitAndPush(retryPath, mockIac, 'test: re-deploy chart', chartPath, branch);

        assert.deepEqual(retry, { commitSha: first.commitSha, changed: false });
        const remoteHead = await simpleGit(bareRepoPath).revparse([branch]);
        assert.equal(remoteHead, advancedHead);
    });

    it('leaves the commit SHA empty when an unchanged chart path has no history', async () => {
        const localPath = await service.ensureRepo(mockIac);
        const result = await service.commitAndPush(localPath, mockIac, 'test: re-deploy chart', 'charts/missing');
        assert.deepEqual(result, { commitSha: null, changed: false });
    });
});
