import { registerTools,toolId,FIX_TOOL,CHECK_TOOL } from './catalog.js';
import { createDiagnostics } from './diagnostics.js';
import { deferToPrimary,listPlugins } from './diagnostics-plugins.js';
import { createBridge } from './bridge/client.js';
import { createPreferences } from './bridge/preferences.js';
import { createConnections } from './connections.js';
import { directorStatus } from './director-dock.js';
import { allowed,savingProfile } from './profile.js';
import { createSessionMemory } from './memory/index.js';
import { createCorrections } from './correction/index.js';
import { createUpdater } from './updater.js';

const fail=message=>globalThis.toastr?.error?.(message,'砚台');
function installEntries(show) {
    const menu=document.createElement('div');
    menu.id='tt-workbench-launch';
    menu.className='list-group-item flex-container flexGap5 interactable';
    menu.tabIndex=0;
    menu.setAttribute('role','button');
    menu.innerHTML='<i class="fa-solid fa-feather-pointed" aria-hidden="true"></i><span>砚台 · TT 工作台</span>';
    menu.onclick=show;
    menu.onkeydown=e=>{if (['Enter',' '].includes(e.key)){e.preventDefault();show();}};
    const settings=document.createElement('button');
    settings.className='menu_button menu_button_icon';
    settings.type='button';
    settings.id='tt-workbench-settings';
    settings.textContent='砚台 · 打开工作台';
    settings.onclick=show;
    function attach() {
        const a=document.getElementById('extensionsMenu');
        const b=document.getElementById('extensions_settings2') || document.getElementById('extensions_settings');
        if (a && !menu.isConnected) a.prepend(menu);
        if (b && !settings.isConnected) b.prepend(settings);
        return a && b;
    }
    if (!attach()) {
        const observer=new MutationObserver(()=>{ if (attach()) observer.disconnect(); });
        observer.observe(document.body,{childList:true,subtree:true});
        setTimeout(()=>observer.disconnect(),30000);
    }
}

async function launch() {
    const host=window.__TAURITAVERN__;
    await (host?.ready ?? window.__TAURITAVERN_MAIN_READY__);
    const [extensions,tt]=await Promise.all([import('/scripts/extensions.js'),import('/script.js')]);
    if(window.__ttWorkbenchInstalled || deferToPrimary(extensions)) return;
    window.__ttWorkbenchInstalled=true;
    try {start(extensions,tt);}
    catch(e) {window.__ttWorkbenchInstalled=false;throw e;}
}

function start(extensions,tt) {
    const api=window.__TAURITAVERN__?.api ?? {};
    const context=()=>window.SillyTavern.getContext();
    const busy=()=>Boolean(tt.isGenerating?.() || tt.is_send_press || document.body.dataset.generating==='true');
    let panel,opening,bridgeState={status:'off',message:''};
    const preferences=createPreferences();
    const working=()=>busy() || tt.isChatSaving || tt.canSubmitAgentGuidance?.('x') ||
        directorStatus().busy || diagnostics.isWorking() || corrections.busy;
    const connections=createConnections({api,context,busy:()=>working() || sessionMemory.busy});
    const corrections=createCorrections({api,context,host:tt,connections,extensions,
        busy:()=>busy() || directorStatus().busy || diagnostics.isWorking() || sessionMemory.busy,
        record:(...args)=>diagnostics.record(...args),
        notify:(message,bad)=>{
            if(panel?.visible) panel.toast(message,bad);
            else globalThis.toastr?.[bad?'warning':'info']?.(message,'砚台 · 回复校正',{escapeHtml:true});
        },
    });
    const sessionMemory=createSessionMemory({api,connections,busy:working,
        notify:(message,bad)=>panel?.toast(message,bad),
        environment:profile=>{
            const ids=allowed(profile);
            const facts=['当前在应用内助手，已授权 '+ids.length+' 个砚台工具。'];
            if(ids.includes(toolId('tt_status'))) {
                facts.push(directorStatus().source==='builtin'?'故事导演已内置，各功能默认跟随助手模型，也可独立指定酒馆模型目标；角色主聊天独立。':'故事导演使用独立版。');
            }
            if(ids.includes(toolId('tt_plugins'))) {
                try {
                    const {enabled,total,plugins}=listPlugins(extensions);
                    const labels=plugins.filter(item=>item.enabled).slice(0,12)
                        .map(item=>item.name+(item.version?' '+item.version:'')).join('、');
                    facts.push('第三方扩展启用 '+enabled+'/'+total+'（不代表加载成功）'+
                        (labels?'：'+labels.slice(0,380)+(enabled>12 || labels.length>380?'…':''):'')+'。');
                } catch { /* A missing plugin catalogue should not drop the notes. */ }
            }
            if(ids.includes(toolId('tt_workspace'))) facts.push('资源、连接和显示状态可用 tt_workspace 核对。');
            if(ids.includes(toolId(CHECK_TOOL))) facts.push('问某楼或最新回复的格式、状态栏和模板显示问题时用 tt_check_reply 只读排查；只问原因就不改。');
            if(ids.includes(toolId(FIX_TOOL))) facts.push('仅当用户明确要求修指定楼或最新角色回复时可用 tt_fix_reply；默认只修格式，按原楼号保存。');
            return facts.join('\n');
        },
    });
    // Aggregate only. This is a best-effort preflight, not an exit command.
    async function restartReady() {
        const {activeRuns}=await api.agent.sessions.list();
        const composer=document.getElementById('send_textarea');
        if(!Array.isArray(activeRuns) || !composer) return null;
        return !(working() || sessionMemory.busy || activeRuns.length || savingProfile(api) || panel?.pending ||
            composer.value.length || document.querySelector('.ttia-composer textarea')?.value.length ||
            document.getElementById('file_form_input')?.files?.length ||
            document.querySelector('dialog[open], #curEditTextarea, .reasoning_edit_textarea, .mes_edit_textarea, #yd-story-director[data-unsaved=true], #yd-story-director [data-f=instruction][data-unsaved=true]'));
    }
    const updater=createUpdater({extensions,tt,ready:restartReady});
    const services={
        api,context,busy,tt,connections,sessionMemory,corrections,updater,
        get bridgeState(){return bridgeState;},
        get bridgeEnabled(){return bridge.enabled;},
        get bridgeMode(){return bridge.mode;},
        get rememberedMode(){return bridge.rememberedMode;},
        get receiving(){return bridge.receiving;},
        setBridgeMode(next) {
            bridge.setMode(next);
            diagnostics.record('bridge_'+next,'ui');
        },
        setBridge,
        get tools(){return registered;},
        copy:async text=>{
            const {writeClipboardText}=await import('/tauri-bridge.js');
            await writeClipboardText(text);
        },
    };
    const diagnostics=createDiagnostics({api,extensions,context,busy,connections,sessionMemory,corrections,
        restartReady:()=>updater.busy?false:restartReady(),host:tt,getMode:()=>bridge.mode,
        getRememberedMode:preferences.mode,getTools:()=>registered,
        approve:async item=>(await getPanel()).approve(item),
        onEvent:event=>panel?.onEvent(event),
    });
    services.diagnostics=diagnostics;
    const bridge=createBridge({
        preferences,
        execute:(name,args,meta)=>diagnostics.execute(name,args,meta),
        onState:state=>{bridgeState=state;panel?.onBridge();},
    });
    function syncBridge() {
        const enabled=preferences.enabled();
        if(enabled!==bridge.enabled) {
            if(enabled) bridge.start();
            else bridge.stop();
            diagnostics.record(enabled?'bridge_connected':'bridge_disconnected');
        } else if(enabled) bridge.syncMode();
        panel?.onBridge();
    }
    function setBridge(value) {
        if(value===bridge.enabled) return;
        try {preferences.setEnabled(value);}
        catch(error) {
            if(!value) bridge.stop();
            throw error;
        }
        syncBridge();
    }
    // The transport and diagnostic tools do not depend on the UI bundle or a working model.
    syncBridge();
    const onStorage=event=>{
        try {if(preferences.relevant(event)) syncBridge();}
        catch {fail('无法同步本机调试桥状态。');}
    };
    window.addEventListener('storage',onStorage);
    const registered=registerTools(api,services.diagnostics.execute);
    function getPanel() {
        if (!opening) opening=import('./ui.js').then(async m=>panel=await m.mount(services))
            .catch(e=>{opening=null;throw e;});
        return opening;
    }
    function show() {
        getPanel().then(p=>p.open()).catch(e=>{
            console.error('[TT-Workbench] panel',e?.name);
            fail('未能加载工作台界面。请检查版本文件是否完整。');
        });
    }
    installEntries(show);
    diagnostics.record('workbench_ready');
    window.addEventListener('pagehide',()=>{
        window.removeEventListener('storage',onStorage);
        panel?.dispose();corrections.dispose();sessionMemory.dispose();connections.dispose?.();bridge.stop();diagnostics.dispose();
    },{once:true});
}

if (window.top===window && !window.__ttWorkbenchInstalled) {
    void launch().catch(e=>{
        console.error('[TT-Workbench] startup',e?.name);
        fail('启动失败，请确认当前版本支持 TT 公开接口。');
    });
}
