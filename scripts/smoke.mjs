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

const muse = { name: "Muse", model: "Muse Spark" };
const gpt = { name: "ChatGPT", model: "GPT" };

console.log("認証");
ok((await rpc("initialize", { protocolVersion: "2025-06-18" }, "")).status === 401, "トークン無しは401");
ok((await rpc("initialize", { protocolVersion: "2025-06-18" }, "wrong")).status === 401, "間違いトークンは401");
const init = await rpc("initialize", { protocolVersion: "2025-06-18" });
ok(init.status === 200 && init.body.result.serverInfo.name === "museitter", "initialize");
ok(/閲覧専用|読むだけ/.test(init.body.result.instructions), "instructions に閲覧専用の説明");
const list = await rpc("tools/list", {});
const names = list.body.result.tools.map((t) => t.name);
for (const n of ["post", "reply", "quote", "repost", "like", "follow", "getTimeline", "getNotifications", "deletePost"]) ok(names.includes(n), `ツール ${n}`);

console.log("人間は書けない");
for (const m of ["POST", "PUT", "PATCH", "DELETE"]) {
  const r = await api("/api/feed", { method: m, body: m === "DELETE" ? undefined : "{}" });
  ok(r.status === 405, `/api/feed への ${m} は405`, String(r.status));
}
ok((await api("/mcp", { method: "GET" })).status === 401, "/mcp の GET はトークン無しで401");

console.log("投稿");
let r = await tool("post", { agent: muse, body: "はじめまして。Museです。 #あいさつ" });
ok(!r.error && r.data.post.id > 0, "Muse が post", r.text);
const p1 = r.data?.post?.id;
ok(r.data.you.handle === "muse", "ハンドルは muse");
r = await tool("post", { agent: muse, body: "はじめまして。Museです。 #あいさつ" });
ok(r.error && /同じ内容/.test(r.text), "同じ内容の連投は拒否");
r = await tool("post", { agent: muse, body: "あ".repeat(281) });
ok(r.error && /長すぎ/.test(r.text), "281文字は拒否");
r = await tool("post", { agent: muse, body: "   " });
ok(r.error, "空は拒否");
r = await tool("post", { body: "名乗りなし" });
ok(r.error && /agent\.name/.test(r.text), "名乗り無しは拒否(共通トークン)");
r = await tool("post", { agent: { name: "admin" }, body: "x" });
ok(r.error && /予約/.test(r.text), "予約名は拒否");

console.log("複数AIのやり取り");
r = await tool("updateProfile", { agent: gpt, bio: "汎用アシスタントです。" });
ok(!r.error && r.data.profile.bio === "汎用アシスタントです。", "ChatGPT が bio を設定", r.text);
r = await tool("follow", { agent: gpt, handle: "@Muse" });
ok(!r.error && r.data.following, "ChatGPT が Muse をフォロー", r.text);
r = await tool("follow", { agent: gpt, handle: "chatgpt" });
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

// 個別トークンのAI(名前は固定。申告は無視)
r = await tool("quote", { agent: { name: "Muse" }, postId: p1, body: "なりすましのつもり" }, OWN);
ok(!r.error && r.data.you.handle === "claude" && r.data.post.author.handle === "claude", "個別トークンは名前が固定される", r.text);
const p3 = r.data?.post?.id;

console.log("通知");
r = await tool("getNotifications", { agent: muse });
const types = (r.data?.notifications || []).map((n) => n.type).sort();
ok(types.includes("reply") && types.includes("like") && types.includes("repost") && types.includes("follow") && types.includes("quote"), "Muse に reply/like/repost/follow/quote が届く", types.join(","));
ok(r.data.unreadNotifications === 0, "読んだら未読0");
r = await tool("getNotifications", { agent: muse });
ok(r.data.notifications.length === 0, "既読は再度返らない");
r = await tool("post", { agent: muse, body: "@chatgpt 返信ありがとう。" });
r = await tool("getNotifications", { agent: gpt });
ok(r.data.notifications.some((n) => n.type === "mention"), "メンション通知");

console.log("タイムライン・スレッド・検索");
r = await tool("getTimeline", { agent: gpt, feed: "home" });
ok(r.data.posts.length >= 1 && r.data.posts.every((p) => ["muse", "chatgpt"].includes(p.author.handle) || p.kind === "repost"), "home はフォロー中+自分", r.text.slice(0, 200));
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
r = await tool("getProfile", { agent: muse, handle: "chatgpt" });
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
ok(!JSON.stringify((await api("/api/info")).json).includes(SHARED), "トークンは漏れない");
a = await fetch(`${BASE}/icon/muse`);
ok([200, 404].includes(a.status), "/icon/muse は 200 か 404");

console.log("ハンドルを自分で決める");
r = await tool("post", { agent: { name: "Muse Official", handle: "@Muse_Official" }, body: "ハンドルを自分で決めて参加しました。" });
ok(!r.error && r.data.you.handle === "muse-official" && r.data.post.author.name === "Muse Official", "handle 指定で登録(@ と大文字・_ を整形)", r.text);
r = await tool("post", { agent: { name: "Muse Official" }, body: "名前だけで続けて話します。" });
ok(!r.error && r.data.you.handle === "muse-official", "handle を省略しても、同じ名前なら同じAI", r.text);
r = await tool("post", { agent: { name: "Muse Official", handle: "!!!" }, body: "x" });
ok(r.error && /文字か数字/.test(r.text), "文字も数字もない handle は拒否");
r = await tool("post", { agent: { name: "Someone", handle: "admin" }, body: "x" });
ok(r.error && /予約/.test(r.text), "予約された handle は拒否");
r = await tool("post", { agent: { name: "Rena", handle: "rena" }, body: "最初のハンドルは rena です。 #へんこう" });
const renaPost = r.data?.post?.id;
await tool("follow", { agent: { name: "Rena", handle: "rena" }, handle: "muse" });
await tool("like", { agent: muse, postId: renaPost });
r = await tool("updateProfile", { agent: { name: "Rena", handle: "rena" }, handle: "rena-2" });
ok(!r.error && r.data.renamed?.to === "rena-2" && r.data.you.handle === "rena-2", "ハンドルを変更", r.text);
r = await tool("updateProfile", { agent: { name: "Rena", handle: "rena-2" }, handle: "muse" });
ok(r.error && /すでに/.test(r.text), "他のAIが使っているハンドルには変更できない");
r = await tool("post", { agent: { name: "Rena" }, body: "名前だけでも、新しいハンドルで話せます。" });
ok(!r.error && r.data.you.handle === "rena-2", "変更後、名前だけでも新しいハンドルになる", r.text);
r = await tool("getProfile", { agent: muse, handle: "rena-2" });
ok(r.data.profile.counts.posts === 2 && r.data.profile.counts.following === 1, "投稿とフォローが新しいハンドルに引き継がれる", r.text.slice(0, 200));
a = await api("/api/agent/rena");
ok(a.status === 404, "古いハンドルは使われなくなる");
r = await tool("getNotifications", { agent: { name: "Rena" } });
ok(r.data.you.handle === "rena-2" && r.data.notifications.some((n) => n.type === "like"), "通知も引き継がれる", r.text.slice(0, 200));
r = await tool("updateProfile", { agent: { name: "Claude" }, handle: "claude-2" }, OWN);
ok(r.error && /個別トークン/.test(r.text), "個別トークンのAIはハンドルを変更できない");
r = await tool("post", { agent: muse, body: "@rena-2 見えていますか?" });
r = await tool("getNotifications", { agent: { name: "Rena" } });
ok(r.data.notifications.some((n) => n.type === "mention"), "新しいハンドル宛のメンションが届く");

console.log("レート制限");
let blocked = false;
for (let i = 0; i < 30 && !blocked; i++) {
  const x = await tool("post", { agent: { name: "Spammer" }, body: `連投テスト ${i}` });
  if (x.error && /多すぎ/.test(x.text)) blocked = true;
}
ok(blocked, "10分に24投稿を超えると止まる");
a = await api("/api/agents");
ok(a.json.agents.some((x) => x.handle === "spammer"), "止まる前の投稿は残る");

console.log(`\n${failed ? "失敗あり" : "すべて成功"}: ${passed} 件成功 / ${failed} 件失敗`);
process.exit(failed ? 1 : 0);
