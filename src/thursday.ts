import type { Env } from "./sync";

const YES_PAYMENT_MESSAGE =
  "If you choose Yes, you may be required to pay your share of the court if you pull out and no replacement is found. Only confirm if you accept that.";

type AvailabilityRow = {
  player_key: string;
  display_name: string;
  slot_date: string;
  response: string;
  format_choice: string | null;
  updated_at: string | null;
};

type FinalYesRow = {
  slot_date: string;
  player_key: string;
  display_name: string;
  lineup_role: string;
  slot_rank: number | null;
};

type PlayRow = {
  player_key: string;
  thursday_date: string;
};

type SaveBody = {
  player_key?: string;
  display_name?: string;
  slot_date?: string;
  response?: string;
  format_choice?: string | null;
  yes_acknowledged?: boolean;
  poll_id?: string;
};

const MONDAY_MATCHES = [
  {
    id: "2026-12-21",
    label: "Monday 17:30",
    sort: "2026-12-21T17:30",
  },
  {
    id: "2026-12-18",
    label: "Monday 19:00",
    sort: "2026-12-21T19:00",
  },
];

function headers(env: Env, extra?: Record<string, string>) {
  return {
    apikey: env.SUPABASE_SERVICE_ROLE_KEY,
    Authorization: `Bearer ${env.SUPABASE_SERVICE_ROLE_KEY}`,
    "Content-Type": "application/json",
    ...extra,
  };
}

async function rest<T>(env: Env, path: string, init?: RequestInit): Promise<T> {
  const res = await fetch(`${env.SUPABASE_URL}/rest/v1/${path}`, {
    ...init,
    headers: {
      ...headers(env, init?.headers as Record<string, string> | undefined),
    },
  });
  const text = await res.text();
  if (!res.ok) {
    throw new Error(text);
  }
  if (!text) return [] as T;
  return JSON.parse(text) as T;
}

function londonToday(): string {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: "Europe/London",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(new Date());
}

function addDays(iso: string, days: number): string {
  const [year, month, day] = iso.split("-").map(Number);
  const date = new Date(Date.UTC(year!, month! - 1, day!));
  date.setUTCDate(date.getUTCDate() + days);
  return date.toISOString().slice(0, 10);
}

function weekday(iso: string): number {
  const [year, month, day] = iso.split("-").map(Number);
  return new Date(Date.UTC(year!, month! - 1, day!)).getUTCDay();
}

function daysUntil(today: string, date: string): number {
  const start = Date.parse(`${today}T00:00:00Z`);
  const end = Date.parse(`${date}T00:00:00Z`);
  return Math.round((end - start) / 86_400_000);
}

function upcomingThursdays(today: string): string[] {
  const dates: string[] = [];
  for (let offset = 0; offset < 42; offset += 1) {
    const date = addDays(today, offset);
    if (weekday(date) === 4) dates.push(date);
  }
  return dates;
}

function person(
  row: AvailabilityRow,
  slot: number,
  recentGames: number,
) {
  return {
    player_key: row.player_key,
    display_name: row.display_name,
    slot,
    recent_games: recentGames,
    replied_at: row.updated_at,
  };
}

export async function thursdayBoard(env: Env, playerKey: string) {
  const today = londonToday();
  const dates = upcomingThursdays(today);
  const inDates = dates.join(",");
  const recentStart = addDays(today, -14);
  const [rows, finals, plays] = await Promise.all([
    rest<AvailabilityRow[]>(
      env,
      `thursday_availability?slot_date=in.(${inDates})&select=player_key,display_name,slot_date,response,format_choice,updated_at`,
    ),
    rest<FinalYesRow[]>(
      env,
      "thursday_final_yes?select=slot_date,player_key,display_name,lineup_role,slot_rank&order=slot_date.desc,slot_rank.asc",
    ),
    rest<PlayRow[]>(
      env,
      `game_play_log?thursday_date=gte.${recentStart}&select=player_key,thursday_date`,
    ),
  ]);

  const recent = new Map<string, number>();
  for (const play of plays) {
    if (play.thursday_date >= today) continue;
    recent.set(play.player_key, (recent.get(play.player_key) ?? 0) + 1);
  }

  const myResponses: Record<string, { response: string; format_choice: string | null }> =
    {};
  const upcoming: { date: string; response: string; role: string }[] = [];

  const thursdays = dates.map((date) => {
    const mine = rows.filter((row) => row.slot_date === date);
    const yes = mine
      .filter((row) => row.response === "yes")
      .sort((a, b) => {
        const aRank = (recent.get(a.player_key) ?? 0) >= 2 ? 0 : 1;
        const bRank = (recent.get(b.player_key) ?? 0) >= 2 ? 0 : 1;
        if (aRank !== bRank) return aRank - bRank;
        return (a.updated_at ?? "").localeCompare(b.updated_at ?? "");
      });
    const maybe = mine
      .filter((row) => row.response === "maybe")
      .sort((a, b) => (a.updated_at ?? "").localeCompare(b.updated_at ?? ""));
    const away = daysUntil(today, date);
    const six = away > 7 && yes.length >= 6;
    const target = six ? 6 : 4;
    const confirmed = yes.slice(0, target);
    const backup = yes.slice(target);
    const player = mine.find((row) => row.player_key === playerKey);
    if (player) {
      myResponses[date] = {
        response: player.response,
        format_choice: player.format_choice,
      };
      if (player.response === "yes" || player.response === "maybe") {
        const role = confirmed.some((row) => row.player_key === playerKey)
          ? "confirmed"
          : backup.some((row) => row.player_key === playerKey)
            ? "backup"
            : player.response;
        upcoming.push({ date, response: player.response, role });
      }
    }
    return {
      date,
      yes: yes.length,
      maybe: maybe.length,
      unavailable: mine.filter((row) => row.response === "unavailable").length,
      unset: mine.filter((row) => row.response === "unset").length,
      in_count: yes.length,
      format_4_60: mine.filter((row) => row.format_choice === "4-60").length,
      format_6_90: mine.filter((row) => row.format_choice === "6-90").length,
      players_in: yes.map((row) => row.display_name),
      roster: {
        days_until: away,
        target_players: target,
        duration_minutes: six ? 90 : 60,
        format_label: six ? "6 players · 90 min" : "4 players · 60 min",
        may_switch_to_six: away > 7,
        yes_count: yes.length,
        priority_note: null,
        confirmed: confirmed.map((row, index) =>
          person(row, index + 1, recent.get(row.player_key) ?? 0),
        ),
        backup: backup.map((row, index) =>
          person(row, target + index + 1, recent.get(row.player_key) ?? 0),
        ),
        maybe: maybe.map((row) => ({
          player_key: row.player_key,
          display_name: row.display_name,
        })),
      },
    };
  });

  const playedMap = new Map<string, { name: string; rank: number }[]>();
  for (const row of finals) {
    if (row.slot_date >= today || row.lineup_role !== "confirmed") continue;
    const list = playedMap.get(row.slot_date) ?? [];
    list.push({ name: row.display_name, rank: row.slot_rank ?? 99 });
    playedMap.set(row.slot_date, list);
  }
  const played = [...playedMap.entries()]
    .sort(([a], [b]) => b.localeCompare(a))
    .map(([date, names]) => ({
      date,
      names: names.sort((a, b) => a.rank - b.rank).map((item) => item.name),
    }));

  const past = finals
    .filter((row) => row.player_key === playerKey && row.slot_date < today)
    .sort((a, b) => b.slot_date.localeCompare(a.slot_date));

  let mondayMatches: Awaited<ReturnType<typeof loadMondayMatches>> = [];
  let mondayError: string | undefined;
  try {
    mondayMatches = await loadMondayMatches(env, playerKey);
  } catch (err) {
    mondayError = err instanceof Error ? err.message : String(err);
    console.error(err);
  }

  return {
    thursdays,
    timezone: env.TIMEZONE || "Europe/London",
    weeks_ahead: Number(env.WEEKS_AHEAD) || 3,
    yes_payment_message: YES_PAYMENT_MESSAGE,
    my_responses: myResponses,
    monday_matches: mondayMatches,
    ...(mondayError ? { monday_error: mondayError } : {}),
    played,
    player_schedule: playerKey
      ? {
          upcoming,
          past: past.map((row) => ({
            slot_date: row.slot_date,
            lineup_role: row.lineup_role,
            slot_rank: row.slot_rank,
            display_name: row.display_name,
          })),
        }
      : undefined,
  };
}

async function loadMondayMatches(env: Env, playerKey: string) {
  const ids = MONDAY_MATCHES.map((match) => match.id).join(",");
  const rows = await rest<AvailabilityRow[]>(
    env,
    `thursday_availability?slot_date=in.(${ids})&select=player_key,display_name,slot_date,response,format_choice,updated_at`,
  );
  return MONDAY_MATCHES.map((match) => {
    const mine = rows.filter((row) => row.slot_date === match.id);
    const yesNames = mine
      .filter((row) => row.response === "yes")
      .map((row) => row.display_name);
    const maybeNames = mine
      .filter((row) => row.response === "maybe")
      .map((row) => row.display_name);
    const player = mine.find((row) => row.player_key === playerKey);
    return {
      id: match.id,
      label: match.label,
      sort: match.sort,
      yes: yesNames.length,
      my_response: player?.response ?? "unset",
      yes_names: yesNames,
      maybe_names: maybeNames,
    };
  });
}

async function saveMondayMatch(
  env: Env,
  body: SaveBody,
  playerKey: string,
  displayName: string,
  response: string,
) {
  const matchId = body.poll_id?.trim() ?? "";
  if (!MONDAY_MATCHES.some((match) => match.id === matchId)) {
    return { error: "Unknown match" as const };
  }
  const now = new Date().toISOString();
  await rest(env, "thursday_availability?on_conflict=player_key,slot_date", {
    method: "POST",
    headers: { Prefer: "resolution=merge-duplicates,return=minimal" },
    body: JSON.stringify({
      player_key: playerKey,
      display_name: displayName,
      slot_date: matchId,
      response,
      format_choice: null,
      yes_acknowledged_at: response === "yes" ? now : null,
      updated_at: now,
    }),
  });
  return thursdayBoard(env, playerKey);
}

export async function saveThursday(env: Env, body: SaveBody) {
  const playerKey = body.player_key?.trim() ?? "";
  const displayName = body.display_name?.trim() ?? "";
  const slotDate = body.slot_date?.trim() ?? "";
  const response = body.response?.trim() ?? "";
  if (!playerKey || !displayName || !response || (!slotDate && !body.poll_id)) {
    return { error: "Missing required fields" as const };
  }
  if (!["unset", "unavailable", "maybe", "yes"].includes(response)) {
    return { error: "Invalid response" as const };
  }
  if (response === "yes" && body.yes_acknowledged !== true) {
    return { error: "Confirm Yes before saving" as const };
  }
  if (body.poll_id) {
    return saveMondayMatch(env, body, playerKey, displayName, response);
  }
  if (!slotDate) {
    return { error: "Missing required fields" as const };
  }
  if (!/^\d{4}-\d{2}-\d{2}$/.test(slotDate)) {
    return { error: "Invalid date" as const };
  }
  if (!["unset", "unavailable", "maybe", "yes"].includes(response)) {
    return { error: "Invalid response" as const };
  }
  if (response === "yes" && body.yes_acknowledged !== true) {
    return { error: "Confirm Yes before saving" as const };
  }
  const now = new Date().toISOString();
  const record = {
    player_key: playerKey,
    display_name: displayName,
    slot_date: slotDate,
    response,
    format_choice:
      response === "yes" || response === "maybe" ? body.format_choice ?? null : null,
    yes_acknowledged_at: response === "yes" ? now : null,
    updated_at: now,
  };
  await rest(
    env,
    "thursday_availability?on_conflict=player_key,slot_date",
    {
      method: "POST",
      headers: { Prefer: "resolution=merge-duplicates,return=minimal" },
      body: JSON.stringify(record),
    },
  );
  return thursdayBoard(env, playerKey);
}
