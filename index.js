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

/** 늦게 등록되는 커스텀 모델 때문에 비워진 모델 설정과 선택창을 함께 복원한다. */
function restoreVertexModel(profile) {
    if (ctx().mainApi !== 'openai' || !isVertex()) return '';
    if (profile?.mode !== 'cc' || profile.api !== 'vertexai' || profile.exclude?.includes('model')) return '';

    const oai = ctx().chatCompletionSettings;
    // 수동으로 선택한 모델이 있으면 유지하고, 빈 경우에만 연결 프로필을 사용한다.
    const model = String(oai.vertexai_model || profile.model || '').trim();
    if (!model) return '';

    const select = document.getElementById('model_vertexai_select');
    if (!select) return '';
    if (![...select.options].some(option => option.value === model)) {
        const option = document.createElement('option');
        option.value = model;
        option.textContent = model;
        select.appendChild(option);
    }
    if (oai.vertexai_model !== model || select.value !== model) {
        oai.vertexai_model = model;
        select.value = model;
        // 네이티브 이벤트로 ST와 Custom Models의 저장 값을 모두 동기화한다.
        select.dispatchEvent(new Event('change', { bubbles: true }));
        select.value = model;
        oai.vertexai_model = model;
    }
    return model;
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
async function applyToProfile(profileName, { silent = false } = {}) {
    const profile = getProfiles().find(p => p.name === profileName);
    if (!profile) return;
    const data = store().profiles[profile.id];
    if (!data || !isVertex()) return;

    const oai = ctx().chatCompletionSettings;

    // 재연결보다 먼저 모델도 복원해야 빈 모델로 첫 요청이 나가지 않는다.
    restoreVertexModel(profile);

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
    if (!silent) toastr.info(`Vertex: ${data.mode === 'full' ? '풀(서비스 계정)' : '익스프레스'} 모드 적용`, '', { timeOut: 1500 });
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

    // 시작 이후 다른 UI 초기화가 모델을 비워도 실제 요청에 빈 모델을 보내지 않는다.
    eventSource.on(eventTypes.CHAT_COMPLETION_SETTINGS_READY, (payload) => {
        if (payload?.chat_completion_source !== 'vertexai' || String(payload.model ?? '').trim()) return;
        const model = restoreVertexModel(getSelectedProfile());
        if (model) {
            payload.model = model;
            ctx().saveSettingsDebounced();
        }
    });

    // 시작 시 연결 관리자는 선택 상태만 복원하고 PROFILE_LOADED를 발생시키지 않는다.
    // 설정·키·기본 UI가 모두 준비된 뒤 현재 프로필의 인증 설정도 복원한다.
    eventSource.on(eventTypes.APP_READY, async () => {
        renderList();
        const profile = getSelectedProfile();
        if (profile) await applyToProfile(profile.name, { silent: true });
    });
});
