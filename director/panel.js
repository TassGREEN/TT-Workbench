const html = `
<div class="yd-head">
  <div><strong>故事导演</strong><span data-d="room"></span></div>
  <button data-d="close" class="yd-icon" type="button" title="收起（不停止连跑）" aria-label="收起">×</button>
</div>
<nav aria-label="导演功能">
  <button data-tab="talk">商量剧情</button>
  <button data-tab="run">编排与代写</button>
  <button data-tab="fix">回复校正</button>
  <button data-tab="setup">导演设置</button>
</nav>
<div data-d="status" class="yd-status" role="status" aria-live="polite"></div>
<main class="yd-page" data-page="talk">
  <button type="button" class="yd-focus" data-d="focusOutline" data-work title="查看或编辑大纲">
    <span data-d="focusArc"></span>
    <span data-d="focusEvent"></span>
    <b>编辑大纲</b>
  </button>
  <div data-d="thread" class="yd-thread" role="log"></div>
  <div data-d="talkOffer" class="yd-row yd-wrap" hidden>
    <button data-d="review" data-work>查看待定方案</button>
    <small>未采用，仍可接着改。</small>
  </div>
  <label class="yd-sr" for="yd-note">给导演的消息</label>
  <textarea id="yd-note" data-d="note" rows="3" placeholder="例：长线是查清旧案。这次只写桥边重逢，四轮，先别拆信。"></textarea>
  <div class="yd-row">
    <button data-d="clear" data-work class="yd-text">清空讨论</button>
    <button data-d="modelHint" type="button" data-work class="yd-grow yd-text yd-model-hint" data-tt-sensitive="true" aria-label="管理共用 API 连接">跟随助手</button>
    <button data-d="ask" class="yd-action" data-work>发给导演</button>
  </div>
</main>
<main class="yd-page" data-page="run" hidden>
  <div class="yd-row yd-events" data-d="eventBar">
    <strong data-d="eventName"></strong>
    <select data-d="switchEvent" aria-label="切换当前事件" hidden></select>
    <button type="button" data-work data-d="newEvent" title="保留长线和当前事件，另开一段">新事件</button>
  </div>
  <details data-d="outline" class="yd-outline" open>
    <summary>剧情大纲与要求</summary>
    <div class="yd-stack">
      <label>长线剧情 <small>本聊天共用，可留空</small>
        <textarea data-d="arc" rows="2" maxlength="10000" placeholder="故事往哪走？例如：从重逢到一起查清旧案，最后才揭开写信人。"></textarea>
      </label>
      <label>当前事件
        <textarea data-d="direction" rows="3" maxlength="10000" placeholder="这一段写到哪里就停？例如：桥边重逢，试探对方是否见过信。先不拆信。"></textarea>
      </label>
      <details class="yd-tools">
        <summary>从讨论提炼或复制大纲</summary>
        <div class="yd-row yd-wrap">
          <button data-d="plan" data-work>提炼大纲 · 1 次请求</button>
          <button data-d="use" data-work>复制上条到当前事件</button>
          <button data-d="copyArc" data-work>复制当前事件到空白长线</button>
        </div>
      </details>
      <label>本事件要求（可选）<textarea data-d="requirements" rows="2" maxlength="10000" placeholder="例如：先聊两句近况，别替对方回答。"></textarea></label>
      <div class="yd-grid">
        <label>代写谁<input data-d="actor" maxlength="80" placeholder="当前玩家"></label>
        <label>本事件轮数（1–50）<input data-d="rounds" type="number" min="1" max="50" value="10"></label>
      </div>
      <div class="yd-row yd-wrap">
        <button data-d="arrange" class="yd-action" data-work>生成逐轮计划</button>
        <small data-d="arrangeInfo">先排好每轮的目标和候选消息，不会发送。</small>
      </div>
      <button type="button" data-d="removeEvent" class="yd-text" data-work hidden>删除当前事件的导演记录</button>
    </div>
  </details>
  <div data-d="boardBar" class="yd-row yd-wrap" hidden>
    <strong data-d="progress" class="yd-grow"></strong>
    <button data-d="resetPlan" data-work class="yd-text">清除计划</button>
  </div>
  <div data-d="notice" class="yd-notice" hidden></div>
  <section data-d="recovery" class="yd-recovery" hidden>
    <strong data-d="recoveryRound"></strong>
    <small>先查看主聊天，再决定是否计为完成。以下操作仅调整计划，不会自动发送或删除聊天消息。</small>
    <details><summary>查看待确认的原稿</summary><p data-d="recoveryLine"></p></details>
    <button data-d="reconcile" data-work class="yd-action">确认已完成 · 进度 +1</button>
    <button data-d="retryPending" data-work>保留本轮 · 解除待确认</button>
    <button data-d="skipPending" data-work class="yd-text">跳过本轮 · 删除候选</button>
  </section>
  <details class="yd-manual" data-d="manual">
    <summary data-d="manualLabel">手写下一条（可选）</summary>
    <textarea data-d="draft" aria-label="下一条实发稿" maxlength="800" rows="3" placeholder="这里有文字时，下一轮按原文发送。留空让导演根据最新正文改写。"></textarea>
  </details>
  <div class="yd-row yd-wrap">
    <button data-d="preview" data-work>预览一条</button>
    <button data-d="once" data-work>只跑 1 轮</button>
    <button data-d="start" class="yd-action" data-work>开始连跑</button>
  </div>
  <small data-d="runInfo">不生成计划也可直接代写。每轮发一条玩家消息，读完角色回复再继续。</small>
  <div class="yd-recent" data-d="recent" hidden></div>
  <div data-d="board" class="yd-board" hidden></div>
</main>
<main class="yd-page" data-page="fix" data-d="correction" hidden></main>
<main class="yd-page" data-page="setup" hidden>
  <div class="yd-row yd-wrap">
    <strong class="yd-grow">导演模型设置</strong>
    <button data-d="refreshModels" type="button" data-work>刷新目标</button>
    <button data-d="manage" data-work>管理 API 连接</button>
  </div>
  <small data-d="connectionInfo" data-tt-sensitive="true" role="status"></small>
  <div class="yd-model-grid" data-d="modelGrid" data-tt-sensitive="true" hidden>
    <div class="yd-model-card yd-stack">
      <div class="yd-row yd-wrap">
        <strong class="yd-grow">商量剧情与编排</strong>
        <button type="button" data-d="syncPlanModel" data-work hidden>同步</button>
      </div>
      <select data-d="planModel" aria-label="商量剧情与编排模型"></select>
      <small data-d="planModelInfo" role="status"></small>
    </div>
    <div class="yd-model-card yd-stack">
      <div class="yd-row yd-wrap">
        <strong class="yd-grow">临场代写</strong>
        <button type="button" data-d="syncWriteModel" data-work hidden>同步</button>
      </div>
      <select data-d="writeModel" aria-label="临场代写模型"></select>
      <small data-d="writeModelInfo" role="status"></small>
    </div>
  </div>
  <small>私聊、计划和预设仍由导演独立管理，不写入助手对话。角色回复使用主聊天连接。</small>
  <details class="yd-outline">
    <summary>导演预设 · <span data-d="ruleName">长线导演</span></summary>
    <div class="yd-stack">
      <label>编辑部分<select data-d="rulePart"></select></label>
      <textarea rows="7" data-d="ruleText" aria-label="导演预设内容"></textarea>
      <div class="yd-row yd-wrap">
        <button data-d="restoreRule" data-work>恢复本段默认</button>
        <button data-d="saveRules" data-work>保存导演预设</button>
      </div>
      <small>对所有聊天生效。留空使用内置规则。消息交稿格式由插件处理。</small>
    </div>
  </details>
  <label>叠加酒馆预设（可选）<select data-d="preset"></select></label>
  <small data-d="presetInfo"></small>
  <details data-d="worldDetails" class="yd-outline">
    <summary>全局世界书 · 导演参考</summary>
    <div class="yd-stack">
      <label>读取范围<select data-d="worldMode">
        <option value="off">不读取（默认）</option>
        <option value="all">跟随当前全部全局挂载</option>
        <option value="selected">指定已挂载的世界书</option>
      </select></label>
      <small data-d="worldMountInfo"></small>
      <div data-d="worldOptions" class="yd-stack" hidden>
        <div data-d="worldList" class="yd-world-list" hidden></div>
        <small data-d="worldMissing" hidden></small>
        <label>读取条目<select data-d="worldEntries">
          <option value="enabled">全部启用条目（含关键词条目）</option>
          <option value="constant">仅常驻条目</option>
        </select></label>
        <label>世界书资料字符上限<select data-d="worldLimit">
          <option value="12000">12,000 字符</option>
          <option value="30000">30,000 字符（默认）</option>
          <option value="60000">60,000 字符</option>
          <option value="120000">120,000 字符</option>
          <option value="200000">200,000 字符</option>
        </select></label>
        <div class="yd-row yd-wrap">
          <button data-d="worldInspect" data-work>检查读取量</button>
        </div>
        <small data-d="worldReadInfo" role="status" aria-live="polite"></small>
      </div>
      <div class="yd-row yd-wrap"><button data-d="worldRefresh" data-work>刷新挂载列表</button></div>
      <small>仅对当前聊天保存。选中的启用条目会作为参考资料发给共用模型，不是按关键词激活的结果。超出上限会停止请求，不会静默截断。不修改酒馆原本的世界书与挂载状态。</small>
    </div>
  </details>
  <details data-d="historyDetails" class="yd-outline">
    <summary>柏宝书 · 剧情记忆 · <span data-d="historyState">未开启</span></summary>
    <div class="yd-stack">
      <label class="yd-check"><input type="checkbox" data-d="historyEnabled">为当前聊天读取早期摘要</label>
      <small>最近几条读正文，更早的剧情读摘要。开启后，摘要会发给共用模型。设置按聊天自动保存。</small>
      <div data-d="historyOptions" class="yd-stack" hidden>
        <label>摘要字符上限<select data-d="historyLimit"></select></label>
        <div class="yd-row yd-wrap">
          <button data-d="historyInspect" data-work>检查读取量</button>
          <small>仅在本机检查，不请求模型。</small>
        </div>
        <small data-d="historyReadInfo" role="status" aria-live="polite"></small>
        <small>缺少摘要时只读已有部分。超限或读取失败时停止请求。</small>
      </div>
    </div>
  </details>
  <div class="yd-grid">
    <label>读取最近几条<input type="number" data-d="depth" min="1" max="12" value="6"></label>
    <label>输出上限（tokens）<input type="number" data-d="tokens" min="256" max="32768" value="4096"></label>
  </div>
  <label class="yd-check"><input type="checkbox" data-d="defaults">使用接口默认采样参数</label>
  <div class="yd-row yd-wrap">
    <button data-d="test" data-work>测试连接 · 1 次请求</button>
    <button data-d="testWrite" data-work hidden>测试代写连接 · 1 次请求</button>
    <button data-d="save" class="yd-action" data-work>保存并去讨论</button>
  </div>
  <small>测试只发送一句「请只回复 OK。」，不带聊天内容，可能产生费用。</small>
</main>
<footer data-d="footer" hidden>
  <div class="yd-grow"><div class="yd-row"><span data-d="step"></span><span data-d="elapsed"></span></div><progress data-d="meter" max="1" value="0"></progress></div>
  <button data-d="stop" class="yd-stop">暂停</button>
</footer>
<dialog data-d="proposal" aria-labelledby="yd-confirm-title" class="yd-confirm">
  <div class="yd-confirm-head">
    <strong id="yd-confirm-title" data-d="offerTitle">采用这份方案？</strong>
    <small data-d="offerInfo"></small>
  </div>
  <div data-d="offerBody" class="yd-preview"></div>
  <div class="yd-confirm-foot">
    <small data-d="offerCost"></small>
    <div class="yd-row yd-wrap">
      <button data-d="reject" class="yd-text">不采用</button>
      <span class="yd-spacer"></span>
      <button data-d="later" autofocus>继续商量</button>
      <button data-d="accept" class="yd-action">采用</button>
    </div>
  </div>
</dialog>`;

export function mountPanel() {
    const root = document.createElement('section');
    root.id = 'yd-story-director';
    root.dataset.twBundled='true';
    root.dataset.ttSensitive='true';
    root.hidden = true;
    root.setAttribute('role','region');
    root.setAttribute('aria-label','故事导演');
    root.innerHTML = html;
    const mini = document.createElement('div');
    mini.id = 'yd-director-live';
    mini.dataset.twBundled='true';
    mini.hidden = true;
    mini.innerHTML = '<button data-d="show" title="打开故事导演"></button><button data-d="pause" class="yd-stop">暂停</button>';

    const el = Object.fromEntries([root,mini].flatMap(node => Array.from(node.querySelectorAll('[data-d]')).map(c=>[c.dataset.d,c])));
    function tab(value) {
        for (const b of root.querySelectorAll('[data-tab]')) b.setAttribute('aria-pressed',String(b.dataset.tab===value));
        for (const p of root.querySelectorAll('[data-page]')) p.hidden = p.dataset.page!==value;
        if (value==='talk') el.thread.scrollTop = el.thread.scrollHeight;
    }
    for (const button of root.querySelectorAll('[data-tab]')) button.onclick = () => tab(button.dataset.tab);
    const hide = () => { root.hidden = true; mini.hidden = el.footer.hidden; };
    el.close.onclick = hide;
    root.addEventListener('keydown', e => {
        e.stopPropagation();
        if (e.key === 'Escape') { e.preventDefault(); if (el.proposal.open) el.later.click(); else hide(); }
    });
    root.addEventListener('keyup', e=>e.stopPropagation());
    return { root, mini, el, tab, hide };
}
