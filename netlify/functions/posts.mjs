// ShiftSync API (v3): accounts, stores, shifts, swaps, messages.
// Data lives in Netlify Blobs, so everything works across phones.
import { getStore } from "@netlify/blobs";

const db = () => getStore({ name: "shiftsync-v3", consistency: "strong" });

/* ---------------- helpers ---------------- */
const json = (data, status = 200) =>
  new Response(JSON.stringify(data), {
    status,
    headers: { "content-type": "application/json", "cache-control": "no-store" },
  });
const fail = (status, error, extra = {}) => json({ error, ...extra }, status);
const str = (v, max) => (typeof v === "string" ? v.trim().slice(0, max) : "");
const isDate = (v) => /^\d{4}-\d{2}-\d{2}$/.test(v);
const isTime = (v) => v === "" || /^\d{2}:\d{2}$/.test(v);
const now = () => new Date().toISOString();
const rid = (n = 12) => crypto.randomUUID().replace(/-/g, "").slice(0, n);
const digits = (p) => {
  let d = String(p || "").replace(/\D/g, "");
  if (d.length === 11 && d.startsWith("1")) d = d.slice(1);
  return d;
};
const addrKey = (a) => String(a || "").toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
const nameKey = (n) => String(n || "").toLowerCase().replace(/\s+/g, " ").trim();
const todayIso = () => new Date().toISOString().slice(0, 10);

async function get(s, key) { return s.get(key, { type: "json" }); }
async function put(s, key, val) { await s.setJSON(key, val); return val; }
async function listJSON(s, prefix) {
  const { blobs } = await s.list({ prefix });
  const keys = blobs.map((b) => b.key).sort();
  const vals = await Promise.all(keys.map((k) => get(s, k)));
  return vals.filter(Boolean);
}

function cleanShift(x) {
  x = x || {};
  const o = { date: str(x.date, 10), start: str(x.start, 5), end: str(x.end, 5), role: str(x.role, 40) };
  if (!isDate(o.date) || !isTime(o.start) || !isTime(o.end)) return null;
  return o;
}

const publicUser = (u) => ({ id: u.id, name: u.name, phone: u.phone });
function publicGroup(g, uid) {
  return {
    id: g.id, name: g.name, address: g.address, code: g.code,
    members: g.members, managers: g.managers || [],
    isManager: (g.managers || []).includes(uid),
    claims: g.claims || {},
  };
}

/* ---------------- chats ---------------- */
const groupChatId = (gid) => `g~${gid}`;
const dmChatId = (gid, a, b) => `d~${gid}~${[a, b].sort().join("~")}`;
const noticeChatId = (gid, uid) => `n~${gid}~${uid}`;

async function postMessage(s, chatId, msg) {
  const at = now();
  const m = { id: `${Date.now().toString().padStart(15, "0")}-${rid(6)}`, chatId, at, ...msg };
  await put(s, `msgs/${chatId}/${m.id}`, m);
  const meta = (await get(s, `chats/${chatId}`)) || { id: chatId };
  meta.last = { text: msg.text || (msg.type === "shift" ? "Shared a shift" : ""), at, from: msg.fromName || "", fromId: msg.from || "" };
  if (msg.members) meta.members = msg.members;
  await put(s, `chats/${chatId}`, meta);
  return m;
}
async function ensureChat(s, chatId, fields) {
  const meta = (await get(s, `chats/${chatId}`)) || { id: chatId };
  Object.assign(meta, fields);
  await put(s, `chats/${chatId}`, meta);
  return meta;
}
async function dm(s, gid, from, toId, msg) {
  const chatId = dmChatId(gid, from.id, toId);
  await ensureChat(s, chatId, { gid, kind: "dm", members: [from.id, toId] });
  return postMessage(s, chatId, { from: from.id, fromName: from.name, ...msg });
}
async function notice(s, gid, uid, text, extra = {}) {
  const chatId = noticeChatId(gid, uid);
  await ensureChat(s, chatId, { gid, kind: "notice", members: [uid] });
  return postMessage(s, chatId, { type: "system", from: "shiftsync", fromName: "ShiftSync", text, ...extra });
}

/* ---------------- shift words (for messages) ---------------- */
function fmtDate(d) {
  const [y, m, dd] = d.split("-").map(Number);
  return new Date(Date.UTC(y, m - 1, dd)).toLocaleDateString("en-US", { weekday: "short", month: "short", day: "numeric", timeZone: "UTC" });
}
function t12(t) {
  if (!t) return "";
  let [h, m] = t.split(":").map(Number);
  const ap = h >= 12 ? "PM" : "AM"; h = h % 12 || 12;
  return m ? `${h}:${String(m).padStart(2, "0")} ${ap}` : `${h} ${ap}`;
}
const words = (s) => `${fmtDate(s.date)}${s.start && s.end ? ` ${t12(s.start)} – ${t12(s.end)}` : ""}`;

/* ---------------- handler ---------------- */
export default async (req) => {
  const s = db();
  const url = new URL(req.url);
  const parts = url.pathname.replace(/^\/api\/?/, "").split("/").filter(Boolean);
  const method = req.method;
  const body = method === "POST" ? await req.json().catch(() => ({})) : {};

  try {
    /* ---- public: sign up ---- */
    if (method === "POST" && parts[0] === "signup") {
      const name = str(body.name, 60);
      const phone = digits(body.phone);
      if (!name || phone.length < 7 || phone.length > 15) return fail(400, "Enter your name and a valid phone number.");
      const existingId = await get(s, `phones/${phone}`);
      let user;
      if (existingId) {
        user = await get(s, `users/${existingId}`);
        // Placeholder until text-message codes: same name + number signs you back in.
        if (!user || nameKey(user.name) !== nameKey(name)) {
          return fail(409, "That number already has a ShiftSync account under a different name.");
        }
      } else {
        user = { id: rid(10), name, phone: str(body.phone, 30), createdAt: now(), groups: [] };
        await put(s, `users/${user.id}`, user);
        await put(s, `phones/${phone}`, user.id);
      }
      const token = rid(32);
      await put(s, `tokens/${token}`, user.id);
      return json({ token, user: publicUser(user) });
    }

    /* ---- public: guest view and claim of a shared shift ---- */
    if (parts[0] === "public" && parts[1] === "shifts" && parts[2] && parts[3]) {
      const [gid, sid] = [parts[2], parts[3]];
      const g = await get(s, `groups/${gid}`);
      const sh = await get(s, `shifts/${gid}/${sid}`);
      if (!g || !sh) return fail(404, "Not found");
      const view = {
        id: sh.id, gid, groupName: g.name, owner: { name: sh.ownerName, phone: sh.ownerPhone },
        shift: sh.shift, offers: sh.offers, incentive: sh.incentive, status: sh.status,
      };
      if (method === "GET" && !parts[4]) return json(view);
      if (method === "POST" && parts[4] === "claim") {
        const cur = await s.getWithMetadata(`shifts/${gid}/${sid}`, { type: "json" });
        const post = cur.data;
        if (post.status !== "open") return fail(409, "taken");
        const person = { name: str(body.person?.name, 60), phone: str(body.person?.phone, 30) };
        const shift = cleanShift(body.shift);
        const idx = Number(body.offerIndex);
        if (!person.name || digits(person.phone).length < 7 || !shift || !shift.start || !shift.end || !shift.role ||
            !Number.isInteger(idx) || idx < 0 || idx >= post.offers.length) return fail(400, "Missing details");
        shift.date = post.offers[idx].date;
        post.status = "swapped";
        post.swap = { personId: null, guest: true, name: person.name, phone: person.phone, shift, offerIndex: idx, at: now() };
        const r = await s.setJSON(`shifts/${gid}/${sid}`, post, { onlyIfMatch: cur.etag });
        if (r && r.modified === false) return fail(409, "taken");
        await notice(s, gid, post.ownerId,
          `${person.name} (not on ShiftSync yet) picked up your ${words(post.shift)} shift. You now work ${words(shift)}. Number: ${person.phone}`,
          { shiftId: sid });
        // The guest was invited by a coworker, so we hand them the store code to join.
        return json({ ...view, status: "swapped", swap: post.swap, code: g.code });
      }
      return fail(404, "Not found");
    }

    /* ---- everything below needs an account ---- */
    const token = (req.headers.get("authorization") || "").replace(/^Bearer\s+/i, "");
    const uid = token ? await get(s, `tokens/${token}`) : null;
    const me = uid ? await get(s, `users/${uid}`) : null;
    if (!me) return fail(401, "Please sign up first.");

    if (method === "GET" && parts[0] === "me") {
      const groups = (await Promise.all((me.groups || []).map((g) => get(s, `groups/${g}`)))).filter(Boolean);
      return json({ user: publicUser(me), groups: groups.map((g) => publicGroup(g, me.id)) });
    }

    /* ---- stores ---- */
    if (parts[0] === "groups") {
      // create
      if (method === "POST" && parts.length === 1) {
        const name = str(body.name, 60), address = str(body.address, 140);
        if (!name || !address) return fail(400, "Enter the store name and address.");
        const ak = addrKey(address);
        const takenId = await get(s, `addrs/${ak}`);
        if (takenId) {
          const t = await get(s, `groups/${takenId}`);
          if (t) return fail(409, "exists", { group: { id: t.id, name: t.name, address: t.address } });
        }
        let code;
        for (let i = 0; i < 20; i++) {
          const c = String(Math.floor(100000 + Math.random() * 900000));
          if (!(await get(s, `codes/${c}`))) { code = c; break; }
        }
        if (!code) return fail(500, "Could not make a store code. Try again.");
        const g = { id: rid(10), name, address, code, members: [me.id], managers: [], claims: {}, createdAt: now(), createdBy: me.id };
        await put(s, `groups/${g.id}`, g);
        await put(s, `codes/${code}`, g.id);
        await put(s, `addrs/${ak}`, g.id);
        me.groups = [...new Set([...(me.groups || []), g.id])];
        await put(s, `users/${me.id}`, me);
        await ensureChat(s, groupChatId(g.id), { gid: g.id, kind: "group" });
        await postMessage(s, groupChatId(g.id), { type: "system", from: "shiftsync", fromName: "ShiftSync",
          text: `${me.name} created ${name}. Invite coworkers with store code #${code}.` });
        return json(publicGroup(g, me.id), 201);
      }
      // look up by code (for invite screens) or by address (for "don't know code")
      if (method === "GET" && parts[1] === "by-code" && parts[2]) {
        const gid = await get(s, `codes/${parts[2].replace(/\D/g, "")}`);
        const g = gid && (await get(s, `groups/${gid}`));
        return g ? json({ id: g.id, name: g.name, address: g.address }) : fail(404, "No store with that code.");
      }
      if (method === "POST" && parts[1] === "lookup") {
        const gid = await get(s, `addrs/${addrKey(body.address)}`);
        const g = gid && (await get(s, `groups/${gid}`));
        return g ? json({ id: g.id, name: g.name, address: g.address }) : fail(404, "No store at that address yet.");
      }
      // join with a code
      if (method === "POST" && parts[1] === "join") {
        const gid = await get(s, `codes/${String(body.code || "").replace(/\D/g, "")}`);
        const g = gid && (await get(s, `groups/${gid}`));
        if (!g) return fail(404, "That store code didn't match. Check it with a coworker.");
        if (!g.members.includes(me.id)) {
          g.members.push(me.id);
          await put(s, `groups/${g.id}`, g);
          me.groups = [...new Set([...(me.groups || []), g.id])];
          await put(s, `users/${me.id}`, me);
          await postMessage(s, groupChatId(g.id), { type: "system", from: "shiftsync", fromName: "ShiftSync", text: `${me.name} joined the store.` });
        }
        return json(publicGroup(g, me.id));
      }

      const gid = parts[1];
      const g = gid && (await get(s, `groups/${gid}`));
      if (!g) return fail(404, "Store not found");

      // "Don't know store code?" — asks the group chat, no membership needed
      if (method === "POST" && parts[2] === "request-code") {
        if (g.members.includes(me.id)) return json({ ok: true, already: true });
        await postMessage(s, groupChatId(g.id), { type: "system", from: "shiftsync", fromName: "ShiftSync",
          text: `${me.name} wants to join the store. Share code #${g.code} with them at ${me.phone}.` });
        return json({ ok: true });
      }

      if (!g.members.includes(me.id)) return fail(403, "You're not in this store.");

      if (method === "GET" && parts.length === 2) {
        const members = (await Promise.all(g.members.map((m) => get(s, `users/${m}`)))).filter(Boolean)
          .map((u) => ({ id: u.id, name: u.name }));
        return json({ ...publicGroup(g, me.id), memberList: members });
      }

      // manager: claim and confirm
      if (method === "POST" && parts[2] === "manager-claim") {
        if ((g.managers || []).includes(me.id)) return json(publicGroup(g, me.id));
        if (g.members.length < 2) return fail(400, "At least one coworker needs to be in the store to confirm you.");
        g.claims = g.claims || {};
        g.claims[me.id] = { name: me.name, confirmers: [], at: now() };
        await put(s, `groups/${g.id}`, g);
        await postMessage(s, groupChatId(g.id), { type: "manager-claim", from: "shiftsync", fromName: "ShiftSync",
          claimant: me.id, text: `${me.name} says they're the manager. Coworkers, tap Confirm if that's true.` });
        return json(publicGroup(g, me.id));
      }
      if (method === "POST" && parts[2] === "manager-confirm") {
        const cid = str(body.uid, 20);
        const claim = (g.claims || {})[cid];
        if (!claim) return fail(404, "That request is no longer open.");
        if (cid === me.id) return fail(400, "Someone else has to confirm you.");
        if (!claim.confirmers.includes(me.id)) claim.confirmers.push(me.id);
        const needed = Math.min(2, g.members.length - 1);
        if (claim.confirmers.length >= needed) {
          g.managers = [...new Set([...(g.managers || []), cid])];
          delete g.claims[cid];
          await put(s, `groups/${g.id}`, g);
          await postMessage(s, groupChatId(g.id), { type: "system", from: "shiftsync", fromName: "ShiftSync", text: `${claim.name} is now the store's manager.` });
        } else {
          await put(s, `groups/${g.id}`, g);
        }
        return json(publicGroup(g, me.id));
      }

      // shifts
      if (parts[2] === "shifts") {
        if (method === "GET" && parts.length === 3) return json(await listJSON(s, `shifts/${g.id}/`));
        if (method === "POST" && parts.length === 3) {
          const shift = cleanShift(body.shift);
          const offers = Array.isArray(body.offers) ? body.offers.slice(0, 62).map(cleanShift).filter(Boolean) : [];
          if (!shift || !shift.start || !shift.end || !shift.role || !offers.length) return fail(400, "Missing details");
          const sh = { id: rid(10), gid: g.id, ownerId: me.id, ownerName: me.name, ownerPhone: me.phone,
            shift, offers, incentive: str(body.incentive, 140), status: "open", createdAt: now() };
          await put(s, `shifts/${g.id}/${sh.id}`, sh);
          return json(sh, 201);
        }
        const sid = parts[3];
        const key = `shifts/${g.id}/${sid}`;
        const sh = sid && (await get(s, key));
        if (!sh) return fail(404, "Shift not found");
        if (method === "GET" && parts.length === 4) return json(sh);

        if (method === "POST" && parts[4] === "claim") {
          const cur = await s.getWithMetadata(key, { type: "json" });
          const post = cur.data;
          if (post.ownerId === me.id) return fail(400, "That's your own shift.");
          if (post.status !== "open") return fail(409, "taken");
          const shift = cleanShift(body.shift);
          const idx = Number(body.offerIndex);
          if (!shift || !shift.start || !shift.end || !shift.role || !Number.isInteger(idx) || idx < 0 || idx >= post.offers.length) {
            return fail(400, "Missing details");
          }
          shift.date = post.offers[idx].date;
          post.status = "swapped";
          post.swap = { personId: me.id, name: me.name, phone: me.phone, shift, offerIndex: idx, at: now() };
          const r = await s.setJSON(key, post, { onlyIfMatch: cur.etag });
          if (r && r.modified === false) return fail(409, "taken");
          await dm(s, g.id, me, post.ownerId, { type: "swap", shiftId: sid,
            text: `I picked up your ${words(post.shift)} shift. You now work my ${words(shift)} shift.` });
          return json(post);
        }
        if (method === "POST" && parts[4] === "share") {
          const to = (Array.isArray(body.to) ? body.to : []).filter((x) => g.members.includes(x) && x !== me.id).slice(0, 50);
          for (const t of to) await dm(s, g.id, me, t, { type: "shift", shiftId: sid, text: `Can you take my ${words(sh.shift)} shift?` });
          return json({ ok: true, sent: to.length });
        }
        if (method === "POST" && parts[4] === "pass") {
          if (sh.ownerId !== me.id) await dm(s, g.id, me, sh.ownerId, { type: "text", text: `I can't take your ${words(sh.shift)} shift, sorry!` });
          return json({ ok: true });
        }
        if (method === "POST" && parts[4] === "revert") {
          if (!(g.managers || []).includes(me.id)) return fail(403, "Only the store's manager can undo a swap.");
          if (sh.status !== "swapped") return fail(400, "Only completed swaps can be undone.");
          const first = [sh.shift.date, sh.swap.shift.date].sort()[0];
          if (first <= todayIso()) return fail(400, "Swaps can be undone up to the day before the shift.");
          const reason = str(body.reason, 200);
          sh.status = "reverted";
          sh.revert = { by: me.id, byName: me.name, reason, at: now() };
          await put(s, key, sh);
          const text = (who) => `I undid the swap between ${sh.ownerName} and ${sh.swap.name}. ${who}${reason ? ` Reason: ${reason}` : ""}`;
          await dm(s, g.id, me, sh.ownerId, { type: "text", text: text(`You're back on your ${words(sh.shift)} shift.`) });
          if (sh.swap.personId) await dm(s, g.id, me, sh.swap.personId, { type: "text", text: text(`You're back on your ${words(sh.swap.shift)} shift.`) });
          return json(sh);
        }
        return fail(404, "Not found");
      }
    }

    /* ---- chats ---- */
    if (parts[0] === "chats") {
      if (method === "GET" && parts.length === 1) {
        const gid = url.searchParams.get("gid");
        const g = gid && (await get(s, `groups/${gid}`));
        if (!g || !g.members.includes(me.id)) return fail(403, "You're not in this store.");
        const group = (await get(s, `chats/${groupChatId(gid)}`)) || { id: groupChatId(gid) };
        const metas = await listJSON(s, `chats/d~${gid}~`);
        const mine = metas.filter((m) => (m.members || []).includes(me.id));
        const nt = await get(s, `chats/${noticeChatId(gid, me.id)}`);
        const users = {};
        for (const m of mine) for (const u of m.members) if (u !== me.id && !users[u]) users[u] = await get(s, `users/${u}`);
        return json({
          group: { ...group, kind: "group", title: g.name },
          notices: nt ? { ...nt, kind: "notice", title: "ShiftSync updates" } : null,
          dms: mine.map((m) => {
            const other = m.members.find((u) => u !== me.id);
            return { ...m, kind: "dm", title: users[other]?.name || "Coworker", otherId: other };
          }).sort((a, b) => (b.last?.at || "").localeCompare(a.last?.at || "")),
        });
      }
      const chatId = parts[1];
      const [kind, gid, ...rest] = chatId.split("~");
      const g = await get(s, `groups/${gid}`);
      if (!g || !g.members.includes(me.id)) return fail(403, "You're not in this store.");
      if (kind === "d" && !rest.includes(me.id)) return fail(403, "Not your chat.");
      if (kind === "n" && rest[0] !== me.id) return fail(403, "Not your chat.");
      if (method === "GET" && parts[2] === "messages") {
        const after = url.searchParams.get("after") || "";
        const { blobs } = await s.list({ prefix: `msgs/${chatId}/` });
        let keys = blobs.map((b) => b.key).sort();
        if (after) keys = keys.filter((k) => k.split("/").pop() > after);
        keys = keys.slice(-100);
        const msgs = (await Promise.all(keys.map((k) => get(s, k)))).filter(Boolean);
        return json(msgs);
      }
      if (method === "POST" && parts[2] === "messages") {
        const text = str(body.text, 1000);
        if (!text) return fail(400, "Empty message");
        if (kind === "n") return fail(400, "You can't reply here.");
        if (kind === "d") {
          const other = rest.find((u) => u !== me.id) || me.id;
          if (!g.members.includes(other)) return fail(403, "That person isn't in this store.");
          await ensureChat(s, chatId, { gid, kind: "dm", members: rest });
        }
        const m = await postMessage(s, chatId, { type: "text", from: me.id, fromName: me.name, text });
        return json(m, 201);
      }
    }

    return fail(404, "Not found");
  } catch (err) {
    console.error(err);
    return fail(500, "Server error");
  }
};

export const config = { path: ["/api/*"] };
