import type { IncomingSlot } from "./feed";
import { BOOKING_RULES } from "./rules";
import { runAvailabilitySync, type Env as SyncEnv } from "./sync";
import {
  getMeta,
  latestPollRun,
  listAvailabilityMarks,
  listMatchScores,
  listMatchedSlots,
  listPlayerNames,
  setAvailabilityMark,
} from "./supabase";

type Env = SyncEnv & {
  ASSETS: Fetcher;
  POLL_SECRET?: string;
};

export default {
  async fetch(request: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
    const url = new URL(request.url);

    if (url.pathname === "/api/health") {
      return json({ ok: true });
    }

    if (url.pathname === "/api/rules") {
      return json({ rules: BOOKING_RULES });
    }

    if (request.method === "OPTIONS" && url.pathname.startsWith("/api/")) {
      return new Response(null, { status: 204, headers: corsHeaders() });
    }

    if (url.pathname === "/api/availability" && request.method === "GET") {
      try {
        requireSupabase(env);
        const [slots, lastPoll, disclaimers, names, scores, marks] =
          await Promise.all([
            listMatchedSlots(env),
            latestPollRun(env),
            getMeta(env, "disclaimers"),
            optional(listPlayerNames(env), [] as string[]),
            optional(listMatchScores(env), []),
            optional(listAvailabilityMarks(env), {} as Record<string, boolean>),
          ]);
        return json({
          venue: env.VENUE_NAME,
          timezone: env.TIMEZONE,
          weeksAhead: env.WEEKS_AHEAD,
          weekendsOnly: env.WEEKENDS_ONLY === "true",
          rules: BOOKING_RULES,
          disclaimers: Array.isArray(disclaimers) ? disclaimers : [],
          names,
          scores,
          marks,
          lastPoll,
          slots,
        });
      } catch (err) {
        return json(
          { error: err instanceof Error ? err.message : String(err) },
          500,
        );
      }
    }

    if (url.pathname === "/api/marks" && request.method === "POST") {
      try {
        requireSupabase(env);
        const body = (await request.json()) as {
          board?: string;
          person?: string;
          day?: string;
          start?: string;
          available?: boolean;
        };
        const boardId = body.board?.trim() ?? "";
        const person = body.person?.trim() ?? "";
        const dayId = body.day?.trim() ?? "";
        const startId = body.start?.trim() ?? "";
        if (!boardId || !person || !dayId || !startId) {
          return json(
            { error: "Body must include board, person, day, and start" },
            400,
          );
        }
        await setAvailabilityMark(env, {
          boardId,
          person,
          dayId,
          startId,
          available: Boolean(body.available),
        });
        const marks = await listAvailabilityMarks(env);
        return json({ ok: true, marks });
      } catch (err) {
        return json(
          { error: err instanceof Error ? err.message : String(err) },
          500,
        );
      }
    }

    if (
      (url.pathname === "/api/sync" || url.pathname === "/api/poll") &&
      request.method === "POST"
    ) {
      return handleProtectedSync(request, env);
    }

    if (url.pathname === "/api/slots" && request.method === "POST") {
      const secret = request.headers.get("X-Poll-Secret");
      if (!env.POLL_SECRET || secret !== env.POLL_SECRET) {
        return json({ error: "Unauthorized" }, 401);
      }
      try {
        const body = (await request.json()) as { slots?: IncomingSlot[] };
        if (!body.slots?.length) {
          return json({ error: "Body must include slots: [...]" }, 400);
        }
        const result = await runAvailabilitySync(env, body.slots);
        return json({ ok: true, ...result });
      } catch (err) {
        return json(
          { error: err instanceof Error ? err.message : String(err) },
          500,
        );
      }
    }

    return env.ASSETS.fetch(request);
  },

  async scheduled(
    _controller: ScheduledController,
    env: Env,
    ctx: ExecutionContext,
  ): Promise<void> {
    if (!env.AVAILABILITY_FEED_URL) {
      console.log("Scheduled sync skipped: no AVAILABILITY_FEED_URL.");
      return;
    }
    try {
      requireSupabase(env);
      ctx.waitUntil(runAvailabilitySync(env));
    } catch (err) {
      console.error("Scheduled sync failed:", err);
    }
  },
};

async function handleProtectedSync(
  request: Request,
  env: Env,
): Promise<Response> {
  const secret = request.headers.get("X-Poll-Secret");
  if (!env.POLL_SECRET || secret !== env.POLL_SECRET) {
    return json({ error: "Unauthorized" }, 401);
  }
  try {
    const result = await runAvailabilitySync(env);
    return json({ ok: true, ...result });
  } catch (err) {
    return json(
      { error: err instanceof Error ? err.message : String(err) },
      500,
    );
  }
}

async function optional<T>(task: Promise<T>, fallback: T): Promise<T> {
  try {
    return await task;
  } catch (err) {
    console.error(err);
    return fallback;
  }
}

function requireSupabase(env: Env): void {
  if (!env.SUPABASE_URL || !env.SUPABASE_SERVICE_ROLE_KEY) {
    throw new Error("Supabase is not configured on this Worker.");
  }
}

function corsHeaders(): Record<string, string> {
  return {
    "Access-Control-Allow-Origin": "*",
    "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
    "Access-Control-Allow-Headers": "Content-Type, X-Poll-Secret",
  };
}

function json(data: unknown, status = 200): Response {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": "no-store",
      ...corsHeaders(),
    },
  });
}
