import {CATALOG,VERSION,toolId,SUMMARY_TOOL,READ_TOOL,FIX_TOOL,CHECK_TOOL} from './catalog.js';
import {BRIDGE_TOOLS, LABELS, MODES, permits} from './bridge/contract.js';
import {allowed,saveTools} from './profile.js';
import {connectionPanel} from './connection-panel.js';
import {memoryPanel} from './memory-panel.js';
import {div,el,row,spread,hint,flag,btn,text,empty,icon} from './elements.js';

function updateBar(updater) {
    const message=hint(''),badge=flag('v'+VERSION);
    message.setAttribute('role','status');
    const check=btn('检查更新',()=>run(false),{symbol:'refresh'});
    const apply=btn('一键更新',()=>run(true),{cls:'primary'});
    const bar=div('panel update-bar',spread(row(el('h3','','砚台'),badge),div('actions',check,apply)),
        message,hint('一键更新会先检查，有新版才替换砚台目录并自动刷新酒馆。改过插件文件请先备份。'));
    let detach;
    const active=()=>Boolean(detach && bar.isConnected && document.visibilityState!=='hidden');
    function run(install) {
        if(!active() || updater.busy) return;
        return updater.run(install,active);
    }
    function draw({phase,message:value}) {
        check.disabled=apply.disabled=updater.busy;
        check.hidden=Boolean(updater.installed);
        const label=updater.installed?'刷新页面':phase==='available'?'拉取更新':'一键更新';
        apply.textContent=apply.title=label;
        apply.setAttribute('aria-label',label);
        message.textContent=value;
        message.dataset.phase=phase;
        bar.setAttribute('aria-busy',String(updater.busy));
    }
    bar.activate=()=>{detach??=updater.subscribe(draw);};
    bar.dispose=()=>{detach?.();detach=null;};
    return bar;
}

function section(key,title,symbol,badge,content) {
    const summary=el('summary','',icon(symbol),el('strong','',title),badge,icon('down'));
    const node=el('details','panel fold',summary,content);
    node.dataset.section=key;
    const preference='ttWorkbench:settings:'+key;
    let value;
    try {value=localStorage.getItem(preference);} catch {}
    node.open=value==null?key==='api':value==='true';
    node.addEventListener('toggle',()=>{
        if(!node.isConnected) return;
        try {localStorage.setItem(preference,String(node.open));} catch {}
    });
    return node;
}

export async function settingsView(services,ui) {
    const {api}=services;
    let profile;
    try {profile=(await api.agent.sessions.profile.load()).profile;} catch { /* native panel and bridge remain independent */ }
    const connection=await connectionPanel(services,ui,profile);
    const apiSection=section('api','API 连接','link',flag('酒馆原生'),connection);
    const count=flag('未配置');
    const tools=profile?await toolPanel(services,ui,profile,count):
        empty('助手工具尚不可配置','先在原生助手保存配置，再刷新本页。');
    connection.onTargets=()=>tools.memory?.refresh?.();
    const toolsSection=section('tools','工作台工具','tools',count,tools);
    const bridge=div('stack'),status=flag('');
    const bridgeSection=section('bridge','Codex 调试桥','pulse',status,bridge);
    const updates=services.updater && document.body.dataset.ttIosPolicyNoThirdPartyExtensions!=='1'
        ? updateBar(services.updater) : null;
    const node=div('stack settings-page',updates,apiSection,toolsSection,bridgeSection);
    let key,active=false;
    function onBridge() {
        const {bridgeEnabled:enabled,bridgeMode:mode,rememberedMode,receiving,bridgeState={}}=services;
        const fingerprint=[Boolean(enabled),mode,rememberedMode,Boolean(receiving)].join(':');
        status.textContent=enabled?'已开启 · '+LABELS[mode]:'已关闭';
        status.className='flag '+(!enabled?'':mode==='read'?'green':'gold');
        if(fingerprint!==key) {
            key=fingerprint;
            bridge.replaceChildren(bridgeView(services,ui));
        }
        const badge=bridge.querySelector('.bridge-state');
        const state=bridgeState.status;
        badge.textContent=({off:'关闭',waiting:'等待请求',working:'处理中',success:'已响应',error:'需检查'})[state]||'未连接';
        badge.className='flag bridge-state '+(state==='error'?'red':enabled?'green':'');
        if(enabled) bridge.querySelector('.bridge-message').textContent=bridgeState.message??'';
    }
    function syncDock() {
        if(active && node.isConnected && apiSection.open) connection.activate();
        else connection.release();
    }
    apiSection.addEventListener('toggle',syncDock);
    function activate(focus) {
        active=true;
        updates?.activate();
        const target=focus==='api'?apiSection:focus==='bridge'?bridgeSection:['tools','memory'].includes(focus)?toolsSection:null;
        if(target) target.open=true;
        syncDock();
        onBridge();
        if(focus==='memory') tools.memory?.show();
        if(target) (focus==='memory' && tools.memory || target).scrollIntoView?.({block:'start'});
    }
    onBridge();
    return Object.assign(node,{activate,onBridge,pending:()=>connection.pending() || tools.pending?.(),dispose(){
        active=false;
        updates?.dispose();
        connection.release();
        tools.memory?.dispose();
    }});
}

async function toolPanel(services,ui,profile,count) {
    const {api}=services;
    const registered=await services.tools??[];
    const available=registered.filter(t=>t.ok);
    let before=allowed(profile),saving=false;
    const choices=new Set(before);
    const checks=[];
    const save=btn('保存工具选择',async()=>{
        if (save.disabled) return;
        saving=true;
        update();
        const ids=[...choices];
        const review=ids.some(id=>registered.find(item=>item.id===id)?.confirm);
        try {
            const yes=await ui.modal.ask({
                title:'更新共享的助手配置？',yes:'确认保存',
                body:div('stack',hint('所有原生助手会话将共用所选的 '+ids.length+' 个砚台工具。保留原有的模型、指令和其他工具。'),
                    ids.includes(toolId(SUMMARY_TOOL))?hint('允许查询其他助手会话的标题和摘要。砚台新对话会带上酒馆概况、固定笔记和近期摘要；已授权插件清单时含已启用的插件名和版本。'):null,
                    ids.includes(toolId(READ_TOOL))?hint('允许助手按需读取其他助手会话的可见问答原文，结果将交给助手模型，不再逐次确认。'):null,
                    ids.includes(toolId(CHECK_TOOL))?hint('允许助手按楼检查格式。只返回结构、开关、规则位置和数量等线索，不发正文、模板、变量名值或正则原文；不修改聊天和插件。'):null,
                    ids.includes(toolId(FIX_TOOL))?hint('允许按楼校正直接改写当前单聊指定角色回复，不再弹窗。必要时将目标正文和参考排版交给所选校正模型（默认跟随助手），可能计费；切换聊天前可撤销。'):null,
                    review?hint('查看含名称的目录、切换角色和更改设置仍须在本机逐次确认。'):null,
                    hint('不会改变原生助手的脚本执行、界面操作等其他权限。'))});
            if(!yes || !save.isConnected) return;
            const revoke=before.includes(toolId(SUMMARY_TOOL)) && !ids.includes(toolId(SUMMARY_TOOL));
            const latest=await saveTools(api,before,ids,registered);
            before=allowed(latest);
            ui.saved(latest);
            if(revoke && services.sessionMemory) {
                try {await services.sessionMemory.automatic(false);ui.toast('权限已撤销，分段自动摘要已关闭。');}
                catch {ui.toast('已撤销权限。摘要已被阻止，但开关未确认保存，请在重新授权前核对。',true);}
            } else ui.toast('助手工具已保存');
            memory?.refresh();
        } catch {ui.toast('保存结果未确认。请刷新并检查原生助手的工具设置。',true);}
        finally {saving=false;update();}
    },{cls:'primary'});
    function update() {
        for(const [node,id] of checks) {
            node.checked=choices.has(id);
            node.disabled=saving || (!available.some(o=>o.id===id) && !before.includes(id));
        }
        const changed=before.length!==choices.size || before.some(id=>!choices.has(id));
        save.disabled=saving || !changed;
        read.disabled=saving;
        count.textContent=changed?'待保存 · '+choices.size+' 项':'已授权 '+before.length+' 项';
    }
    const read=btn('选用只读工具',()=>{
        // Keep both cross-session access and reply inspection explicit.
        for(const item of available) {
            if(item.sessionOnly && !item.write) continue;
            if(item.write) choices.delete(item.id);
            else choices.add(item.id);
        }
        update();
    });
    const groups=new Map();
    for(const t of CATALOG) {
        const id=toolId(t.name);
        const check=el('input');
        check.type='checkbox';
        check.onchange=()=>{if(check.checked)choices.add(id);else choices.delete(id);update();};
        checks.push([check,id]);
        const group=t.section??'诊断与插件';
        if(!groups.has(group)) groups.set(group,[]);
        groups.get(group).push(el('label','tool-option',check,div('',row(el('strong','',t.title),
            !available.some(o=>o.id===id)?flag('未注册','red'):t.name===FIX_TOOL?flag('授权后直改','gold'):t.sessionOnly?flag('授权后直读','gold'):
            t.write?flag('逐次确认','gold'):t.confirm?flag('预览确认','gold'):null),hint(t.description))));
    }
    update();
    const permissions=div('tool-grid',...groups.get('跨会话记忆'));
    groups.delete('跨会话记忆');
    const memory=memoryPanel(services,ui,permissions);
    const actions=spread(read,save);
    actions.classList.add('tool-actions');
    const panel=div('stack',hint(available.length+' / '+CATALOG.length+' 个工具可用。只读快捷选择不会更改跨会话和按楼排查授权。'),
        memory,...Array.from(groups,([title,items])=>div('stack',el('h4','',title),div('tool-grid',...items))),actions);
    panel.memory=memory;
    panel.pending=()=>saving || !save.disabled;
    return panel;
}

export function bridgeView(services,ui) {
    const enabled=services.bridgeEnabled;
    const mode=services.bridgeMode;
    const remembered=services.rememberedMode??'read';
    const details={
        read:'查看插件、事件、异常分类、请求耗时与摘要数量，不看正文。',
        debug:'另可查资源数量和显示开关、调插件、看日志片段及测试模型。',
        full:'还可查目录、切角色和预设、挂载世界书、调外观，或读写单聊、运行诊断脚本和指定接口。',
    };
    const explain=next=>div('stack',hint(details.read),
        permits(next,'debug')?hint(details.debug):null,next==='full'?hint(details.full):null,
        next!=='read'?hint('查看具体名称、正文或日志片段，修改设置或请求模型等仍需逐次确认。模型请求可能产生费用。'):null,
        hint('本机会记住开关和权限档位，重开 TT 后自动沿用。'));
    const problem=(e,message)=>ui.toast(e?.name==='PreferenceError'?e.message:message,true);
    const change=btn(enabled?'关闭调试桥':'开启本机调试桥',async()=>{
        if(!enabled && !await ui.modal.ask({
            title:'以「'+LABELS[remembered]+'」开启本机调试桥？',yes:'确认开启',
            danger:remembered!=='read',body:explain(remembered),
        })) return;
        if(enabled!==services.bridgeEnabled || (!enabled && remembered!==services.rememberedMode)) return;
        try {services.setBridge(!enabled);} catch(e) {problem(e,'未能更改本机调试桥状态。');}
    },{cls:enabled?'':'primary',symbol:'link'});
    async function select(next) {
        if(mode===next) return;
        if(!permits(mode,next) && !await ui.modal.ask({
            title:'切换到「'+LABELS[next]+'」？',yes:'确认并记住',danger:true,body:explain(next),
        })) return;
        if(enabled!==services.bridgeEnabled || mode!==services.bridgeMode) return;
        try {services.setBridgeMode(next);} catch(e) {problem(e,'请在正在接收请求的酒馆窗口调整权限。');}
    }
    const choices=MODES.map(next=>{
        const choice=btn(LABELS[next],()=>select(next),{cls:'bridge-choice'});
        choice.setAttribute('aria-pressed',String(next===mode));
        choice.disabled=!enabled || !services.receiving;
        choice.replaceChildren(spread(el('strong','',LABELS[next]),next===mode?icon('check'):null),hint(details[next]));
        return choice;
    });
    const tools=BRIDGE_TOOLS.filter(t=>permits(mode,t.mode));
    const capabilities=tools.map(t=>div('capability',div('stack-tight',el('strong','',t.title),text(t.name,'mono muted')),
        t.confirm?flag('逐次确认','gold'):icon('check')));
    return div('stack',
        hint('本机直连，不经过内置助手。重开 TT 后沿用开关和权限，不开放助手跨会话、按楼排查和校正工具。'),
        div('stack',spread(row(div('round-icon',icon('link')),
            div('stack-tight',el('h3','',enabled?'已开启 · '+LABELS[mode]:'本机调试桥已关闭'),
                el('p','hint bridge-message',enabled?'':'重启后仍关闭。下次手动开启时使用「'+LABELS[remembered]+'」。'))),
            flag('','bridge-state')),
            div('bridge-choices',...choices),spread(hint(enabled?'切回只读会撤销额外权限并记住选择。已提交的操作不会回滚。':'开启后可更改权限档位。'),change)),
        enabled?el('details','sub-fold',el('summary','','当前授权 · '+tools.length+' 项 · '+LABELS[mode]),
            div('capability-grid',...capabilities),
            hint('工具调用记录见「诊断 → 事件」。脚本只支持诊断指令，不执行任意 JavaScript。')):null,
        el('details','sub-fold',el('summary','','连接方式'),
            hint('在这台电脑的 Codex 新会话中说：“用砚台检查 TT 当前状态”。工作台无需一直打开，酒馆需保持运行。'),
            hint('更换设备后需单独注册随附的 MCP 服务。服务名 tt_workbench · v'+VERSION)));
}
