import { createClient } from "jsr:@supabase/supabase-js@2";

// A full Admin sets a new (temporary) password for another user — e.g. when
// they've forgotten theirs. Same caller check as admin-create-user.

const cors = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};

function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...cors, "Content-Type": "application/json" },
  });
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: cors });
  if (req.method !== "POST") return json({ error: "Method not allowed" }, 405);

  const url = Deno.env.get("SUPABASE_URL")!;
  const anon = Deno.env.get("SUPABASE_ANON_KEY")!;
  const service = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;
  const authHeader = req.headers.get("Authorization") ?? "";

  // 1) Identify the caller and confirm they are a full admin (not a Factory Admin).
  const caller = createClient(url, anon, { global: { headers: { Authorization: authHeader } } });
  const { data: { user }, error: uErr } = await caller.auth.getUser();
  if (uErr || !user) return json({ error: "Not authenticated" }, 401);
  const { data: prof } = await caller.from("profiles").select("role, is_factory_admin, is_active").eq("id", user.id).single();
  if (!prof || !prof.is_active || prof.role !== "admin" || prof.is_factory_admin) return json({ error: "Admin only" }, 403);

  // 2) Validate input.
  let body: Record<string, unknown>;
  try { body = await req.json(); } catch { return json({ error: "Invalid JSON" }, 400); }
  const userId = String(body.user_id ?? "");
  const password = String(body.password ?? "");
  if (!userId) return json({ error: "Pick a user." }, 400);
  if (password.length < 6) return json({ error: "The password must be at least 6 characters." }, 400);

  // 3) Set it with the service role.
  const admin = createClient(url, service);
  const { error } = await admin.auth.admin.updateUserById(userId, { password });
  if (error) return json({ error: error.message }, 400);
  return json({ ok: true });
});
