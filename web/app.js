/* 群英会 · 应用逻辑
 * 人物角色 → 群聊编排 → 辩论引擎 → DeepSeek / OpenAI 兼容接口
 */

(function () {
  'use strict';

  const STORE_KEY = 'qyh_state_v1';
  const DEFAULT_SETTINGS = {
    provider: 'deepseek',
    baseUrl: 'https://api.deepseek.com',
    model: 'deepseek-flash',
    customModel: '',
    apiKey: '',
    thinking: false,
    maxTokens: 800,
    temperature: 0.85,
    interval: 2500,
    theme: 'light'
  };

  let state = loadState();
  mergeCustomCharacters(state.customCharacters);
  applyTheme();
  let activeView = 'library';
  let busy = false;
  let autoRunning = false;
  let autoMode = 'chat';
  let autoTurn = 0;
  let autoTimer = null;
  let autoGeneration = 0;
  let autoSides = {};
  let autoTopic = '';
  let cbSeq = 0;
  let modalCleanup = null;

  /* ---------------- 基础工具 ---------------- */

  function uid() {
    return Date.now().toString(36) + Math.random().toString(36).slice(2, 7);
  }

  function esc(s) {
    return String(s == null ? '' : s)
      .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
  }

  function timeStr(ts) {
    const d = new Date(ts);
    const now = new Date();
    const sameDay = d.toDateString() === now.toDateString();
    const hh = String(d.getHours()).padStart(2, '0');
    const mm = String(d.getMinutes()).padStart(2, '0');
    return sameDay ? hh + ':' + mm : (d.getMonth() + 1) + '/' + d.getDate() + ' ' + hh + ':' + mm;
  }

  function $(id) { return document.getElementById(id); }

  function storeGet(key, def) {
    if (window.NativeBridge && window.NativeBridge.load) {
      try {
        const v = window.NativeBridge.load(key, '');
        return v ? JSON.parse(v) : def;
      } catch (e) { return def; }
    }
    try {
      const v = localStorage.getItem(key);
      return v ? JSON.parse(v) : def;
    } catch (e) { return def; }
  }

  function storeSet(key, val) {
    const s = JSON.stringify(val);
    if (window.NativeBridge && window.NativeBridge.store) {
      try { window.NativeBridge.store(key, s); return; } catch (e) { /* fall through */ }
    }
    try { localStorage.setItem(key, s); } catch (e) { /* ignore */ }
  }

  function save() {
    storeSet(STORE_KEY, state);
  }

  function loadState() {
    const raw = storeGet(STORE_KEY, null);
    const s = raw && typeof raw === 'object' ? raw : {};
    return {
      settings: Object.assign({}, DEFAULT_SETTINGS, s.settings || {}),
      groups: Array.isArray(s.groups) ? s.groups : [],
      customCharacters: Array.isArray(s.customCharacters) ? s.customCharacters : [],
      activeGroupId: s.activeGroupId || null,
      ui: Object.assign({ category: 'all', search: '' }, s.ui || {})
    };
  }

  /* ---------------- 主题 ---------------- */

  function systemPrefersDark() {
    try { return window.matchMedia && window.matchMedia('(prefers-color-scheme: dark)').matches; }
    catch (e) { return false; }
  }

  function resolvedTheme() {
    const t = state.settings.theme || 'light';
    if (t === 'system') return systemPrefersDark() ? 'dark' : 'light';
    return t === 'dark' ? 'dark' : 'light';
  }

  function applyTheme() {
    const theme = resolvedTheme();
    document.body.setAttribute('data-theme', theme);
    const metaTheme = document.querySelector('meta[name="theme-color"]');
    if (metaTheme) metaTheme.setAttribute('content', theme === 'dark' ? '#0e1116' : '#f4f1ea');
    // 同步 Android 状态栏 / 导航栏配色
    if (window.NativeBridge && window.NativeBridge.setTheme) {
      try { window.NativeBridge.setTheme(theme); } catch (e) { /* ignore */ }
    }
    document.querySelectorAll('[data-theme-opt]').forEach(function (b) {
      b.classList.toggle('active', b.dataset.themeOpt === (state.settings.theme || 'light'));
    });
  }

  function toast(msg, isErr) {
    const el = document.createElement('div');
    el.className = 'toast' + (isErr ? ' err' : '');
    el.textContent = msg;
    $('toast-root').appendChild(el);
    setTimeout(function () { el.remove(); }, 2800);
  }

  function avatarHtml(char, size, glyphOverride) {
    const c = char || {};
    const g = glyphOverride || c.glyph || '?';
    const color = c.color || '#6b7784';
    return '<div class="avatar ' + (size || '') + '" style="background:linear-gradient(145deg,' + color + ',' + shade(color, -28) + ')">' + esc(g) + '</div>';
  }

  function shade(hex, amt) {
    const n = parseInt(hex.slice(1), 16);
    const r = Math.max(0, Math.min(255, (n >> 16) + amt));
    const g = Math.max(0, Math.min(255, ((n >> 8) & 255) + amt));
    const b = Math.max(0, Math.min(255, (n & 255) + amt));
    return '#' + ((1 << 24) + (r << 16) + (g << 8) + b).toString(16).slice(1);
  }

  function activeGroup() {
    return state.groups.find(function (g) { return g.id === state.activeGroupId; }) || null;
  }

  /* ---------------- 弹层 ---------------- */

  function openModal(title, bodyHtml, footHtml, onMount) {
    closeModal();
    const overlay = document.createElement('div');
    overlay.className = 'modal-overlay';
    overlay.innerHTML =
      '<div class="modal">' +
        '<div class="modal-head"><h2>' + esc(title) + '</h2><button data-close="1">×</button></div>' +
        '<div class="modal-body">' + bodyHtml + '</div>' +
        (footHtml ? '<div class="modal-foot">' + footHtml + '</div>' : '') +
      '</div>';
    $('modal-root').appendChild(overlay);
    overlay.addEventListener('click', function (e) {
      if (e.target === overlay || (e.target.dataset && e.target.dataset.close)) closeModal();
    });
    modalCleanup = function () { overlay.remove(); };
    if (onMount) onMount(overlay);
    return overlay;
  }

  function closeModal() {
    if (modalCleanup) { modalCleanup(); modalCleanup = null; }
  }

  /* ---------------- 视图切换 ---------------- */

  function switchView(name) {
    activeView = name;
    document.querySelectorAll('.view').forEach(function (v) { v.classList.toggle('active', v.id === 'view-' + name); });
    document.querySelectorAll('.tab').forEach(function (t) { t.classList.toggle('active', t.dataset.view === name); });
    document.body.classList.remove('in-chat');
    if (name === 'library') renderLibrary();
    if (name === 'groups') renderGroups();
    if (name === 'settings') syncSettingsUI();
  }

  function openChat(groupId) {
    state.activeGroupId = groupId;
    save();
    document.body.classList.add('in-chat');
    renderChatHeader();
    renderMessages(true);
  }

  function closeChat() {
    if (autoRunning) stopAuto(false);
    switchView('groups');
  }

  /* ---------------- 人物库 ---------------- */

  function renderLibrary() {
    $('category-chips').innerHTML = CATEGORIES.map(function (c) {
      return '<button class="chip' + (state.ui.category === c.id ? ' active' : '') + '" data-cat="' + c.id + '">' + c.name + '</button>';
    }).join('');
    document.querySelectorAll('.chip').forEach(function (btn) {
      btn.onclick = function () { state.ui.category = btn.dataset.cat; save(); renderLibrary(); };
    });

    const q = (state.ui.search || '').trim().toLowerCase();
    const list = CHARACTERS.filter(function (c) {
      const catOk = state.ui.category === 'all' || c.category === state.ui.category;
      if (!catOk) return false;
      if (!q) return true;
      return [c.name, c.en, c.title, c.bio, c.tags.join(' ')].join(' ').toLowerCase().indexOf(q) >= 0;
    });
    $('library-count').textContent = '共 ' + list.length + ' 位人物';
    $('character-grid').innerHTML = list.length ? list.map(function (c) {
      return '<div class="character-card" role="button" tabindex="0" data-id="' + c.id + '">' +
        '<div class="glow" style="background:linear-gradient(145deg,' + c.color + ',transparent)"></div>' +
        '<button class="add" data-add="' + c.id + '" title="加入群聊">＋</button>' +
        avatarHtml(c) +
        '<h3>' + esc(c.name) + (c.__custom ? '<span class="char-badge">自建</span>' : '') + '</h3>' +
        '<span class="en">' + esc(c.en) + '</span>' +
        '<p class="bio">' + esc(c.bio) + '</p>' +
        '<div class="tag-row">' + c.tags.map(function (t) { return '<span class="tag">' + esc(t) + '</span>'; }).join('') + '</div>' +
      '</div>';
    }).join('') : '<div class="empty" style="grid-column:1/-1"><b>没有找到相关人物</b>换个关键词试试</div>';

    document.querySelectorAll('.character-card').forEach(function (card) {
      card.onclick = function (e) {
        if (e.target.closest('[data-add]')) return;
        showCharacter(card.dataset.id);
      };
    });
    document.querySelectorAll('[data-add]').forEach(function (btn) {
      btn.onclick = function (e) {
        e.stopPropagation();
        pickGroupForCharacter(btn.dataset.add);
      };
    });
  }

  function showCharacter(id) {
    const c = CHARACTER_MAP[id];
    if (!c) return;
    const body =
      '<div class="detail-hero">' + avatarHtml(c, 'lg') +
        '<div><h3>' + esc(c.name) + '</h3><p>' + esc(c.en) + ' · ' + esc(c.title) + '</p>' +
        '<div class="tag-row" style="margin-top:8px">' + c.tags.map(function (t) { return '<span class="tag">' + esc(t) + '</span>'; }).join('') + '</div></div></div>' +
      '<div class="detail-bio">' + esc(c.bio) + '</div>' +
      '<div class="detail-label">试着这样问</div>' +
      '<div class="open-list">' + c.opens.map(function (o) { return '<button class="open-chip" data-open="' + esc(o) + '">' + esc(o) + '</button>'; }).join('') + '</div>' +
      '<div class="detail-label">角色设定（可展开查看）</div>' +
      '<div class="prompt-box">' + esc(personaPrompt(c)) + '</div>' +
      '<div class="detail-label">说明</div>' +
      '<div class="detail-bio" style="font-size:11.5px;color:var(--text-3)">' +
        (c.__custom
          ? '这是你自定义的角色，角色设定完全由你编写。AI 演绎内容不代表真实人物观点，也不构成投资、医疗或法律建议。'
          : '该角色由公开演讲、访谈与著作中的观点风格蒸馏而成，是 AI 演绎，不代表本人观点，也不提供投资建议。') +
      '</div>' +
      (c.__custom ? '<div class="btn-row" style="margin-top:14px"><button class="btn ghost" data-editchar="' + c.id + '">编辑角色</button><button class="btn danger" data-delchar="' + c.id + '">删除角色</button></div>' : '');
    const foot = '<button class="btn ghost" data-close="1">关闭</button><button class="btn primary" data-addgroup="' + c.id + '">加入群聊</button>';
    openModal(c.__custom ? '我的角色' : '人物详情', body, foot, function (root) {
      root.querySelectorAll('[data-addgroup]').forEach(function (b) {
        b.onclick = function () { closeModal(); pickGroupForCharacter(b.dataset.addgroup); };
      });
      root.querySelectorAll('[data-open]').forEach(function (b) {
        b.onclick = function () { closeModal(); pickGroupForCharacter(c.id, b.dataset.open); };
      });
      const editBtn = root.querySelector('[data-editchar]');
      if (editBtn) editBtn.onclick = function () { openCharacterEditor(c.id); };
      const delBtn = root.querySelector('[data-delchar]');
      if (delBtn) delBtn.onclick = function () { confirmDeleteCharacter(c.id); };
    });
  }

  /* ---------------- 自定义角色 ---------------- */

  const CHAR_COLORS = ['#c9974c', '#4c8dc9', '#6a9e6e', '#9a6fb5', '#c96f6f', '#4fa8a0', '#8a7fc0', '#b5794c'];

  function personaTemplate(name, title, desc) {
    return [
      '你是「' + (name || '某人物') + '」角色，' + (desc ? '基于公开资料中体现的下述特质蒸馏：' + desc : '依据公开可见的言论与经历蒸馏。'),
      '核心身份：' + (title || '自定义角色') + '。',
      '核心信念：（写出这个人物最看重的 2-3 件事，例如：长期主义、效率优先、实事求是）',
      '表达风格：（例如：冷静克制、爱用数据和类比、说话简短有力）',
      '面对争议时：（他会如何回应质疑、如何维护自己的立场）',
      '边界：不编造未公开的事实或内部消息，遇到不了解的问题用角色口吻坦诚说明。',
      '请始终用这个角色的口吻说话，直接输出内容，不要写「角色名：」前缀。'
    ].join('\n');
  }

  function openCharacterEditor(id) {
    const editing = id ? state.customCharacters.find(function (c) { return c.id === id; }) : null;
    const c = editing || { name: '', en: '', glyph: '', title: '', bio: '', category: 'custom', tags: [], color: CHAR_COLORS[0], opens: [], persona: '' };
    let chosenColor = c.color || CHAR_COLORS[0];

    const colorSwatches = CHAR_COLORS.map(function (col) {
      return '<button type="button" class="swatch" data-color="' + col + '" aria-label="选择颜色" style="width:26px;height:26px;border-radius:50%;border:2px solid ' +
        (col === chosenColor ? 'var(--gold)' : 'transparent') + ';background:' + col + ';cursor:pointer"></button>';
    }).join('');

    const body =
      '<div class="detail-bio" style="margin-bottom:14px">创建一个属于你的人物。填入基本信息与角色设定后，Ta 就能被搜索、拉进群聊，并参与自动接龙和辩论。</div>' +
      '<label class="field"><span>名字 *</span><input id="ce-name" type="text" maxlength="16" value="' + esc(c.name) + '" placeholder="例如：王阳明"></label>' +
      '<label class="field"><span>英文名 / 别名</span><input id="ce-en" type="text" maxlength="40" value="' + esc(c.en || '') + '" placeholder="例如：Wang Yangming"></label>' +
      '<div class="btn-row" style="gap:10px">' +
        '<label class="field" style="flex:1"><span>头像字</span><input id="ce-glyph" type="text" maxlength="2" value="' + esc(c.glyph || '') + '" placeholder="留空取名字首字"></label>' +
        '<label class="field" style="flex:1"><span>身份头衔</span><input id="ce-title" type="text" maxlength="30" value="' + esc(c.title || '') + '" placeholder="例如：心学创始人"></label>' +
      '</div>' +
      '<label class="field"><span>分类</span><select id="ce-category">' +
        [{ id: 'custom', name: '我的角色' }, { id: 'invest', name: '投资商业' }, { id: 'tech', name: '科技创业' }, { id: 'thought', name: '思想哲学' }].map(function (cat) {
          return '<option value="' + cat.id + '"' + (cat.id === c.category ? ' selected' : '') + '>' + cat.name + '</option>';
        }).join('') + '</select></label>' +
      '<label class="field"><span>一句话简介</span><input id="ce-bio" type="text" maxlength="80" value="' + esc(c.bio || '') + '" placeholder="用一句话说出这个人的特点"></label>' +
      '<label class="field"><span>标签（用逗号分隔）</span><input id="ce-tags" type="text" maxlength="80" value="' + esc((c.tags || []).join('，')) + '" placeholder="例如：长期主义，逆向思维"></label>' +
      '<label class="field"><span>试着这样问（用逗号分隔）</span><input id="ce-opens" type="text" maxlength="120" value="' + esc((c.opens || []).join('，')) + '" placeholder="例如：你怎么看当下内卷？，给年轻人一条建议"></label>' +
      '<div class="field"><span>头像颜色</span><div style="display:flex;gap:8px;flex-wrap:wrap" id="ce-colors">' + colorSwatches + '</div>' +
        '<span class="field-tip">也可以精确选择：<input id="ce-color" type="color" value="' + esc(chosenColor) + '" style="width:56px;height:30px;vertical-align:middle"></span></div>' +
      '<div class="detail-label">角色设定 / 人设提示词</div>' +
      '<div class="tpl-row"><button type="button" class="btn ghost" id="ce-tpl">填入模板</button><button type="button" class="btn ghost" id="ce-clear">清空</button></div>' +
      '<label class="field"><textarea id="ce-persona" maxlength="3000" placeholder="描述这个人的核心信念、表达风格、面对争议的反应……写得越具体，模仿得越像。">' + esc(c.persona || '') + '</textarea>' +
        '<span class="field-tip">建议 5-8 行。系统会自动附加安全检查规则（不编造事实、不冒充本人、不给投资建议）。</span></label>';

    const foot = '<button class="btn ghost" data-close="1">取消</button><button class="btn primary" data-save-char="1">' + (editing ? '保存修改' : '创建角色') + '</button>';
    openModal(editing ? '编辑角色' : '新建角色', body, foot, function (root) {
      function setColor(col) {
        chosenColor = col;
        root.querySelector('#ce-color').value = col;
        root.querySelectorAll('#ce-colors .swatch').forEach(function (s) {
          s.style.border = '2px solid ' + (s.dataset.color === col ? 'var(--gold)' : 'transparent');
        });
      }
      root.querySelectorAll('#ce-colors .swatch').forEach(function (s) {
        s.onclick = function () { setColor(s.dataset.color); };
      });
      root.querySelector('#ce-color').oninput = function () { setColor(this.value); };
      root.querySelector('#ce-tpl').onclick = function () {
        const name = root.querySelector('#ce-name').value.trim();
        const title = root.querySelector('#ce-title').value.trim();
        const bio = root.querySelector('#ce-bio').value.trim();
        root.querySelector('#ce-persona').value = personaTemplate(name, title, bio);
      };
      root.querySelector('#ce-clear').onclick = function () { root.querySelector('#ce-persona').value = ''; };

      root.querySelector('[data-save-char]').onclick = function () {
        const name = root.querySelector('#ce-name').value.trim();
        if (!name) { toast('请填写角色名字', true); return; }
        const persona = root.querySelector('#ce-persona').value.trim();
        if (!persona) { toast('请填写角色设定，或点「填入模板」', true); return; }
        const splitList = function (v) {
          return (v || '').split(/[,，、]/).map(function (s) { return s.trim(); }).filter(Boolean);
        };
        const char = {
          id: editing ? editing.id : ('custom_' + uid()),
          name: name,
          en: root.querySelector('#ce-en').value.trim(),
          glyph: root.querySelector('#ce-glyph').value.trim() || name.slice(0, 1),
          title: root.querySelector('#ce-title').value.trim(),
          bio: root.querySelector('#ce-bio').value.trim(),
          category: root.querySelector('#ce-category').value,
          tags: splitList(root.querySelector('#ce-tags').value),
          opens: splitList(root.querySelector('#ce-opens').value),
          color: chosenColor,
          persona: persona
        };
        if (editing) {
          state.customCharacters = state.customCharacters.map(function (x) { return x.id === char.id ? char : x; });
        } else {
          state.customCharacters.push(char);
        }
        if (autoRunning) stopAuto(false);
        mergeCustomCharacters(state.customCharacters);
        save();
        closeModal();
        renderLibrary();
        toast(editing ? '角色已更新' : ('「' + name + '」已创建，可以拉进群聊了'));
      };
    });
  }

  function confirmDeleteCharacter(id) {
    const c = CHARACTER_MAP[id];
    if (!c) return;
    const usedBy = state.groups.filter(function (g) { return g.memberIds.indexOf(id) >= 0; }).map(function (g) { return g.name; });
    const extra = usedBy.length ? '<div class="detail-bio" style="color:var(--danger);margin-top:8px">该角色已在群聊「' + esc(usedBy.join('、')) + '」中，删除后会同时从这些群里移除，历史发言保留。</div>' : '';
    openModal('删除角色', '<div class="detail-bio">确定删除「' + esc(c.name) + '」吗？此操作不可撤销。</div>' + extra,
      '<button class="btn ghost" data-close="1">取消</button><button class="btn danger" data-yes="1">确认删除</button>',
      function (root) {
        root.querySelector('[data-yes]').onclick = function () {
          if (autoRunning) stopAuto(false);
          state.customCharacters = state.customCharacters.filter(function (x) { return x.id !== id; });
          state.groups.forEach(function (g) {
            if (g.memberIds.indexOf(id) >= 0) {
              g.memberIds = g.memberIds.filter(function (x) { return x !== id; });
            }
          });
          mergeCustomCharacters(state.customCharacters);
          save();
          closeModal();
          renderLibrary();
          toast('角色已删除');
        };
      });
  }

  function pickGroupForCharacter(charId, prefill) {
    if (!state.groups.length) {
      openModal('先建一个群', '<div class="detail-bio">还没有群聊。创建一个群，再把「' + esc(CHARACTER_MAP[charId].name) + '」拉进来吧。</div>',
        '<button class="btn ghost" data-close="1">取消</button><button class="btn primary" data-newgroup="1">新建群聊</button>',
        function (root) {
          root.querySelector('[data-newgroup]').onclick = function () { closeModal(); openCreateGroup([charId]); };
        });
      return;
    }
    const body = '<div class="detail-bio" style="margin-bottom:12px">选择要加入的群聊</div><div class="pick-list">' +
      state.groups.map(function (g) {
        return '<button class="pick-item" data-g="' + g.id + '">' +
          '<div class="info"><strong>' + esc(g.name) + '</strong><small>' + g.memberIds.length + ' 位人物</small></div>' +
          '<svg viewBox="0 0 24 24"><path d="M9 5l7 7-7 7"/></svg></button>';
      }).join('') + '</div>';
    openModal('加入群聊', body, '<button class="btn ghost" data-close="1">取消</button>', function (root) {
      root.querySelectorAll('[data-g]').forEach(function (b) {
        b.onclick = function () {
          const g = state.groups.find(function (x) { return x.id === b.dataset.g; });
          if (g.memberIds.indexOf(charId) < 0) g.memberIds.push(charId);
          g.messages.push(systemMsg('「' + CHARACTER_MAP[charId].name + '」加入了群聊'));
          save();
          closeModal();
          toast('已加入「' + g.name + '」');
          if (prefill) { openChat(g.id); $('chat-input').value = prefill; }
        };
      });
    });
  }

  /* ---------------- 群聊列表 ---------------- */

  function systemMsg(text) {
    return { id: uid(), kind: 'system', text: text, ts: Date.now() };
  }

  function renderGroups() {
    $('group-count').textContent = state.groups.length + ' 个群';
    if (!state.groups.length) {
      $('group-list').innerHTML = '<div class="empty"><b>还没有群聊</b>点上面的按钮，创建一个属于你的群</div>';
      return;
    }
    $('group-list').innerHTML = state.groups.map(function (g) {
      const last = g.messages.length ? g.messages[g.messages.length - 1] : null;
      const preview = last ? (last.kind === 'user' ? '我：' : (last.speakerName ? last.speakerName + '：' : '')) + last.text : '还没有消息';
      const avatars = g.memberIds.slice(0, 4).map(function (id) { return avatarHtml(CHARACTER_MAP[id], 'sm'); }).join('');
      return '<button class="group-card" data-g="' + g.id + '">' +
        '<div class="avatar-stack">' + (avatars || '<div class="avatar sm" style="background:#333">?</div>') + '</div>' +
        '<div class="group-info"><strong>' + esc(g.name) + '</strong><small>' + esc(preview) + '</small></div>' +
        '<span class="group-time">' + (last ? timeStr(last.ts) : '') + '</span></button>';
    }).join('');
    document.querySelectorAll('.group-card').forEach(function (b) {
      b.onclick = function () { openChat(b.dataset.g); };
    });
  }

  function openCreateGroup(defaultMembers) {
    let selected = (defaultMembers || []).slice();
    const body =
      '<label class="field"><span>群聊名称</span><input id="new-group-name" type="text" maxlength="24" placeholder="例如：价值投资圆桌"></label>' +
      '<div class="detail-label">选择人物（至少 2 位，方便辩论）</div>' +
      '<div class="pick-list" id="new-group-picks">' + CHARACTERS.map(function (c) {
        return '<button class="pick-item' + (selected.indexOf(c.id) >= 0 ? ' selected' : '') + '" data-c="' + c.id + '">' +
          avatarHtml(c, 'sm') + '<div class="info"><strong>' + esc(c.name) + '</strong><small>' + esc(c.title) + '</small></div>' +
          '<div class="check">✓</div></button>';
      }).join('') + '</div>';
    const foot = '<button class="btn ghost" data-close="1">取消</button><button class="btn primary" data-create="1">创建群聊</button>';
    openModal('新建群聊', body, foot, function (root) {
      setTimeout(function () { root.querySelector('#new-group-name').focus(); }, 100);
      root.querySelectorAll('[data-c]').forEach(function (b) {
        b.onclick = function () {
          const id = b.dataset.c;
          const i = selected.indexOf(id);
          if (i >= 0) selected.splice(i, 1); else selected.push(id);
          b.classList.toggle('selected', i < 0);
        };
      });
      root.querySelector('[data-create]').onclick = function () {
        const name = root.querySelector('#new-group-name').value.trim();
        if (!name) { toast('给群聊起个名字吧', true); return; }
        if (selected.length < 1) { toast('至少选择一位人物', true); return; }
        const g = {
          id: uid(), name: name, memberIds: selected.slice(), createdAt: Date.now(),
          messages: [systemMsg('群聊「' + name + '」已创建 · ' + selected.map(function (id) { return CHARACTER_MAP[id].name; }).join('、') + ' 已入群')]
        };
        state.groups.unshift(g);
        save();
        closeModal();
        renderGroups();
        openChat(g.id);
      };
    });
  }

  function openManageGroup() {
    const g = activeGroup();
    if (!g) return;
    let selected = g.memberIds.slice();
    const body =
      '<label class="field"><span>群聊名称</span><input id="edit-group-name" type="text" maxlength="24" value="' + esc(g.name) + '"></label>' +
      '<div class="detail-label">群成员（取消勾选即可移出）</div>' +
      '<div class="pick-list">' + CHARACTERS.map(function (c) {
        return '<button class="pick-item' + (selected.indexOf(c.id) >= 0 ? ' selected' : '') + '" data-c="' + c.id + '">' +
          avatarHtml(c, 'sm') + '<div class="info"><strong>' + esc(c.name) + '</strong><small>' + esc(c.title) + '</small></div>' +
          '<div class="check">✓</div></button>';
      }).join('') + '</div>';
    const foot = '<button class="btn danger" data-delete="1">解散群</button><button class="btn ghost" data-close="1">取消</button><button class="btn primary" data-save="1">保存</button>';
    openModal('群聊管理', body, foot, function (root) {
      root.querySelectorAll('[data-c]').forEach(function (b) {
        b.onclick = function () {
          const id = b.dataset.c;
          const i = selected.indexOf(id);
          if (i >= 0) selected.splice(i, 1); else selected.push(id);
          b.classList.toggle('selected', i < 0);
        };
      });
      root.querySelector('[data-save]').onclick = function () {
        const name = root.querySelector('#edit-group-name').value.trim();
        if (name) g.name = name;
        g.memberIds = selected.slice();
        save(); closeModal(); renderChatHeader(); toast('已保存');
      };
      root.querySelector('[data-delete]').onclick = function () {
        closeModal();
        openModal('确认解散', '<div class="detail-bio">解散「' + esc(g.name) + '」将删除该群全部消息，此操作不可撤销。</div>',
          '<button class="btn ghost" data-close="1">取消</button><button class="btn danger" data-yes="1">确认解散</button>',
          function (r2) {
            r2.querySelector('[data-yes]').onclick = function () {
              state.groups = state.groups.filter(function (x) { return x.id !== g.id; });
              state.activeGroupId = null; save(); closeModal(); closeChat(); toast('群聊已解散');
            };
          });
      };
    });
  }

  /* ---------------- 群聊界面 ---------------- */

  function renderChatHeader() {
    const g = activeGroup();
    if (!g) return;
    $('chat-title').textContent = g.name;
    $('chat-subtitle').textContent = g.memberIds.length + ' 位人物 · ' + (state.settings.thinking ? '思考模式' : '快速模式') + ' · ' + state.settings.model;
  }

  function renderMessages(scrollBottom) {
    const g = activeGroup();
    if (!g) return;
    const box = $('messages');
    box.innerHTML = g.messages.map(function (m) {
      if (m.kind === 'system') {
        return '<div class="msg system"><div class="msg-body"><div class="bubble">' + esc(m.text) + '</div></div></div>';
      }
      if (m.kind === 'user') {
        return '<div class="msg user"><div class="msg-body"><div class="msg-meta"><b>我</b><span>' + timeStr(m.ts) + '</span></div>' +
          '<div class="bubble">' + esc(m.text) + '</div></div></div>';
      }
      const c = CHARACTER_MAP[m.speakerId];
      const name = m.speakerName || (c ? c.name : '角色');
      const side = m.side ? '<span class="side">' + esc(m.side) + '</span>' : '';
      return '<div class="msg' + (m.kind === 'error' ? ' error' : '') + '">' +
        avatarHtml(c, 'sm', m.speakerId === '__moderator__' ? '主' : undefined) +
        '<div class="msg-body"><div class="msg-meta"><b>' + esc(name) + '</b>' + side + '<span>' + timeStr(m.ts) + '</span></div>' +
        '<div class="bubble">' + esc(m.text) + '</div></div></div>';
    }).join('');
    if (scrollBottom) setTimeout(function () { box.scrollTop = box.scrollHeight; }, 30);
  }

  function pushMessage(g, msg) {
    g.messages.push(Object.assign({ id: uid(), ts: Date.now() }, msg));
    save();
    renderMessages(true);
  }

  function setTyping(on, label) {
    $('typing').classList.toggle('hidden', !on);
    if (label) $('typing-label').textContent = label;
    if (on) setTimeout(function () { const b = $('messages'); b.scrollTop = b.scrollHeight; }, 30);
  }

  /* ---------------- API 调用 ---------------- */

  window.__qyhCb = function (id, jsonStr) {
    const fn = window['cb_' + id];
    if (fn) { delete window['cb_' + id]; try { fn(JSON.parse(jsonStr)); } catch (e) { fn({ ok: false, error: '回调解析失败' }); } }
  };

  function apiPayload(messages, extra) {
    const s = state.settings;
    const payload = {
      baseUrl: s.baseUrl || DEFAULT_SETTINGS.baseUrl,
      apiKey: s.apiKey,
      model: s.model === '__custom__' ? (s.customModel || 'deepseek-flash') : s.model,
      messages: messages,
      thinking: !!s.thinking,
      maxTokens: Number(s.maxTokens) || 800,
      temperature: Number(s.temperature) || 0.85
    };
    return Object.assign(payload, extra || {});
  }

  function requestChat(payload) {
    if (window.NativeBridge && window.NativeBridge.chat) {
      return new Promise(function (resolve) {
        const id = ++cbSeq;
        window['cb_' + id] = function (res) { resolve(res); };
        try {
          window.NativeBridge.chat(JSON.stringify(payload), String(id));
        } catch (e) {
          resolve({ ok: false, error: '桥接调用失败：' + e.message });
        }
        setTimeout(function () {
          if (window['cb_' + id]) { delete window['cb_' + id]; resolve({ ok: false, error: '请求超时，请检查网络或 API Key' }); }
        }, 180000);
      });
    }
    const isWeb = location.protocol === 'http:' || location.protocol === 'https:';
    const url = isWeb ? '/api/chat' : (payload.baseUrl.replace(/\/$/, '') + '/chat/completions');
    return fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload)
    }).then(function (r) {
      return r.json().then(function (d) {
        if (!r.ok) return { ok: false, error: (d.error && d.error.message) || JSON.stringify(d) };
        const choice = d.choices && d.choices[0];
        return { ok: true, content: (choice && choice.message && choice.message.content) || '', usage: d.usage };
      });
    }).catch(function (e) {
      return { ok: false, error: '网络错误：' + e.message + (isWeb ? '（请用本地服务打开网页版）' : '') };
    });
  }

  function groupContextMessages(g) {
    return g.messages.filter(function (m) { return m.kind !== 'error' && m.kind !== 'system'; }).slice(-14).map(function (m) {
      if (m.kind === 'user') return { role: 'user', name: '我', content: m.text };
      if (m.kind === 'character') return { role: 'user', name: m.speakerName, content: m.text };
      if (m.kind === 'system') return { role: 'user', name: '主持人', content: m.text };
      return { role: 'user', content: m.text };
    });
  }

  function speak(g, char, extraInstruction) {
    const scene = '\n\n【当前场景】你正在一个名为「' + g.name + '」的群聊里发言。群内成员：' +
      g.memberIds.map(function (id) { return CHARACTER_MAP[id] ? CHARACTER_MAP[id].name : id; }).join('、') +
      '。请针对群内最近的对话自然接话，可以赞同、反驳或补充，不要复读别人说过的话。' +
      (extraInstruction || '');
    const messages = [{ role: 'system', content: personaPrompt(char) + scene }].concat(groupContextMessages(g));
    return requestChat(apiPayload(messages)).then(function (res) {
      if (!res.ok) throw new Error(res.error);
      return (res.content || '').trim() || '（这次没有说出什么）';
    });
  }

  /* ---------------- 发消息 ---------------- */

  function isStopWord(text) {
    return /^(停止|停|结束|stop|quit|end)$/i.test(text.replace(/[。！!？?\s]+$/, ''));
  }

  function sendMessage() {
    if (busy && !autoRunning) { toast('上一位还在说话，稍等一下'); return; }
    const g = activeGroup();
    if (!g) return;
    const input = $('chat-input');
    const text = input.value.trim();
    if (!text) return;

    // 输入「停止」优先处理：结束自动对话
    if (isStopWord(text)) {
      input.value = '';
      autoResize(input);
      if (autoRunning) stopAuto(true);
      else toast('当前没有进行中的自动对话');
      return;
    }

    if (!state.settings.apiKey) {
      toast('请先在「设置」里填写 API Key', true);
      switchView('settings');
      return;
    }
    if (!g.memberIds.length) { toast('群里还没有人物', true); return; }

    input.value = '';
    autoResize(input);
    pushMessage(g, { kind: 'user', text: text });

    // 自动对话期间：用户插话直接进入上下文，由人物接力回应
    if (autoRunning) {
      toast('已插话，人物会接着聊');
      return;
    }

    // 核心：发一句话即开启人物接龙。A 回应你，B 回应 A，C 回应 B……持续到你喊停。
    startAuto('chat', g, null);
  }

  function runSequence(tasks) {
    let p = Promise.resolve();
    tasks.forEach(function (t) { p = p.then(t).catch(function () {}); });
    return p;
  }

  function autoResize(el) {
    el.style.height = 'auto';
    el.style.height = Math.min(el.scrollHeight, 110) + 'px';
  }

  /* ---------------- 持续自主对话 / 辩论引擎 ---------------- */

  const DEBATE_TOPICS = [
    'AI 会不会取代人类教师？',
    '价值投资在今天还有效吗？',
    '技术乐观主义是必要的吗？',
    '内卷是个人问题还是结构问题？'
  ];

  const CHAT_TOPICS = [
    '如果只能给年轻人一条建议，你会说什么？',
    '什么是真正的长期主义？',
    '失败之后该怎么重新出发？',
    '你最想反驳当下流行的哪个观点？'
  ];

  function autoMembers(g) {
    return g.memberIds.map(function (id) { return CHARACTER_MAP[id]; }).filter(Boolean);
  }

  function phaseInstruction(phase) {
    if (phase === '开篇立论') return '请清晰陈述你的核心主张和最重要的理由，不要攻击对方。';
    if (phase === '交叉质询') return '请直接回应对手上一段发言中的漏洞，并提出一个尖锐的问题。要有交锋感。';
    if (phase === '自由辩论') return '请针对场上最新观点自由交锋，可以反驳、补充或转换战场。';
    return '请做更深一层的追问，逼对方给出论据，而不是停留在口号。';
  }

  function currentDebatePhase() {
    const g = activeGroup();
    const n = g ? Math.max(1, autoMembers(g).length) : 1;
    const round = Math.floor(autoTurn / n);
    if (round === 0) return '开篇立论';
    return ['交叉质询', '自由辩论', '深度追问'][(round - 1) % 3];
  }

  function updateAutoBanner() {
    const b = $('debate-banner');
    if (!autoRunning) { b.classList.add('hidden'); return; }
    b.classList.remove('hidden');
    const phase = autoMode === 'debate' ? currentDebatePhase() : '圆桌对话';
    $('debate-phase').textContent = phase + ' · 第 ' + (autoTurn + 1) + ' 轮';
    $('debate-topic').textContent = autoMode === 'debate'
      ? autoTopic
      : (autoTopic || '人物正在互相回应…');
  }

  function openAutoChatModal() {
    const g = activeGroup();
    if (!g) return;
    if (g.memberIds.length < 2) { toast('至少需要两位人物才能自主对话', true); return; }
    if (autoRunning) { toast('对话正在进行中，输入「停止」可结束', true); return; }
    if (busy) { toast('等当前发言结束后再开启', true); return; }
    if (!state.settings.apiKey) { toast('请先在「设置」里填写 API Key', true); switchView('settings'); return; }
    const body =
      '<div class="detail-bio">开启后，群内人物会自行轮流发言、互相回应与反驳，直到你输入「停止」或点顶部的停止按钮。你随时可以插话，他们会接着你的话聊。</div>' +
      '<label class="field" style="margin-top:14px"><span>开场话题（可留空，从最近的聊天继续）</span><input id="auto-topic-input" type="text" maxlength="80" placeholder="例如：什么是真正的长期主义？"></label>' +
      '<div class="detail-label">灵感话题</div>' +
      '<div class="open-list">' + CHAT_TOPICS.map(function (t) { return '<button class="open-chip" data-topic="' + esc(t) + '">' + esc(t) + '</button>'; }).join('') + '</div>' +
      '<div class="detail-bio" style="font-size:11px;color:var(--text-3);margin-top:14px">发言间隔默认 2.5 秒，可在「设置 → 自动对话间隔」调整。</div>';
    const foot = '<button class="btn ghost" data-close="1">取消</button><button class="btn primary" data-start="1">开始对话</button>';
    openModal('开启自主对话', body, foot, function (root) {
      setTimeout(function () { root.querySelector('#auto-topic-input').focus(); }, 100);
      root.querySelectorAll('[data-topic]').forEach(function (b) {
        b.onclick = function () { root.querySelector('#auto-topic-input').value = b.dataset.topic; };
      });
      root.querySelector('[data-start]').onclick = function () {
        const topic = root.querySelector('#auto-topic-input').value.trim();
        closeModal();
        startAuto('chat', g, topic);
      };
    });
  }

  function openDebateModal() {
    const g = activeGroup();
    if (!g) return;
    if (g.memberIds.length < 2) { toast('至少需要两位人物才能辩论', true); return; }
    if (autoRunning) { toast('对话正在进行中，输入「停止」可结束', true); return; }
    if (busy) { toast('等当前发言结束后再开启', true); return; }
    if (!state.settings.apiKey) { toast('请先在「设置」里填写 API Key', true); switchView('settings'); return; }
    const body =
      '<div class="detail-bio">设定辩题后，系统交替分配正反方，持续辩论下去，直到你输入「停止」。停止时会由主持人总结。</div>' +
      '<label class="field" style="margin-top:14px"><span>辩题</span><input id="debate-topic-input" type="text" maxlength="80" placeholder="例如：AI 会不会取代人类教师？"></label>' +
      '<div class="detail-label">灵感话题</div>' +
      '<div class="open-list">' + DEBATE_TOPICS.map(function (t) { return '<button class="open-chip" data-topic="' + esc(t) + '">' + esc(t) + '</button>'; }).join('') + '</div>';
    const foot = '<button class="btn ghost" data-close="1">取消</button><button class="btn primary" data-start="1">开始辩论</button>';
    openModal('发起持续辩论', body, foot, function (root) {
      setTimeout(function () { root.querySelector('#debate-topic-input').focus(); }, 100);
      root.querySelectorAll('[data-topic]').forEach(function (b) {
        b.onclick = function () { root.querySelector('#debate-topic-input').value = b.dataset.topic; };
      });
      root.querySelector('[data-start]').onclick = function () {
        const topic = root.querySelector('#debate-topic-input').value.trim();
        if (!topic) { toast('请填写辩题', true); return; }
        closeModal();
        startAuto('debate', g, topic);
      };
    });
  }

  function startAuto(mode, g, topic) {
    if (autoRunning) return;
    if (!state.settings.apiKey) { toast('请先在「设置」里填写 API Key', true); switchView('settings'); return; }
    const members = autoMembers(g);
    if (members.length < 2) { toast('至少需要两位人物', true); return; }

    autoRunning = true;
    autoMode = mode;
    autoTurn = 0;
    autoTopic = topic || '';
    autoSides = {};
    autoGeneration++;

    if (mode === 'debate') {
      members.forEach(function (c, i) { autoSides[c.id] = i % 2 === 0 ? '正方' : '反方'; });
      const pro = members.filter(function (c) { return autoSides[c.id] === '正方'; }).map(function (c) { return c.name; }).join('、');
      const con = members.filter(function (c) { return autoSides[c.id] === '反方'; }).map(function (c) { return c.name; }).join('、');
      pushMessage(g, systemMsg('【辩论开始】辩题：' + topic + '\n正方：' + pro + '　反方：' + con + '\n输入「停止」结束'));
    } else if (topic) {
      pushMessage(g, systemMsg('【自主对话开始】话题：' + topic + '\n输入「停止」结束'));
    } else {
      pushMessage(g, systemMsg('【自主对话开始】人物将自行轮流发言，输入「停止」结束'));
    }

    updateAutoBanner();
    autoTimer = setTimeout(autoStep, 900);
  }

  function buildAutoInstruction(c, phase) {
    const g = activeGroup();
    const history = g ? g.messages.filter(function (m) { return m.kind !== 'error' && m.kind !== 'system'; }) : [];
    const last = history[history.length - 1];
    let lastSpeaker = '';
    if (last) {
      if (last.kind === 'user') lastSpeaker = '用户「我」';
      else if (last.kind === 'character') lastSpeaker = '「' + (last.speakerName || '某位成员') + '」';
    }
    const replyHint = lastSpeaker
      ? '上一条发言来自 ' + lastSpeaker + '。你必须直接回应 ' + lastSpeaker + ' 刚说的具体内容（赞同、反驳、追问或补充），不要自说自话，也不要假装没看见。'
      : '请自然开启话题。';

    if (autoMode === 'debate') {
      const side = autoSides[c.id];
      const members = g ? autoMembers(g) : [];
      const opponent = members.find(function (m) { return autoSides[m.id] && autoSides[m.id] !== side; });
      return '\n\n【持续辩论】辩题：' + autoTopic + '。你的立场：' + side + '。当前环节：' + phase +
        '。' + phaseInstruction(phase) +
        (opponent ? ' 你的主要对手是「' + opponent.name + '」。' : '') +
        ' ' + replyHint +
        ' 针对对手刚刚说过的话具体反驳或追问，不要重复你之前的论点，保持角色口吻，直接输出发言内容。';
    }
    const variety = autoTurn % 5 === 4
      ? ' 这一轮请你把话题往前推进：提出一个新角度，或向某位同伴抛出一个问题。'
      : '';
    return '\n\n【自主圆桌对话】群里的人物正在自行接龙交谈。' + replyHint +
      ' 可以赞同并补充、提出反驳、追问细节，或换个角度，但一定要和上一条发言形成来回。' +
      ' 不要复述别人说过的话，不要每次都以「我认为」开头，保持你角色的语言风格。' +
      (autoTopic ? ' 本场话题：' + autoTopic + '。' : '') + variety;
  }

  function autoStep() {
    if (!autoRunning) return;
    const g = activeGroup();
    if (!g) { stopAuto(false); return; }
    const gen = autoGeneration;
    const members = autoMembers(g);
    if (members.length < 2) { stopAuto(false); return; }

    const c = members[autoTurn % members.length];
    const phase = autoMode === 'debate' ? currentDebatePhase() : '圆桌对话';
    setTyping(true, c.name + ' · ' + phase);

    speak(g, c, buildAutoInstruction(c, phase)).then(function (reply) {
      if (!autoRunning || gen !== autoGeneration) return;
      setTyping(false);
      pushMessage(g, {
        kind: 'character', speakerId: c.id, speakerName: c.name,
        side: autoSides[c.id] || null, text: reply
      });
      autoTurn++;
      updateAutoBanner();
      scheduleAutoStep();
    }).catch(function (err) {
      if (!autoRunning || gen !== autoGeneration) return;
      setTyping(false);
      pushMessage(g, { kind: 'error', speakerId: c.id, speakerName: c.name, text: '调用失败：' + err.message });
      autoTurn++;
      scheduleAutoStep();
    });
  }

  function scheduleAutoStep() {
    if (!autoRunning) return;
    clearTimeout(autoTimer);
    const base = Number(state.settings.interval) || 2500;
    const jitter = Math.round((Math.random() - 0.5) * 600);
    autoTimer = setTimeout(autoStep, Math.max(600, base + jitter));
  }

  function generateModeratorSummary(g) {
    if (!state.settings.apiKey) return;
    busy = true;
    setTyping(true, '主持人正在总结');
    const transcript = g.messages.slice(-24).map(function (m) {
      return (m.speakerName || (m.kind === 'user' ? '我' : '主持人')) + '：' + m.text;
    }).join('\n');
    const modPrompt = '你是群英会辩论主持人。下面是一场持续辩论的记录。请用中文写一段 150-250 字的总结：' +
      '1) 分别点出正方与反方最有力的一个论点；2) 指出双方共同的盲点；3) 提出一个不偏袒任何一方的开放式追问。' +
      '不要宣布输赢，不要写「主持人：」前缀，直接输出正文。\n\n辩题：' + autoTopic + '\n\n辩论记录：\n' + transcript;
    requestChat(apiPayload([{ role: 'system', content: modPrompt }], { maxTokens: 600 })).then(function (res) {
      setTyping(false);
      busy = false;
      if (res.ok) {
        pushMessage(g, { kind: 'character', speakerId: '__moderator__', speakerName: '主持人', text: (res.content || '').trim() });
      } else {
        pushMessage(g, { kind: 'error', speakerId: '__moderator__', speakerName: '主持人', text: '总结失败：' + res.error });
      }
    }).catch(function (e) {
      setTyping(false);
      busy = false;
      toast('总结失败：' + e.message, true);
    });
  }

  function stopAuto(withSummary) {
    if (!autoRunning) return;
    const g = activeGroup();
    const mode = autoMode;
    const turns = autoTurn;
    autoGeneration++;
    autoRunning = false;
    clearTimeout(autoTimer);
    autoTimer = null;
    setTyping(false);
    $('debate-banner').classList.add('hidden');
    if (g) pushMessage(g, systemMsg('【自动对话结束】共 ' + turns + ' 轮发言'));
    toast('已停止自动对话');
    if (withSummary && mode === 'debate' && g) generateModeratorSummary(g);
  }

  /* ---------------- 设置 ---------------- */

  function syncSettingsUI() {
    const s = state.settings;
    $('setting-provider').value = s.provider;
    $('setting-baseurl').value = s.baseUrl;
    $('setting-model').value = s.model;
    $('setting-custom-model').value = s.customModel || '';
    $('setting-apikey').value = s.apiKey;
    $('setting-thinking').checked = !!s.thinking;
    $('setting-maxtokens').value = s.maxTokens;
    $('max-tokens-label').textContent = s.maxTokens;
    $('setting-interval').value = s.interval || 2500;
    $('interval-label').textContent = ((s.interval || 2500) / 1000).toFixed(1) + ' 秒';
    $('custom-model-wrap').classList.toggle('hidden', s.model !== '__custom__');
    document.querySelectorAll('[data-theme-opt]').forEach(function (b) {
      b.classList.toggle('active', b.dataset.themeOpt === (s.theme || 'light'));
    });
    $('test-result').textContent = '';
    $('test-result').className = 'test-result';
  }

  function collectSettings() {
    state.settings.provider = $('setting-provider').value;
    state.settings.baseUrl = $('setting-baseurl').value.trim() || DEFAULT_SETTINGS.baseUrl;
    state.settings.model = $('setting-model').value;
    state.settings.customModel = $('setting-custom-model').value.trim();
    state.settings.apiKey = $('setting-apikey').value.trim();
    state.settings.thinking = $('setting-thinking').checked;
    state.settings.maxTokens = Number($('setting-maxtokens').value);
    state.settings.interval = Number($('setting-interval').value) || 2500;
    save();
    renderChatHeader();
  }

  function testConnection() {
    collectSettings();
    const el = $('test-result');
    el.className = 'test-result';
    el.textContent = '正在连接…';
    if (!state.settings.apiKey) { el.className = 'test-result err'; el.textContent = '请先填写 API Key'; return; }
    requestChat(apiPayload([{ role: 'user', content: '请只回复两个字：收到' }], { maxTokens: 30 })).then(function (res) {
      if (res.ok) {
        el.className = 'test-result ok';
        el.textContent = '连接成功 · 模型返回：' + (res.content || '').slice(0, 40);
      } else {
        el.className = 'test-result err';
        el.textContent = '连接失败：' + String(res.error).slice(0, 180);
      }
    });
  }

  /* ---------------- 服务方案（应用内简版） ---------------- */

  const ARCH_HTML =
    '<div class="arch-doc">' +
    '<h3>你真正的问题：有了用户，模型服务怎么给？</h3>' +
    '<p>本质上是在选「谁持有 API Key、谁承担token成本、谁做限流与计费」。三条路线：</p>' +
    '<table><tr><th>方案</th><th>做法</th><th>适合</th></tr>' +
    '<tr><td>BYOK 直连<br>（当前版本）</td><td>用户自己填 Key，App 直接调 DeepSeek。你零服务器、零成本。</td><td>自己试用、内测、极客用户</td></tr>' +
    '<tr><td>后端代理</td><td>Key 放服务端，App 只跟你的后端说话。你能限流、计费、隐藏 Prompt、做审计。</td><td>有付费用户、要控制成本</td></tr>' +
    '<tr><td>平台化</td><td>多租户 + 账户体系 + 订阅套餐 + 内容风控 + 可观测性 + 角色市场。</td><td>规模化运营</td></tr></table>' +
    '<h3>推荐路径</h3><p>先用当前版本验证「人物角色 + 群聊辩论」是不是有人愿意用；确认需求后，把请求收敛到一个后端网关，前端不再接触 Key。</p>' +
    '<h3>后端代理必备组件</h3><ul>' +
    '<li><b>鉴权与账户</b>：登录、用户 ID、套餐与额度。</li>' +
    '<li><b>网关与限流</b>：每用户 QPS / 每日 token 上限、并发队列、熔断降级。</li>' +
    '<li><b>编排层</b>：人物 Prompt 版本管理、群聊轮次控制、辩论状态机、上下文裁剪。</li>' +
    '<li><b>成本与可观测</b>：记录每次调用 usage、按用户归集成本、日志与追踪。</li>' +
    '<li><b>安全合规</b>：提示注入防护、输出审核、用户协议、生成内容标识、敏感人物表述边界。</li>' +
    '</ul>' +
    '<h3>成本量级（以 DeepSeek 官网现价估算）</h3>' +
    '<p>' +
    '<code>deepseek-flash</code> 闲时：输入 1 元 / 百万 token（缓存未命中），输出 4 元 / 百万 token；高峰翻倍。<br>' +
    '<code>deepseek-v4-pro</code> 闲时：输入 4.5 元，输出 13.5 元 / 百万 token。<br>' +
    '假设一场群聊 3 位人物各回复一次，输入约 4,500 token、输出约 1,500 token，Flash 闲时约 ' +
    '<b>0.0105 元/轮</b>。1,000 位用户每天 10 轮 ≈ 105 元/天，约 3,000 元/月。' +
    '</p>' +
    '<h3>两个必须提前处理的风险</h3><ul>' +
    '<li><b>人物权益</b>：明确标注「AI 角色化演绎，非本人观点」，避免冒充、误导与肖像/名誉争议。</li>' +
    '<li><b>Key 与成本失控</b>：客户端存 Key 有泄露风险；上线后务必改为后端代理并设额度上限。</li>' +
    '</ul>' +
    '<p style="color:var(--text-3);font-size:11px">价格与模型名以 DeepSeek 官方文档为准，随官网调整。</p>' +
    '</div>';

  /* ---------------- 事件绑定 ---------------- */

  function bind() {
    document.querySelectorAll('.tab').forEach(function (t) {
      t.onclick = function () { switchView(t.dataset.view); };
    });
    $('btn-info').onclick = function () {
      openModal('服务说明', ARCH_HTML, '<button class="btn primary" data-close="1">知道了</button>');
    };
    $('btn-architecture').onclick = function () {
      openModal('服务方案', ARCH_HTML, '<button class="btn primary" data-close="1">关闭</button>');
    };

    $('search-input').value = state.ui.search || '';
    $('search-input').oninput = function () { state.ui.search = this.value; save(); renderLibrary(); };
    $('clear-search').onclick = function () { $('search-input').value = ''; state.ui.search = ''; save(); renderLibrary(); };

    document.querySelectorAll('[data-theme-opt]').forEach(function (b) {
      b.onclick = function () {
        state.settings.theme = b.dataset.themeOpt;
        save();
        applyTheme();
        toast('已切换为' + ({ light: '浅色', dark: '深色', system: '跟随系统' }[state.settings.theme]) + '主题');
      };
    });

    $('btn-create-group').onclick = function () { openCreateGroup(); };
    $('btn-new-character').onclick = function () { openCharacterEditor(null); };

    $('btn-chat-back').onclick = closeChat;
    $('btn-manage').onclick = openManageGroup;
    $('btn-auto').onclick = openAutoChatModal;
    $('btn-debate').onclick = openDebateModal;
    $('btn-stop-debate').onclick = function () { stopAuto(true); };
    $('btn-send').onclick = sendMessage;
    $('chat-input').oninput = function () { autoResize(this); };
    $('chat-input').onkeydown = function (e) {
      if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); sendMessage(); }
    };
    $('btn-mention').onclick = function () {
      const g = activeGroup();
      if (!g) return;
      const body = '<div class="detail-bio" style="margin-bottom:12px">选择一位人物，@TA 单独发言</div><div class="pick-list">' +
        g.memberIds.map(function (id) {
          const c = CHARACTER_MAP[id];
          return c ? '<button class="pick-item" data-m="@' + esc(c.name) + ' ">' + avatarHtml(c, 'sm') +
            '<div class="info"><strong>' + esc(c.name) + '</strong><small>' + esc(c.title) + '</small></div></button>' : '';
        }).join('') + '</div>';
      openModal('@ 成员', body, '<button class="btn ghost" data-close="1">取消</button>', function (root) {
        root.querySelectorAll('[data-m]').forEach(function (b) {
          b.onclick = function () {
            const input = $('chat-input');
            input.value += b.dataset.m;
            input.focus(); autoResize(input); closeModal();
          };
        });
      });
    };

    $('setting-provider').onchange = function () {
      if (this.value === 'deepseek') {
        $('setting-baseurl').value = 'https://api.deepseek.com';
        $('setting-model').value = 'deepseek-flash';
        $('custom-model-wrap').classList.add('hidden');
      } else {
        $('custom-model-wrap').classList.toggle('hidden', $('setting-model').value !== '__custom__');
      }
      collectSettings();
    };
    $('setting-model').onchange = function () {
      $('custom-model-wrap').classList.toggle('hidden', this.value !== '__custom__');
      collectSettings();
    };
    $('btn-toggle-key').onclick = function () {
      const i = $('setting-apikey');
      const show = i.type === 'password';
      i.type = show ? 'text' : 'password';
      this.textContent = show ? '隐藏' : '显示';
    };
    $('setting-maxtokens').oninput = function () { $('max-tokens-label').textContent = this.value; };
    $('setting-interval').oninput = function () {
      $('interval-label').textContent = (Number(this.value) / 1000).toFixed(1) + ' 秒';
      state.settings.interval = Number(this.value);
      save();
    };
    $('btn-save-settings').onclick = function () { collectSettings(); toast('设置已保存'); };
    $('btn-test').onclick = testConnection;

    $('btn-export').onclick = function () {
      const blob = new Blob([JSON.stringify(state, null, 2)], { type: 'application/json' });
      const a = document.createElement('a');
      a.href = URL.createObjectURL(blob);
      a.download = 'qunyinghui-backup.json';
      a.click();
      setTimeout(function () { URL.revokeObjectURL(a.href); }, 1000);
      toast('已导出备份文件');
    };
    $('btn-clear').onclick = function () {
      openModal('清空消息', '<div class="detail-bio">将删除所有群聊的消息记录，人物和群聊本身会保留。此操作不可撤销。</div>',
        '<button class="btn ghost" data-close="1">取消</button><button class="btn danger" data-yes="1">确认清空</button>',
        function (root) {
          root.querySelector('[data-yes]').onclick = function () {
            state.groups.forEach(function (g) { g.messages = []; });
            save(); closeModal(); toast('消息已清空');
          };
        });
    };

    window.__onBack = function () {
      if (modalCleanup) { closeModal(); return true; }
      if (document.body.classList.contains('in-chat')) { closeChat(); return true; }
      if (activeView !== 'library') { switchView('library'); return true; }
      return false;
    };
  }

  /* ---------------- 启动 ---------------- */

  bind();
  renderLibrary();
  switchView('library');
})();
