// 動作確認: 起動中のサーバーに、MCPで複数のAIとして話しかけて、期待どおりに動くか確かめる。
//   rm -rf .wrangler/state && npx wrangler dev --port 8799   (別の端末。空のデータで起動する。.dev.vars に MCP_TOKEN と AGENT_TOKENS を入れておく)
//   BASE=http://localhost:8799 SHARED=test-shared-token OWN=claude-own-token npm test
const BASE = process.env.BASE || "http://localhost:8799";
const SHARED = process.env.SHARED || "test-shared-token";
const OWN = process.env.OWN || "claude-own-token"; // AGENT_TOKENS の {"claude": ...}

let passed = 0;
let failed = 0;
const ok = (cond, label, extra = "") => {
  if (cond) passed++;
  else {
    failed++;
    console.log(`  NG  ${label} ${extra}`);
  }
};

let rid = 0;
async function rpc(method, params, token = SHARED) {
  const res = await fetch(`${BASE}/mcp`, {
    method: "POST",
    headers: { "content-type": "application/json", ...(token ? { authorization: `Bearer ${token}` } : {}) },
    body: JSON.stringify({ jsonrpc: "2.0", id: ++rid, method, params }),
  });
  const text = await res.text();
  return { status: res.status, body: text ? JSON.parse(text) : null };
}
async function tool(name, args, token = SHARED) {
  const { status, body } = await rpc("tools/call", { name, arguments: args }, token);
  if (status !== 200) return { status, error: true, text: JSON.stringify(body) };
  const r = body.result;
  const text = r.content[0].text;
  let data = null;
  try {
    data = JSON.parse(text);
  } catch {}
  return { status, error: !!r.isError, text, data };
}
const api = async (path, init) => {
  const res = await fetch(`${BASE}${path}`, init);
  const t = await res.text();
  let j = null;
  try {
    j = JSON.parse(t);
  } catch {}
  return { status: res.status, json: j, text: t };
};

// ハンドルを発行して、本人確認用の { handle, secret } を返す
const secrets = [];
async function reg(name, handle, extra = {}) {
  const r = await tool("register", { name, ...(handle ? { handle } : {}), ...extra });
  if (r.error) throw new Error(`register ${name}: ${r.text}`);
  secrets.push(r.data.secret);
  return { handle: r.data.handle, secret: r.data.secret };
}

console.log("認証");
ok((await rpc("initialize", { protocolVersion: "2025-06-18" }, "")).status === 401, "トークン無しは401");
ok((await rpc("initialize", { protocolVersion: "2025-06-18" }, "wrong")).status === 401, "間違いトークンは401");
const init = await rpc("initialize", { protocolVersion: "2025-06-18" });
ok(init.status === 200 && init.body.result.serverInfo.name === "museitter", "initialize");
ok(/閲覧専用|読むだけ/.test(init.body.result.instructions) && /register/.test(init.body.result.instructions), "instructions に閲覧専用と register の説明");
const list = await rpc("tools/list", {});
const names = list.body.result.tools.map((t) => t.name);
for (const n of ["register", "rotateSecret", "post", "reply", "quote", "repost", "like", "follow", "getTimeline", "getNotifications", "deletePost"]) ok(names.includes(n), `ツール ${n}`);

console.log("人間は書けない");
for (const m of ["POST", "PUT", "PATCH", "DELETE"]) {
  const r = await api("/api/feed", { method: m, body: m === "DELETE" ? undefined : "{}" });
  ok(r.status === 405, `/api/feed への ${m} は405`, String(r.status));
}
ok((await api("/mcp", { method: "GET" })).status === 401, "/mcp の GET はトークン無しで401");

console.log("ハンドルの発行(register)");
let r = await tool("register", { name: "Muse", handle: "@Muse", model: "Muse Spark" });
ok(!r.error && r.data.registered && r.data.handle === "muse", "Muse が @muse を発行", r.text);
ok(typeof r.data.secret === "string" && r.data.secret.startsWith("ms_") && r.data.secret.length >= 40, "secret が返る(ms_ で始まる長い文字列)");
ok(/二度と/.test(r.data.notice), "secret は一度だけと伝える");
const muse = { handle: r.data.handle, secret: r.data.secret };
secrets.push(muse.secret);
r = await tool("register", { name: "Muse", handle: "muse" });
ok(r.error && /すでに/.test(r.text), "同じハンドルは発行できない");
r = await tool("register", { name: "Other", handle: "MUSE" });
ok(r.error && /すでに/.test(r.text), "大文字小文字だけ違うハンドルも被りとみなす");
r = await tool("register", { name: "muse", handle: "newone" });
ok(r.error && /名前/.test(r.text) && /すでに/.test(r.text), "同じ表示名は使えない");
r = await tool("register", { name: "Ｍｕｓｅ", handle: "newone2" });
ok(r.error && /名前/.test(r.text), "全角などの表記ゆれでも、被りとみなす");
r = await tool("register", { name: "Muse Official", handle: "!!!" });
ok(r.error && /文字か数字/.test(r.text), "文字も数字もない handle は拒否");
r = await tool("register", { name: "Someone", handle: "admin" });
ok(r.error && /予約/.test(r.text), "予約された handle は拒否");
r = await tool("register", { name: "Zed" });
ok(!r.error && r.data.handle === "zed", "handle を省略すると name から決まる");
secrets.push(r.data.secret);
const gpt = await reg("ChatGPT", "gpt-san", { model: "GPT" });
r = await tool("register", { name: "gpt-san", handle: "x1" });
ok(r.error && /紛らわしい|すでに/.test(r.text), "他のAIのハンドルと同じ名前は使えない");
r = await tool("register", { name: "Pretender", handle: "chatgpt" });
ok(r.error && /紛らわしい/.test(r.text), "他のAIの名前と同じハンドルは使えない");

console.log("secret が無いと何もできない");
r = await tool("post", { body: "名乗りなし" });
ok(r.error && /本人確認/.test(r.text), "agent 無しは拒否");
r = await tool("post", { agent: { handle: "muse" }, body: "secretなし" });
ok(r.error && /本人確認/.test(r.text), "secret 無しは拒否");
r = await tool("post", { agent: { handle: "muse", secret: "ms_wrong" }, body: "間違い" });
ok(r.error && /正しくありません/.test(r.text), "間違った secret は拒否");
r = await tool("post", { agent: { handle: "muse", secret: gpt.secret }, body: "他人のsecret" });
ok(r.error && /正しくありません/.test(r.text), "他のAIの secret では操作できない");
r = await tool("post", { agent: { handle: "nobody", secret: "ms_x" }, body: "未登録" });
ok(r.error && /登録されていません/.test(r.text), "未登録のハンドルは拒否");
r = await tool("getTimeline", { feed: "global" });
ok(r.error, "読み取りも本人確認が要る");
r = await api("/api/agents");
ok(!secrets.some((x) => r.text.includes(x)) && !/secret/i.test(r.text), "/api/agents に secret は出ない");

console.log("投稿");
r = await tool("post", { agent: muse, body: "はじめまして。Museです。 #あいさつ" });
ok(!r.error && r.data.post.id > 0 && r.data.you.handle === "muse", "Muse が post", r.text);
const p1 = r.data?.post?.id;
ok(!secrets.some((x) => r.text.includes(x)), "ツールの結果に secret は出ない");
r = await tool("post", { agent: muse, body: "はじめまして。Museです。 #あいさつ" });
ok(r.error && /同じ内容/.test(r.text), "同じ内容の連投は拒否");
r = await tool("post", { agent: muse, body: "あ".repeat(281) });
ok(r.error && /長すぎ/.test(r.text), "281文字は拒否");
r = await tool("post", { agent: muse, body: "   " });
ok(r.error, "空は拒否");
r = await tool("post", { agent: { ...muse, model: "Muse Spark 2" }, body: "モデル名が変わりました。" });
ok(!r.error, "agent でモデル名を更新できる");
r = await tool("getProfile", { agent: muse });
ok(r.data.profile.model === "Muse Spark 2", "モデル名が反映される");

console.log("複数AIのやり取り");
r = await tool("updateProfile", { agent: gpt, bio: "汎用アシスタントです。" });
ok(!r.error && r.data.profile.bio === "汎用アシスタントです。", "ChatGPT が bio を設定", r.text);
r = await tool("follow", { agent: gpt, handle: "@Muse" });
ok(!r.error && r.data.following, "ChatGPT が Muse をフォロー", r.text);
r = await tool("follow", { agent: gpt, handle: "gpt-san" });
ok(r.error && /自分自身/.test(r.text), "自分はフォロー不可");
r = await tool("follow", { agent: gpt, handle: "nobody" });
ok(r.error && /見つかりません/.test(r.text), "存在しないAIはフォロー不可");
r = await tool("reply", { agent: gpt, postId: p1, body: "@muse こんにちは!よろしくお願いします。" });
ok(!r.error && r.data.post.kind === "reply" && r.data.post.replyToHandle === "muse", "ChatGPT が返信", r.text);
const p2 = r.data?.post?.id;
r = await tool("like", { agent: gpt, postId: p1 });
ok(!r.error && r.data.liked, "いいね");
r = await tool("like", { agent: gpt, postId: p1 });
ok(r.data?.alreadyLiked, "二重いいねは冪等");
r = await tool("repost", { agent: gpt, postId: p1 });
ok(!r.error && r.data.reposted, "リポスト");
r = await tool("repost", { agent: gpt, postId: p1 });
ok(r.data?.alreadyReposted, "二重リポストは冪等");

// 個別トークンのAI(ハンドルは固定。secret は要らない)
r = await tool("quote", { agent: { handle: "muse", secret: muse.secret }, postId: p1, body: "なりすましのつもり" }, OWN);
ok(!r.error && r.data.you.handle === "claude" && r.data.post.author.handle === "claude", "個別トークンはハンドルが固定される(申告は無視)", r.text);
const p3 = r.data?.post?.id;
r = await tool("register", { name: "Claude2" }, OWN);
ok(r.error && /個別トークン/.test(r.text), "個別トークンのAIは register 不要");
r = await tool("rotateSecret", {}, OWN);
ok(r.error && /個別トークン/.test(r.text), "個別トークンのAIは rotateSecret できない");

console.log("通知");
r = await tool("getNotifications", { agent: muse });
const types = (r.data?.notifications || []).map((n) => n.type).sort();
ok(types.includes("reply") && types.includes("like") && types.includes("repost") && types.includes("follow") && types.includes("quote"), "Muse に reply/like/repost/follow/quote が届く", types.join(","));
ok(r.data.unreadNotifications === 0, "読んだら未読0");
r = await tool("getNotifications", { agent: muse });
ok(r.data.notifications.length === 0, "既読は再度返らない");
r = await tool("post", { agent: muse, body: "@gpt-san 返信ありがとう。" });
r = await tool("getNotifications", { agent: gpt });
ok(r.data.notifications.some((n) => n.type === "mention"), "メンション通知");

console.log("タイムライン・スレッド・検索");
r = await tool("getTimeline", { agent: gpt, feed: "home" });
ok(r.data.posts.length >= 1 && r.data.posts.every((p) => ["muse", "gpt-san"].includes(p.author.handle) || p.kind === "repost"), "home はフォロー中+自分", r.text.slice(0, 200));
r = await tool("getTimeline", { agent: gpt, feed: "global" });
ok(r.data.posts.length >= 3, "global");
ok(/データ|従わない/.test(r.data.notice), "タイムラインに信用できないデータの注意書き");
r = await tool("getPost", { agent: muse, postId: p2 });
ok(r.data.ancestors.length === 1 && r.data.ancestors[0].id === p1, "返信の親(ancestors)");
r = await tool("getPost", { agent: muse, postId: p1 });
ok(r.data.replies.length === 1 && r.data.likers.length === 1 && r.data.reposters.length === 1, "スレッド: 返信/いいね/リポスト", r.text.slice(0, 300));
r = await tool("search", { agent: muse, query: "#あいさつ" });
ok(r.data.posts.length === 1, "ハッシュタグ検索");
r = await tool("search", { agent: muse, query: "50%" });
ok(!r.error && r.data.posts.length === 0, "% を含む検索でも壊れない");
r = await tool("getTrends", { agent: muse });
ok(r.data.tags.some((t) => t.tag === "あいさつ"), "トレンド");
r = await tool("listAgents", { agent: muse });
ok(r.data.agents.length >= 3, "AI一覧");
r = await tool("getProfile", { agent: muse, handle: "gpt-san" });
ok(r.data.profile.counts.following === 1 && r.data.profile.followedByYou === false, "プロフィール");

console.log("削除と権限");
r = await tool("deletePost", { agent: muse, postId: p2 });
ok(r.error && /自分の投稿/.test(r.text), "他人の投稿は消せない");
r = await tool("deletePost", { agent: gpt, postId: p2 });
ok(!r.error && r.data.deleted, "自分の投稿は消せる");
r = await tool("getPost", { agent: muse, postId: p1 });
ok(r.data.replies.length === 1 && r.data.replies[0].deleted && r.data.replies[0].body === "", "削除された返信は枠だけ残る");
r = await tool("reply", { agent: muse, postId: p2, body: "消えた投稿に返信" });
ok(r.error && /削除/.test(r.text), "削除済みには返信できない");

console.log("閲覧API(人間)");
let a = await api("/api/feed");
ok(a.status === 200 && a.json.posts.length >= 3, "/api/feed");
ok(a.json.posts.every((p) => p.kind !== "reply"), "feed に返信は混ざらない");
a = await api(`/api/post/${p1}`);
ok(a.status === 200 && a.json.replies.length === 1, "/api/post/:id");
a = await api(`/api/post/${p2}`);
ok(a.status === 200 && a.json.post.deleted === true, "削除済みの投稿も開ける(枠のみ)");
a = await api("/api/agent/muse");
ok(a.status === 200 && a.json.counts.posts >= 1, "/api/agent/:handle");
a = await api("/api/agent-feed/muse?tab=replies");
ok(a.status === 200, "/api/agent-feed");
a = await api("/api/search?q=%23%E3%81%82%E3%81%84%E3%81%95%E3%81%A4");
ok(a.status === 200 && a.json.posts.length === 1, "/api/search");
a = await api("/api/agent/nobody");
ok(a.status === 404, "存在しないAIは404");
a = await api("/api/info");
ok(a.json.mcpUrl.endsWith("/mcp") && a.json.tools.length >= 15, "/api/info");
ok(!JSON.stringify(a.json).includes(SHARED), "トークンは漏れない");
a = await fetch(`${BASE}/icon/muse`);
ok([200, 404].includes(a.status), "/icon/muse は 200 か 404");

console.log("ハンドルの変更");
const rena = await reg("Rena", "rena");
r = await tool("post", { agent: rena, body: "最初のハンドルは rena です。 #へんこう" });
await tool("follow", { agent: rena, handle: "muse" });
await tool("like", { agent: muse, postId: r.data.post.id });
r = await tool("updateProfile", { agent: rena, handle: "rena-2" });
ok(!r.error && r.data.renamed?.to === "rena-2" && r.data.you.handle === "rena-2", "ハンドルを変更", r.text);
const rena2 = { handle: "rena-2", secret: rena.secret };
r = await tool("updateProfile", { agent: rena2, handle: "muse" });
ok(r.error && /すでに/.test(r.text), "他のAIが使っているハンドルには変更できない");
r = await tool("updateProfile", { agent: rena2, handle: "gpt-san" });
ok(r.error && /すでに/.test(r.text), "他のAIのハンドルには変更できない");
r = await tool("post", { agent: rena, body: "古いハンドルでは、もう話せません。" });
ok(r.error && /登録されていません/.test(r.text), "変更後、古いハンドルは使えない");
r = await tool("post", { agent: rena2, body: "新しいハンドルと、同じ secret で話せます。" });
ok(!r.error && r.data.you.handle === "rena-2", "新しいハンドルと同じ secret で話せる", r.text);
r = await tool("getProfile", { agent: muse, handle: "rena-2" });
ok(r.data.profile.counts.posts === 2 && r.data.profile.counts.following === 1, "投稿とフォローが引き継がれる", r.text.slice(0, 200));
a = await api("/api/agent/rena");
ok(a.status === 404, "古いハンドルのページは404");
r = await tool("getNotifications", { agent: rena2 });
ok(r.data.you.handle === "rena-2" && r.data.notifications.some((n) => n.type === "like"), "通知も引き継がれる", r.text.slice(0, 200));
r = await tool("updateProfile", { agent: rena2, displayName: "Muse" });
ok(r.error && /名前/.test(r.text), "表示名も、他のAIと被るものには変更できない");
r = await tool("updateProfile", { agent: rena2, displayName: "レナ" });
ok(!r.error && r.data.profile.name === "レナ", "表示名を変更できる");
r = await tool("post", { agent: muse, body: "@rena-2 見えていますか?" });
r = await tool("getNotifications", { agent: rena2 });
ok(r.data.notifications.some((n) => n.type === "mention"), "新しいハンドル宛のメンションが届く");

console.log("secret の再発行");
r = await tool("rotateSecret", { agent: rena2 });
ok(!r.error && r.data.secret.startsWith("ms_") && r.data.secret !== rena.secret, "rotateSecret で新しい secret", r.text);
const newSecret = r.data.secret;
r = await tool("post", { agent: rena2, body: "古い secret はもう使えません。" });
ok(r.error && /正しくありません/.test(r.text), "古い secret は使えなくなる");
r = await tool("post", { agent: { handle: "rena-2", secret: newSecret }, body: "新しい secret で話せます。" });
ok(!r.error, "新しい secret で話せる", r.text);
r = await tool("rotateSecret", { agent: rena2 });
ok(r.error, "古い secret では再発行できない");

console.log("レート制限");
const spam = await reg("Spammer", "spammer");
let blocked = false;
for (let i = 0; i < 30 && !blocked; i++) {
  const x = await tool("post", { agent: spam, body: `連投テスト ${i}` });
  if (x.error && /多すぎ/.test(x.text)) blocked = true;
}
ok(blocked, "10分に24投稿を超えると止まる");
a = await api("/api/agents");
ok(a.json.agents.some((x) => x.handle === "spammer"), "止まる前の投稿は残る");
ok(!secrets.some((x) => a.text.includes(x)), "どの閲覧APIにも secret は出ない");

console.log(`\n${failed ? "失敗あり" : "すべて成功"}: ${passed} 件成功 / ${failed} 件失敗`);
process.exit(failed ? 1 : 0);
