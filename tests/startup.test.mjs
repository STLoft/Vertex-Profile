import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import vm from 'node:vm';

const source = await readFile(new URL('../index.js', import.meta.url), 'utf8');

function boot({ mode = 'express', api = 'vertexai', saved = true, ready = false, secretId = 'profile-key', model = '' } = {}) {
    const listeners = new Map();
    const pending = [];
    const eventTypes = {
        APP_READY: 'ready', CONNECTION_PROFILE_LOADED: 'loaded', CHAT_COMPLETION_SETTINGS_READY: 'request',
        CONNECTION_PROFILE_CREATED: 'created', CONNECTION_PROFILE_UPDATED: 'updated',
        CONNECTION_PROFILE_DELETED: 'deleted',
    };
    const profile = { id: 'a', name: 'Vertex A', api: 'vertexai', mode: 'cc', model: 'gemini-custom', 'secret-id': 'legacy-key' };
    const data = { mode, region: 'global', expressProjectId: 'project-a', secretId };
    const settings = {
        connectionManager: { profiles: [profile], selectedProfile: profile.id },
        vertexAuthPerProfile: { profiles: saved ? { [profile.id]: data } : {} },
    };
    const oai = {
        chat_completion_source: api, vertexai_auth_mode: 'express', vertexai_model: model,
        vertexai_region: 'us-central1', vertexai_express_project_id: 'stale-project',
    };
    const calls = [];
    const values = new Map();
    const elements = new Map();
    const eventSource = {
        on(event, callback) {
            if (!listeners.has(event)) listeners.set(event, []);
            listeners.get(event).push(callback);
            // SillyTavern replays APP_READY for extensions loaded after startup.
            if (event === eventTypes.APP_READY && ready) pending.push(callback());
        },
        async emit(event, ...args) {
            for (const callback of listeners.get(event) ?? []) await callback(...args);
        },
    };
    const context = {
        mainApi: 'openai', extensionSettings: settings, chatCompletionSettings: oai, eventSource, eventTypes,
        saveSettingsDebounced() { calls.push({ type: 'save' }); },
        SlashCommandParser: { commands: { 'secret-id': {
            async callback(args, id) {
                calls.push({ type: 'secret', key: args.key, id, settings: { ...oai } });
                if (id) $('#main_api').trigger('change'); // Core rotates and reconnects.
                return id || 'active-key';
            },
        } } },
    };
    function $(selector) {
        if (!elements.has(selector)) {
            const element = {
                length: 1,
                val(value) {
                    if (arguments.length === 0) return values.get(selector);
                    values.set(selector, value);
                    return this;
                },
                trigger(event) { calls.push({ type: 'trigger', selector, event }); return this; },
                on() { return this; },
                append() { return this; },
                html(value) { values.set(selector, value); return this; },
            };
            elements.set(selector, element);
        }
        return elements.get(selector);
    }
    const modelSelect = {
        options: [{ value: 'gemini-built-in' }], _value: '',
        get value() { return this._value; },
        set value(value) { this._value = this.options.some(option => option.value === value) ? value : ''; },
        appendChild(option) { this.options.push(option); },
        dispatchEvent(event) {
            // Match core onModelChange and Custom Models' native change listener.
            oai.vertexai_model = this.value;
            settings.customModels = { vertexai_model: this.value };
            calls.push({ type: 'model', event: event.type, model: this.value });
        },
    };
    vm.runInNewContext(source, {
        SillyTavern: { getContext: () => context }, $, jQuery: callback => callback(), console,
        document: {
            getElementById: id => id === 'model_vertexai_select' ? modelSelect : null,
            createElement: () => ({}),
        },
        Event: class Event { constructor(type) { this.type = type; } },
        toastr: Object.fromEntries(['info', 'success', 'warning'].map(level =>
            [level, message => calls.push({ type: 'toast', level, message })])),
    });
    return { context, settings, oai, calls, values, profile, data, modelSelect,
        ready: async () => {
            if (!ready) await eventSource.emit(eventTypes.APP_READY);
            await Promise.all(pending);
        },
        load: name => eventSource.emit(eventTypes.CONNECTION_PROFILE_LOADED, name),
        request: payload => eventSource.emit(eventTypes.CHAT_COMPLETION_SETTINGS_READY, payload),
    };
}

test('startup restores the selected Express profile without a profile-switch event', async () => {
    const app = boot();
    const savedBefore = JSON.stringify(app.settings.vertexAuthPerProfile);
    assert.equal(app.calls.length, 0, 'wait for settings, secret commands and core UI to be ready');
    await app.ready();
    assert.equal(app.oai.vertexai_express_project_id, 'project-a');
    assert.equal(app.oai.vertexai_region, 'global');
    assert.equal(app.values.get('#vertexai_express_project_id'), 'project-a');
    const secret = app.calls.find(call => call.type === 'secret');
    assert.equal(secret.key, 'api_key_vertexai');
    assert.equal(secret.id, 'profile-key');
    assert.equal(secret.settings.vertexai_express_project_id, 'project-a', 'restore before reconnecting');
    assert.ok(app.calls.some(call => call.selector === '#main_api' && call.event === 'change'));
    assert.equal(app.calls.some(call => call.type === 'toast'), false, 'startup is silent');
    assert.equal(JSON.stringify(app.settings.vertexAuthPerProfile), savedBefore);
});

test('startup restores Full mode and selects its service-account key', async () => {
    const app = boot({ mode: 'full' });
    await app.ready();
    assert.equal(app.oai.vertexai_auth_mode, 'full');
    const secret = app.calls.find(call => call.type === 'secret');
    assert.equal(secret.key, 'vertexai_service_account_json');
    assert.equal(secret.settings.vertexai_auth_mode, 'full');
    assert.equal(app.oai.vertexai_express_project_id, 'stale-project');
});

test('startup reads the final selected profile after application settings finish loading', async () => {
    const app = boot();
    app.settings.connectionManager.profiles.push({ id: 'b', name: 'Vertex B' });
    app.settings.vertexAuthPerProfile.profiles.b = {
        mode: 'express', region: 'europe-west1', expressProjectId: 'project-b', secretId: 'key-b',
    };
    app.settings.connectionManager.selectedProfile = 'b';
    await app.ready();
    assert.equal(app.oai.vertexai_express_project_id, 'project-b');
    assert.equal(app.calls.find(call => call.type === 'secret').id, 'key-b');
});

test('late-loaded extensions also restore through the replayed APP_READY event', async () => {
    const app = boot({ ready: true });
    await app.ready();
    assert.equal(app.oai.vertexai_express_project_id, 'project-a');
});

for (const scenario of ['other API', 'unsaved profile', 'no selection']) {
    test(`startup leaves settings and keys alone for ${scenario}`, async () => {
        const app = boot({ api: scenario === 'other API' ? 'makersuite' : 'vertexai', saved: scenario !== 'unsaved profile' });
        if (scenario === 'no selection') app.settings.connectionManager.selectedProfile = null;
        const before = JSON.stringify(app.oai);
        await app.ready();
        assert.equal(JSON.stringify(app.oai), before);
        assert.equal(app.calls.length, 0);
    });
}

test('normal profile loading still restores saved settings and displays its notification', async () => {
    const app = boot();
    await app.load(app.profile.name);
    assert.equal(app.oai.vertexai_express_project_id, 'project-a');
    assert.equal(app.calls.filter(call => call.type === 'toast').length, 1);
});

test('Express profiles with no saved key retain the connection-manager key fallback', async () => {
    const app = boot({ secretId: '' });
    await app.ready();
    assert.equal(app.calls.find(call => call.type === 'secret').id, 'legacy-key');
});

test('profiles without a key still request reconnection after restoring settings', async () => {
    const app = boot({ secretId: '' });
    delete app.profile['secret-id'];
    await app.ready();
    assert.equal(app.oai.vertexai_express_project_id, 'project-a');
    assert.ok(app.calls.some(call => call.selector === '#main_api' && call.event === 'change'));
});

test('startup repairs a blank model before reconnecting even before Custom Models adds its option', async () => {
    const app = boot();
    await app.ready();
    assert.equal(app.oai.vertexai_model, 'gemini-custom');
    assert.equal(app.modelSelect.value, 'gemini-custom');
    assert.equal(app.settings.customModels.vertexai_model, 'gemini-custom');
    assert.equal(app.calls.find(call => call.type === 'secret').settings.vertexai_model, 'gemini-custom');
    assert.equal(app.modelSelect.options.filter(option => option.value === 'gemini-custom').length, 1);
});

test('startup preserves a concrete manual model instead of replacing it with the profile model', async () => {
    const app = boot({ model: 'gemini-manual' });
    await app.ready();
    assert.equal(app.oai.vertexai_model, 'gemini-manual');
    assert.equal(app.modelSelect.value, 'gemini-manual');
});

test('a model cleared after startup is repaired in the outgoing request', async () => {
    const app = boot();
    await app.ready();
    app.oai.vertexai_model = '';
    app.modelSelect.value = '';
    const payload = { chat_completion_source: 'vertexai', model: '' };
    await app.request(payload);
    assert.equal(payload.model, 'gemini-custom');
    assert.equal(app.oai.vertexai_model, 'gemini-custom');
    assert.equal(app.modelSelect.options.filter(option => option.value === 'gemini-custom').length, 1);
});

test('request repair does not replace an explicit request model or another provider', async () => {
    const app = boot();
    const vertex = { chat_completion_source: 'vertexai', model: 'gemini-extension' };
    const other = { chat_completion_source: 'custom', model: '' };
    await app.request(vertex);
    await app.request(other);
    assert.equal(vertex.model, 'gemini-extension');
    assert.equal(other.model, '');
    assert.equal(app.calls.length, 0);
});

test('an excluded model or non-Vertex selected profile is not used to guess a model', async () => {
    for (const excluded of [true, false]) {
        const app = boot();
        if (excluded) app.profile.exclude = ['model'];
        else app.profile.api = 'custom';
        await app.ready();
        assert.equal(app.oai.vertexai_model, '');
        assert.equal(app.modelSelect.options.length, 1);
    }
});
