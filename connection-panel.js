import {btn,div,el,flag,hint,row,spread} from './elements.js';
import {ConnectionError} from './connection-route.js';
import {directorStatus} from './director-dock.js';
import {apiDock} from './native-api.js';

function native(ui,selector,panel,label,symbol) {
    return btn(label,()=>{
        const toggle=document.querySelector(selector+' .drawer-toggle');
        if(!toggle) return ui.toast('找不到对应的酒馆设置入口，请检查酒馆版本和扩展开关。',true);
        ui.hide();
        if(!document.querySelector(panel+'.openDrawer')) toggle.click();
    },{symbol});
}

function populateScopeSelect(select,view) {
    const options=[];
    const follow=el('option','',view.parentLabel);
    follow.value='follow';
    options.push(follow);
    if(view.allowAssistant) {
        const asst=el('option','','跟随助手');
        asst.value='assistant';
        options.push(asst);
    }
    if(view.selected==='') {
        const current=el('option','',view.modelChanged?'已保存：'+view.ownLabel+'（目标模型已修改）':
            view.needsResync?'已保存：'+view.ownLabel+'（连接已变更，需同步）':'当前绑定不可用，请重新选择');
        current.value='';
        current.disabled=true;
        options.push(current);
    }
    for(const [i,item] of view.choices.entries()) {
        const node=el('option','',item.label+(item.disabled?'（请在酒馆核对）':''));
        node.disabled=item.disabled;
        node.value=String(i);
        options.push(node);
    }
    select.replaceChildren(...options);
    select.value=view.selected;
}

function scopeBadge(view) {
    if(view.issue) return ['需核对','red'];
    if(view.modelChanged) return ['可同步','gold'];
    if(!view.inherited) return ['独立模型','green'];
    return [view.mode==='assistant'?'跟随助手':view.parentLabel,''];
}

function scopeStatusText(view) {
    if(view.issue) return view.issue;
    if(view.modelChanged) return '当前仍使用：'+view.effectiveLabel+'。目标的模型 ID 已修改，点「同步」即可切换。';
    if(view.inherited) return view.effectiveLabel?'当前生效：'+view.effectiveLabel:'尚未配置所跟随的模型';
    return '当前独立使用：'+view.effectiveLabel;
}

export async function connectionPanel({connections,context},ui,profile) {
    const card=div('stack connection-panel');
    card.dataset.ttSensitive='true';
    const select=el('select');
    select.setAttribute('aria-label','酒馆模型目标');
    const state=div('stack-tight');
    state.setAttribute('role','status');
    const refresh=btn('刷新目标',()=>update(),{symbol:'refresh'});
    const save=btn('应用模型目标',change,{cls:'primary'});
    const slot=el('slot');
    const notice=hint('当前未找到酒馆原生 API 面板。请等酒馆加载完毕后重新展开此区。');
    notice.hidden=true;
    const dock=apiDock(slot,notice,ui.hide);
    const assistant=profile?null:native(ui,'#advanced-formatting-button','#AdvancedFormatting','打开原生助手','chat');
    const bundled=directorStatus().source==='builtin';
    const scope=bundled?'默认由砚台助手、内置故事导演、回复校正和跨会话摘要共用；也可在下方为各功能单独指定。':
        '当前借用独立版导演。只有内置功能会跟随助手或使用下方独立设置。';
    const chosen=hint('');
    const headerFlag=flag(bundled?'可分功能独立':'仅助手');

    const supportsScopes=typeof connections?.allScopeViews==='function';
    const scopesFlag=flag('全部跟随');
    const scopeList=div('model-scope-grid');
    const scopeBlock=supportsScopes?div('stack model-scopes',
        spread(el('h4','','各功能独立模型'),scopesFlag),
        hint('所有调用模型的功能都可独立选择酒馆模型目标，互不影响；也可在各功能页面内直接切换。'),
        scopeList):null;

    card.append(spread(el('h4','','助手模型'),headerFlag),state,
        div('stack-tight',el('label','stack-tight','酒馆模型目标',select),chosen),
        spread(refresh,save),
        spread(hint(scope+'这里切换目标不改变角色主聊天。'),assistant),
        scopeBlock,
        div('stack-tight native-heading',el('h4','','酒馆原生 API 设置'),
            hint('下面直接修改酒馆的连接方案、服务商、地址、密钥和模型，会影响主聊天。保存为模型目标后，在上方选择并应用给助手或各独立功能。')),
        notice,div('native-slot',slot));

    let view,scopeViews=null,locked=false,again=false,detach;
    const scopeRows=new Map();
    const index=()=>select.value===''?-1:Number(select.value);

    function sync() {
        const item=view?.choices[index()];
        save.disabled=locked || !view?.canApply || !item || item.disabled || (view.aligned && index()===view.selected);
        refresh.disabled=locked;
        select.disabled=locked || !view?.canApply || !view.choices.some(entry=>!entry.disabled);
        chosen.textContent=item && index()!==view.selected?'待应用：'+item.label:'';
        for(const entry of scopeRows.values()) {
            entry.select.disabled=locked || !entry.view?.canApply;
            entry.syncBtn.disabled=locked || !entry.view || entry.view.resyncIndex<0;
        }
    }
    select.onchange=sync;

    function ensureScopeRow(id,meta) {
        let entry=scopeRows.get(id);
        if(entry) return entry;
        const badge=flag('');
        const picker=el('select');
        picker.dataset.scope=id;
        picker.setAttribute('aria-label',meta.label+'模型');
        const syncBtn=btn('同步',()=>applyScopeChange(id,entry.view?.resyncIndex),{cls:'small'});
        syncBtn.hidden=true;
        const info=hint('');
        info.setAttribute('role','status');
        const box=div('model-scope stack-tight',
            spread(el('strong','',meta.label),badge),
            hint(meta.description),
            row(picker,syncBtn),
            info);
        picker.onchange=()=>{
            const next=picker.value;
            if(!entry.view || next===entry.view.selected) return;
            void applyScopeChange(id,next==='follow' || next==='assistant'?next:Number(next));
        };
        entry={box,badge,select:picker,syncBtn,info,view:null};
        scopeRows.set(id,entry);
        scopeList.append(box);
        return entry;
    }

    function renderScopes() {
        if(!scopeBlock || !scopeViews) return;
        let independent=0;
        for(const meta of connections.scopes??[]) {
            const sv=scopeViews[meta.id];
            if(!sv) continue;
            if(!sv.inherited) independent++;
            const entry=ensureScopeRow(meta.id,meta);
            entry.view=sv;
            const [badgeText,badgeCls]=scopeBadge(sv);
            entry.badge.textContent=badgeText;
            entry.badge.className='flag'+(badgeCls?' '+badgeCls:'');
            populateScopeSelect(entry.select,sv);
            entry.syncBtn.hidden=sv.resyncIndex<0;
            entry.info.textContent=scopeStatusText(sv);
            entry.info.classList.toggle('warning',Boolean(sv.issue || sv.modelChanged));
        }
        scopesFlag.textContent=independent?'已独立 '+independent+' 项':'全部跟随';
        scopesFlag.className='flag'+(independent?' green':'');
        headerFlag.textContent=bundled?(independent?'独立路由 · '+independent+' 项':'导演共用'):'仅助手';
    }

    async function applyScopeChange(id,selection) {
        const entry=scopeRows.get(id);
        if(!entry?.view || locked) return;
        locked=true;
        sync();
        try {
            const updated=await entry.view.apply(selection);
            ui.toast?.('已更新「'+updated.label+'」模型');
        } catch(error) {
            ui.toast?.(error instanceof ConnectionError?error.message:'未能保存该功能的模型设置，请刷新核对。',true);
        } finally {
            again=false;
            await update();
        }
    }

    async function update(current) {
        locked=true;
        sync();
        try {
            view=await connections.view(current);
            if(supportsScopes) {
                try {scopeViews=await connections.allScopeViews(current);}
                catch {scopeViews=null;}
            }
            const options=view.choices.map((item,i)=>{
                const node=el('option','',item.label+(item.disabled?'（请在酒馆核对）':''));
                node.disabled=item.disabled;
                node.value=String(i);
                return node;
            });
            const placeholder=el('option','',!view.hasCatalog?'无法读取模型目标':
                options.length?'请选择聊天补全模型目标':'酒馆还没有聊天补全模型目标');
            placeholder.value='';
            select.replaceChildren(placeholder,...options);
            select.value=view.selected<0?'':String(view.selected);
            state.replaceChildren(
                el('strong','',view.label?'助手当前使用：'+view.label:'尚未配置助手模型'),
                ...(view.issue?[hint(view.issue)]:[]),
                ...(view.choices.length && !view.choices.some(item=>!item.disabled)
                    ?[hint('没有可用的目标，请在下方检查模型、密钥引用和代理设置。')]:[]),
                ...(view.modelChanged?[hint('目标的模型 ID 已修改，助手仍使用之前保存的模型。重新选择并应用即可同步。')]:[]));
            renderScopes();
        } catch {
            view=null;
            scopeViews=null;
            select.replaceChildren();
            state.replaceChildren(hint('未能读取助手连接。请在原生助手确认配置，再刷新目标。'));
        } finally {unlock();}
    }
    function unlock() {
        locked=false;
        sync();
        if(again && detach) {
            again=false;
            void update();
        }
    }
    async function change() {
        if(save.disabled || locked) return;
        const selected=index();
        let readback=false,saved;
        locked=true;
        sync();
        try {
            const hasIndependent=scopeViews && Object.values(scopeViews).some(sv=>!sv.inherited);
            const yes=await ui.modal.ask({title:'应用这个模型目标？',yes:'确认应用',body:div('stack',
                el('p','detail',view.choices[selected].label),
                hint('将用于所有原生助手会话'+(bundled?'和跟随助手的内置故事导演及其他功能':'')+'的后续请求。不切换角色主聊天，不修改预设和工具权限。'),
                hasIndependent?hint('已在下方单独指定独立模型的功能不受本次修改影响。'):null,
                bundled?hint('跟随助手的导演会把讨论及本次需要的剧情材料发给该模型，不会写入助手对话。'):null)});
            if(!yes || !card.isConnected) return;
            again=false;
            readback=true;
            saved=await view.apply(selected);
            ui.saved(saved);
            ui.toast('已更新助手连接'+(bundled?'，未独立配置的功能同步跟随':''));
        } catch(error) {
            ui.toast(error instanceof ConnectionError?error.message:'连接未确认，请刷新核对。',true);
        } finally {
            if(readback) await update(saved);
            else unlock();
        }
    }
    card.activate=()=>{
        if(detach) return;
        dock.mount();
        const {eventSource:bus,eventTypes}=context?.()??{};
        const events=['MODEL_TARGET_CREATED','MODEL_TARGET_UPDATED','MODEL_TARGET_DELETED'].map(k=>eventTypes?.[k]).filter(Boolean);
        const refreshTargets=()=>{
            if(locked) again=true;
            else void update();
            card.onTargets?.();
        };
        const unsub=connections?.subscribe?.(refreshTargets);
        detach=()=>{
            unsub?.();
            dock.release();
            for(const event of events) (bus?.removeListener??bus?.off)?.call(bus,event,refreshTargets);
        };
        for(const event of events) bus?.on?.(event,refreshTargets);
    };
    card.pending=()=>locked || Boolean(view && index()>=0 && index()!==view.selected);
    card.release=()=>{detach?.();detach=null;};
    await update(profile);
    return card;
}
