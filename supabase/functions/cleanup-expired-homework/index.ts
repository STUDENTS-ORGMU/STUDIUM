import "jsr:@supabase/supabase-js@2";
import { createClient } from "https://esm.sh/@supabase/supabase-js@2";
const supabase = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!, { auth: { persistSession: false, autoRefreshToken: false } });
function lessonExpiry(task: Record<string, unknown>): number | null {
  const date = String(task.lessonDate ?? "");
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return null;
  const match = String(task.lessonTime ?? "").match(/^(\d{1,2}):(\d{2})/);
  const time = match ? String(match[1]).padStart(2, "0") + ":" + match[2] + ":00" : "23:59:59";
  const [y, m, d] = date.split("-").map(Number), [h, min, sec] = time.split(":").map(Number);
  const localUtc = Date.UTC(y, m - 1, d, h, min, sec);
  const fmt = new Intl.DateTimeFormat("en-GB", { timeZone: "Europe/Riga", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit", hourCycle: "h23" });
  const parts = Object.fromEntries(fmt.formatToParts(new Date(localUtc)).filter(p => p.type !== "literal").map(p => [p.type, Number(p.value)]));
  const renderedUtc = Date.UTC(parts.year, parts.month - 1, parts.day, parts.hour, parts.minute, parts.second);
  return localUtc - (renderedUtc - localUtc) + 7 * 86400000;
}
Deno.serve(async (req: Request) => {
  if (req.method !== "POST") return new Response("Method not allowed", { status: 405 });
  const supplied = req.headers.get("x-studium-cron-secret") ?? "";
  const { data: authorized, error: authError } = await supabase.rpc("studium_verify_homework_cleanup_secret", { p_secret: supplied });
  if (authError || authorized !== true) return new Response("Unauthorized", { status: 401 });
  const { data: tasks, error } = await supabase.from("group_records").select("group_id,record_id,data").eq("collection_name", "tasks");
  if (error) return Response.json({ error: error.message }, { status: 500 });
  let deletedTasks = 0, deletedFiles = 0, deletedProgress = 0;
  const failures: string[] = [];
  for (const row of tasks ?? []) {
    const expires = lessonExpiry(row.data ?? {});
    if (!expires || expires > Date.now()) continue;
    const paths = [...new Set((Array.isArray(row.data?.attachments) ? row.data.attachments : []).map((f: Record<string, unknown>) => f?.storagePath).filter((p: unknown): p is string => typeof p === "string" && p.length > 0))];
    if (paths.length) {
      const { error: storageError } = await supabase.storage.from("group-materials").remove(paths);
      if (storageError) { failures.push(row.record_id + ": storage: " + storageError.message); continue; }
      deletedFiles += paths.length;
    }
    const { data: progress, error: readError } = await supabase.from("group_records").select("record_id").eq("group_id", row.group_id).eq("collection_name", "taskProgress").eq("data->>taskId", row.record_id);
    if (readError) { failures.push(row.record_id + ": progress lookup: " + readError.message); continue; }
    if ((progress ?? []).length) {
      const { error: progressError } = await supabase.from("group_records").delete().eq("group_id", row.group_id).eq("collection_name", "taskProgress").eq("data->>taskId", row.record_id);
      if (progressError) { failures.push(row.record_id + ": progress delete: " + progressError.message); continue; }
      deletedProgress += progress.length;
    }
    const { error: deleteError } = await supabase.from("group_records").delete().eq("group_id", row.group_id).eq("collection_name", "tasks").eq("record_id", row.record_id);
    if (deleteError) { failures.push(row.record_id + ": task delete: " + deleteError.message); continue; }
    deletedTasks++;
  }
  return Response.json({ deletedTasks, deletedFiles, deletedProgress, failures });
});
