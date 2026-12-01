// ShiftSync API: stores swap posts in Netlify Blobs so a link works on any phone.
//   POST /api/posts            -> create a post, returns it (with its id)
//   GET  /api/posts/:id        -> read a post
//   POST /api/posts/:id/claim  -> a coworker takes the swap (only the first one wins)
import { getStore } from "@netlify/blobs";

const json = (data, status = 200) =>
  new Response(JSON.stringify(data), {
    status,
    headers: { "content-type": "application/json", "cache-control": "no-store" },
  });

const str = (v, max) => (typeof v === "string" ? v.trim().slice(0, max) : "");
const isDate = (v) => /^\d{4}-\d{2}-\d{2}$/.test(v);
const isTime = (v) => v === "" || /^\d{2}:\d{2}$/.test(v);

function cleanShift(s) {
  s = s || {};
  const o = { date: str(s.date, 10), start: str(s.start, 5), end: str(s.end, 5), role: str(s.role, 40) };
  if (!isDate(o.date) || !isTime(o.start) || !isTime(o.end)) return null;
  return o;
}
function cleanPerson(p) {
  p = p || {};
  const o = { name: str(p.name, 60), phone: str(p.phone, 30) };
  return o.name && o.phone ? o : null;
}
const newId = () => crypto.randomUUID().replace(/-/g, "").slice(0, 12);

export default async (req) => {
  const store = getStore({ name: "shiftsync-posts", consistency: "strong" });
  const parts = new URL(req.url).pathname.replace(/^\/api\/posts\/?/, "").split("/").filter(Boolean);

  try {
    // Create
    if (req.method === "POST" && parts.length === 0) {
      const b = await req.json();
      const owner = cleanPerson(b.owner);
      const shift = cleanShift(b.shift);
      const offers = Array.isArray(b.offers) ? b.offers.slice(0, 62).map(cleanShift).filter(Boolean) : [];
      if (!owner || !shift || !shift.start || !shift.end || !shift.role || offers.length === 0) {
        return json({ error: "Missing details" }, 400);
      }
      const post = {
        id: newId(),
        owner,
        shift,
        offers,
        incentive: str(b.incentive, 140),
        status: "open",
        createdAt: new Date().toISOString(),
      };
      await store.setJSON(post.id, post);
      return json(post, 201);
    }

    const id = parts[0];
    if (!id || !/^[a-z0-9]{6,32}$/.test(id)) return json({ error: "Not found" }, 404);

    // Read
    if (req.method === "GET" && parts.length === 1) {
      const post = await store.get(id, { type: "json" });
      return post ? json(post) : json({ error: "Not found" }, 404);
    }

    // Claim (first one wins)
    if (req.method === "POST" && parts[1] === "claim") {
      const current = await store.getWithMetadata(id, { type: "json" });
      if (!current) return json({ error: "Not found" }, 404);
      const post = current.data;
      if (post.status !== "open") return json({ error: "taken" }, 409);

      const b = await req.json();
      const person = cleanPerson(b.person);
      const shift = cleanShift(b.shift);
      const idx = Number(b.offerIndex);
      if (!person || !shift || !shift.start || !shift.end || !shift.role ||
          !Number.isInteger(idx) || idx < 0 || idx >= post.offers.length) {
        return json({ error: "Missing details" }, 400);
      }
      shift.date = post.offers[idx].date; // the day must be one the poster offered

      post.status = "swapped";
      post.swap = { person, shift, offerIndex: idx, at: new Date().toISOString() };

      // Only write if nobody else claimed it since we read it.
      const result = await store.setJSON(id, post, { onlyIfMatch: current.etag });
      if (result && result.modified === false) return json({ error: "taken" }, 409);
      return json(post);
    }

    return json({ error: "Not found" }, 404);
  } catch (err) {
    console.error(err);
    return json({ error: "Server error" }, 500);
  }
};

export const config = { path: ["/api/posts", "/api/posts/*"] };
