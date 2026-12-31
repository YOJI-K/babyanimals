// 投稿の管理（/admin/visits/）。合言葉は Cloudflare の Secret「VISITS_ADMIN_TOKEN」と照合される
(() => {
  const API = ['localhost', '127.0.0.1'].includes(location.hostname)
    ? 'http://localhost:8787/visits/admin' : 'https://babyanimals-worker.co-az-mu.workers.dev/visits/admin';
  const KEY = 'dbb_visits_admin';
  const app = document.getElementById('app');
  const el = (tag, props = {}, ...kids) => { const n = Object.assign(document.createElement(tag), props); n.append(...kids); return n; };
  const token = () => { try { return localStorage.getItem(KEY) || ''; } catch { return ''; } };
  const call = async (path, init = {}) => {
    const res = await fetch(API + path, { ...init, headers: { ...init.headers, Authorization: `Bearer ${token()}` } });
    if (!res.ok) { const d = await res.json().catch(() => ({})); throw Object.assign(new Error(d.error || '通信に失敗しました。'), { status: res.status }); }
    return res;
  };
  const LABEL = { public: '公開中', pending: '承認待ち', hidden: '非表示' };

  function login(message = '') {
    const input = el('input', { type: 'password', autocomplete: 'current-password', required: true });
    const f = el('form', {}, el('label', {}, '合言葉', input), el('button', { type: 'submit', textContent: '開く' }), el('p', { className: 'error', textContent: message }));
    f.addEventListener('submit', (e) => { e.preventDefault(); localStorage.setItem(KEY, input.value.trim()); load(); });
    app.replaceChildren(f);
  }

  function item(v) {
    const act = (label, action, cls = '') => {
      const b = el('button', { type: 'button', textContent: label, className: cls });
      let armed = action !== 'delete';
      b.addEventListener('click', async () => {
        if (!armed) { armed = true; b.textContent = 'もう一度押すと、写真ごと完全に削除します'; return; }
        b.disabled = true;
        try { await call(`/${v.id}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ action }) }); await load(); }
        catch (e) { b.disabled = false; b.textContent = e.message; }
      });
      return b;
    };
    const box = el('article', {});
    if (v.has_photo) {
      const img = el('img', { alt: '投稿された写真' });
      box.append(img);
      call(`/photo/${v.id}`).then(r => r.blob()).then(b => { img.src = URL.createObjectURL(b); }).catch(() => { img.alt = '写真を読み込めませんでした'; });
    }
    const name = v.baby ? `${v.baby.name || 'なまえ待ち'}（${v.baby.species || ''}）` : '赤ちゃんのページ';
    box.append(
      el('p', { className: 'meta' }, el('b', { textContent: LABEL[v.status] || v.status }),
        `｜${new Date(v.created_at).toLocaleString('ja-JP', { timeZone: 'Asia/Tokyo' })}${v.report_count ? `｜報告 ${v.report_count}件` : ''}${v.reviewed ? '｜確認済み' : ''}`),
      el('p', { className: 'body', textContent: v.body }),
      el('p', { className: 'meta' }, `${v.nickname}さん｜`, el('a', { href: `/babies/${v.baby_id}/`, textContent: name, target: '_blank', rel: 'noopener' })),
      el('div', { className: 'actions' }, ...(v.status === 'public'
        ? [...(v.reviewed ? [] : [act('確認済みにする', 'publish')]), act('非表示にする', 'hide')]
        : [act('公開する', 'publish')]), act('削除する', 'delete', 'danger')),
    );
    return box;
  }

  async function load() {
    if (!token()) return login();
    try {
      const d = await (await call('/list')).json();
      const n = (s) => d.items.filter(v => v.status === s).length;
      const out = el('button', { type: 'button', textContent: 'この端末から合言葉を消す' });
      out.addEventListener('click', () => { localStorage.removeItem(KEY); login(); });
      app.replaceChildren(
        el('p', { textContent: `新しい順に${d.items.length}件（承認待ち${n('pending')}・非表示${n('hidden')}）。${d.enabled ? (d.require_approval ? 'いまは承認制です。' : 'いまは承認なしで公開の設定です。') : 'いまは受付も表示も止めています。'}` }),
        out, ...d.items.map(item));
    } catch (e) {
      if (e.status === 401) { localStorage.removeItem(KEY); login('合言葉が違うか、まだ登録されていません。'); }
      else app.replaceChildren(el('p', { className: 'error', textContent: e.message }));
    }
  }
  load();
})();
