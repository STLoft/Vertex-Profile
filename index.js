// Vertex Auth Per Profile
// 연결 프로필마다 Vertex AI 인증 모드(Express/Full), 리전, 키를 프리셋과 무관하게 따로 저장·적용한다.

const MODULE = 'vertexAuthPerProfile';
const KEY_EXPRESS = 'api_key_vertexai';
const KEY_FULL = 'vertexai_service_account_json';

function ctx() {
    return SillyTavern.getContext();
}

function store() {
    const s = ctx().extensionSettings;
    s[MODULE] = s[MODULE] || { profiles: {} };
    s[MODULE].profiles = s[MODULE].profiles || {};
    return s[MODULE];
}

function getProfiles() {
    return ctx().extensionSettings.connectionManager?.profiles ?? [];
}

function getSelectedProfile() {
    const cm = ctx().extensionSettings.connectionManager;
    return getProfiles().find(p => p.id === cm?.selectedProfile) ?? null;
}

function isVertex() {
    return ctx().chatCompletionSettings.chat_completion_source === 'vertexai';
}

/** 현재 화면의 Vertex 설정을 프로필에 저장 */
async function saveCurrentToProfile(profile, { silent = false } = {}) {
    if (!profile) {
        if (!silent) toastr.warning('선택된 연결 프로필이 없습니다.');
        return;
    }
    if (!isVertex()) {
        if (!silent) toastr.warning('현재 API 소스가 Google Vertex AI가 아닙니다.');
        return;
    }
    const oai = ctx().chatCompletionSettings;
    const mode = oai.vertexai_auth_mode === 'full' ? 'full' : 'express';
    const key = mode === 'full' ? KEY_FULL : KEY_EXPRESS;

    // 해당 모드의 현재 활성 키 ID
    let secretId = '';
    try {
        secretId = await ctx().SlashCommandParser.commands['secret-id']
            .callback({ quiet: 'true', key }, '') || '';
    } catch (e) {
        console.warn(`[${MODULE}] 활성 키 조회 실패`, e);
    }

    store().profiles[profile.id] = {
        mode,
        region: oai.vertexai_region ?? '',
        expressProjectId: oai.vertexai_express_project_id ?? '',
        secretId,
    };
    ctx().saveSettingsDebounced();
    renderList();
    if (!silent) toastr.success(`"${profile.name}" → ${mode === 'full' ? '풀(서비스 계정)' : '익스프레스'} 저장됨`);
}

/** 프로필 로드 시 저장된 설정 적용 */
async function applyToProfile(profileName) {
    const profile = getProfiles().find(p => p.name === profileName);
    if (!profile) return;
    const data = store().profiles[profile.id];
    if (!data || !isVertex()) return;

    const oai = ctx().chatCompletionSettings;

    // 인증 모드
    oai.vertexai_auth_mode = data.mode;
    $('#vertexai_auth_mode').val(data.mode).trigger('change');

    // 리전 / 익스프레스 프로젝트 ID
    if (data.region) {
        oai.vertexai_region = data.region;
        $('#vertexai_region').val(data.region);
    }
    if (data.mode === 'express') {
        oai.vertexai_express_project_id = data.expressProjectId ?? '';
        $('#vertexai_express_project_id').val(oai.vertexai_express_project_id);
    }

    // 키: 올바른 저장소(익스프레스/서비스 계정)에서 활성화
    const key = data.mode === 'full' ? KEY_FULL : KEY_EXPRESS;
    const secretId = data.secretId || (data.mode === 'express' ? profile['secret-id'] : '');
    if (secretId) {
        try {
            // rotate 시 자동으로 재연결됨
            await ctx().SlashCommandParser.commands['secret-id']
                .callback({ quiet: 'true', key }, secretId);
        } catch (e) {
            console.warn(`[${MODULE}] 키 적용 실패`, e);
        }
    } else {
        $('#main_api').trigger('change');
    }

    ctx().saveSettingsDebounced();
    toastr.info(`Vertex: ${data.mode === 'full' ? '풀(서비스 계정)' : '익스프레스'} 모드 적용`, '', { timeOut: 1500 });
}

function esc(t) {
    return String(t).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

function renderList() {
    const list = $('#vapp_list');
    if (!list.length) return;
    const profiles = getProfiles();
    const saved = store().profiles;
    const rows = profiles
        .filter(p => saved[p.id])
        .map(p => {
            const d = saved[p.id];
            const label = d.mode === 'full' ? '풀' : '익스프레스';
            return `<div class="vapp_row">
                <span class="vapp_name">${esc(p.name)} — <b>${label}</b>${d.region ? ` (${esc(d.region)})` : ''}</span>
                <div class="menu_button menu_button_icon vapp_del" data-id="${p.id}" title="삭제"><i class="fa-solid fa-trash"></i></div>
            </div>`;
        });
    list.html(rows.length ? rows.join('') : '<small class="vapp_empty">저장된 프로필이 없습니다.</small>');
}

function addUi() {
    const html = `
    <div class="vapp_settings inline-drawer">
        <div class="inline-drawer-toggle inline-drawer-header">
            <b>Vertex Profile</b>
            <div class="inline-drawer-icon fa-solid fa-circle-chevron-down down"></div>
        </div>
        <div class="inline-drawer-content">
            <small class="vapp_desc">연결 프로필마다 Vertex 인증 모드/리전/키를 따로 기억합니다. 프로필 생성·업데이트 시 자동 저장됩니다.</small>
            <div class="vapp_actions">
                <div class="menu_button menu_button_icon" id="vapp_save">
                    <i class="fa-solid fa-floppy-disk"></i>
                    <span>현재 설정을 선택된 프로필에 저장</span>
                </div>
            </div>
            <div id="vapp_list"></div>
        </div>
    </div>`;
    $('#extensions_settings2').append(html);
    $('#vapp_save').on('click', () => saveCurrentToProfile(getSelectedProfile()));
    $('#vapp_list').on('click', '.vapp_del', function () {
        delete store().profiles[$(this).data('id')];
        ctx().saveSettingsDebounced();
        renderList();
    });
    renderList();
}

jQuery(() => {
    const { eventSource, eventTypes } = ctx();
    store();
    addUi();

    eventSource.on(eventTypes.CONNECTION_PROFILE_CREATED, (profile) => saveCurrentToProfile(profile, { silent: true }));
    eventSource.on(eventTypes.CONNECTION_PROFILE_UPDATED, (_old, profile) => saveCurrentToProfile(profile, { silent: true }));
    eventSource.on(eventTypes.CONNECTION_PROFILE_DELETED, (profile) => {
        delete store().profiles[profile?.id];
        ctx().saveSettingsDebounced();
        renderList();
    });
    eventSource.on(eventTypes.CONNECTION_PROFILE_LOADED, (name) => applyToProfile(name));
});
