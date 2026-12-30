import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import { createClient } from "jsr:@supabase/supabase-js@2";

const cors = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
};

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: cors });
  try {
    const { token } = await req.json();
    if (typeof token !== "string" || !/^[a-f0-9]{32}$/.test(token)) {
      return Response.json({ error: "invalid" }, { status: 400, headers: cors });
    }
    const admin = createClient(
      Deno.env.get("SUPABASE_URL")!,
      Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!,
    );
    const { data, error } = await admin.rpc("get_shared_journal", { p_token: token });
    if (error || !data) {
      return Response.json({ error: "not found" }, { status: 404, headers: cors });
    }
    const urls: Record<string, string> = {};
    for (const trip of data.trips ?? []) {
      for (const media of trip.media ?? []) {
        if (!media.path) continue;
        const signed = await admin.storage.from("journal-media").createSignedUrl(media.path, 3600);
        if (signed.data?.signedUrl) urls[media.id] = signed.data.signedUrl;
      }
    }
    return Response.json({ journal: data, urls }, { headers: cors });
  } catch {
    return Response.json({ error: "unavailable" }, { status: 500, headers: cors });
  }
});
