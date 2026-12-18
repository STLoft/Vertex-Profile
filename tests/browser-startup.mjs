// Local integration check against the installed ST + Custom Models sources.
// PLAYWRIGHT_MODULE may point to an existing Playwright installation.
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';

const { chromium } = await import(process.env.PLAYWRIGHT_MODULE ? pathToFileURL(process.env.PLAYWRIGHT_MODULE).href : 'playwright');
const [extension, customModels, jquery, core] = await Promise.all([
    readFile(new URL('../index.js', import.meta.url), 'utf8'),
    readFile(new URL('../../SillyTavern-CustomModels/index.js', import.meta.url), 'utf8'),
    readFile(new URL('../../../../../lib/jquery-3.5.1.min.js', import.meta.url), 'utf8'),
    readFile(new URL('../../../../openai.js', import.meta.url), 'utf8'),
]);
// Execute the real ST Vertex branch with native select semantics and jQuery.
const modelBranch = core.match(/if \(\$\(this\)\.is\('#model_vertexai_select'\)\) \{[\s\S]*?\n    \}/)?.[0];
assert.ok(modelBranch, 'installed ST Vertex model handler found');
// Only replace module wiring and the unused popup service in Custom Models.
const customScript = customModels
    .replace(/^import .*;\r?\n/gm, '')
    .replace(/let popupCaller;[\s\S]*?\nfunction saveSettings/, 'const popupCaller = () => {}; const popupType = {}; const popupResult = {};\nfunction saveSettings');
const browser = await chromium.launch({ headless: true, channel: process.env.PLAYWRIGHT_CHANNEL || 'chrome' });
try {
    for (const fixed of [false, true]) {
        const page = await browser.newPage();
        await page.route('**/*', route => route.abort());
        const errors = [];
        page.on('pageerror', error => errors.push(error.message));
        await page.setContent('<div><h4>Model</h4><select id="model_vertexai_select"><option value="builtin">builtin</option></select></div><div id="extensions_settings2"></div>');
        await page.addScriptTag({ content: jquery });
        await page.evaluate(() => {
            window.oai_settings = { chat_completion_source: 'vertexai', vertexai_auth_mode: 'express', vertexai_model: 'gemini-custom' };
            window.extension_settings = {
                connectionManager: { selectedProfile: 'a', profiles: [{ id: 'a', name: 'Vertex A', mode: 'cc', api: 'vertexai', model: 'gemini-custom' }] },
                vertexAuthPerProfile: { profiles: { a: { mode: 'express', region: 'global', expressProjectId: 'test-project', secretId: 'test-key' } } },
                customModels: { provider: { vertexai: ['gemini-custom'] }, vertexai_model: 'gemini-custom' },
            };
            window.saveSettingsDebounced = () => {};
            window.toastr = { info() {}, success() {}, warning() {} };
            window.listeners = new Map();
            window.eventSource = {
                on(name, callback) { const callbacks = listeners.get(name) || []; callbacks.push(callback); listeners.set(name, callbacks); },
                async emit(name, ...args) { for (const callback of listeners.get(name) || []) await callback(...args); },
            };
            window.SillyTavern = { getContext: () => ({
                mainApi: 'openai', extensionSettings: extension_settings, chatCompletionSettings: oai_settings,
                eventSource, eventTypes: { APP_READY: 'ready', CONNECTION_PROFILE_LOADED: 'loaded', CHAT_COMPLETION_SETTINGS_READY: 'request', CONNECTION_PROFILE_CREATED: 'created', CONNECTION_PROFILE_UPDATED: 'updated', CONNECTION_PROFILE_DELETED: 'deleted' },
                saveSettingsDebounced,
                SlashCommandParser: { commands: { 'secret-id': { callback: async () => 'test-key' } } },
            }) };
        });
        await page.addScriptTag({ content: `$('#model_vertexai_select').on('change', function () { let value = String($(this).val() || ''); ${modelBranch} });` });
        await page.addScriptTag({ content: customScript });
        // Core loads its settings before Custom Models' delayed 50 ms scan.
        await page.evaluate(() => {
            $('#model_vertexai_select').val(oai_settings.vertexai_model).trigger('change');
        });
        assert.equal(await page.evaluate(() => oai_settings.vertexai_model), '');
        if (fixed) await page.addScriptTag({ content: extension });
        if (fixed) await page.waitForFunction(() => (listeners.get('ready') || []).length > 0);
        await page.evaluate(() => eventSource.emit('ready'));
        await page.waitForFunction(() => document.querySelector('optgroup[data-stcm-provider="vertexai"]'));
        const state = await page.evaluate(() => ({ model: oai_settings.vertexai_model, selected: document.querySelector('#model_vertexai_select').value }));
        assert.equal(state.selected, 'gemini-custom');
        assert.equal(state.model, fixed ? 'gemini-custom' : '');
        if (fixed) {
            await page.evaluate(() => { oai_settings.vertexai_model = ''; document.querySelector('#model_vertexai_select').value = ''; });
            const outgoing = await page.evaluate(async () => {
                const payload = { chat_completion_source: 'vertexai', model: '' };
                await eventSource.emit('request', payload);
                return { requested: payload.model, stored: oai_settings.vertexai_model, selected: document.querySelector('#model_vertexai_select').value };
            });
            assert.deepEqual(outgoing, { requested: 'gemini-custom', stored: 'gemini-custom', selected: 'gemini-custom' });
        }
        assert.deepEqual(errors, []);
        console.log(fixed ? 'PASS: startup and outgoing request retain the model with Custom Models enabled' : 'REPRODUCED: dropdown shows custom model while ST request model stays empty');
        await page.close();
    }
} finally {
    await browser.close();
}
