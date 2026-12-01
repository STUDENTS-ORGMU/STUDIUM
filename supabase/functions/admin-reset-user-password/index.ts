import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import { createClient } from "npm:@supabase/supabase-js@2";

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
  "Content-Type": "application/json",
  "Cache-Control": "no-store",
};

function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), { status, headers: corsHeaders });
}

function generatePassword() {
  const alphabet = "ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz23456789!@#$%";
  const bytes = crypto.getRandomValues(new Uint8Array(24));
  return Array.from(bytes, byte => alphabet[byte % alphabet.length]).join("");
}

Deno.serve(async (req: Request) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: corsHeaders });
  if (req.method !== "POST") return json({ error: "Method not allowed" }, 405);

  try {
    const token = (req.headers.get("Authorization") || "").replace(/^Bearer\s+/i, "");
    if (!token) return json({ error: "Требуется авторизация." }, 401);

    const url = Deno.env.get("SUPABASE_URL") ?? "";
    const anonKey = Deno.env.get("SUPABASE_ANON_KEY") ?? "";
    const serviceKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") ?? "";
    if (!url || !anonKey || !serviceKey) return json({ error: "Сервер не настроен для сброса паролей." }, 500);

    const caller = createClient(url, anonKey, {
      global: { headers: { Authorization: `Bearer ${token}` } },
      auth: { persistSession: false, autoRefreshToken: false },
    });
    const { data: authData, error: authError } = await caller.auth.getUser(token);
    if (authError || !authData.user) return json({ error: "Сессия недействительна." }, 401);
    const { data: admin, error: adminError } = await caller.rpc("is_studium_admin");
    if (adminError || admin !== true) return json({ error: "Недостаточно прав." }, 403);

    const payload = await req.json().catch(() => ({}));
    const username = String(payload?.username ?? "").trim().toLowerCase();
    if (!/^[a-z0-9][a-z0-9._-]{2,23}$/.test(username)) return json({ error: "Некорректный логин." }, 400);

    const service = createClient(url, serviceKey, {
      auth: { persistSession: false, autoRefreshToken: false },
    });
    const { data: login, error: lookupError } = await service.from("username_logins")
      .select("user_id").eq("username", username).maybeSingle();
    if (lookupError) return json({ error: "Не удалось найти аккаунт." }, 500);
    if (!login?.user_id) return json({ error: "Пользователь не найден." }, 404);

    const temporaryPassword = generatePassword();
    const { error: updateError } = await service.auth.admin.updateUserById(login.user_id, {
      password: temporaryPassword,
    });
    if (updateError) return json({ error: "Не удалось обновить пароль в Auth." }, 500);

    return json({ username, temporaryPassword });
  } catch {
    return json({ error: "Внутренняя ошибка при сбросе пароля." }, 500);
  }
});
