import * as admin from "firebase-admin";
import * as fs from "fs";
import * as path from "path";
import { weekDocId } from "./espn";
import { scoreWeek } from "./scoring";

/**
 * One-off import of picks made outside the app (see worker/data/historical-picks.txt).
 * Run from GitHub Actions ("Import picks" workflow), which has the service account.
 *
 * Settings (environment variables):
 *   DRY_RUN    "true" (default): only print what would happen, write nothing.
 *   OVERWRITE  "true": replace a player's existing picks for a week. Default: skip them.
 *   POOL_NAME  the pool to import into (default "G-1 Football Pool").
 *
 * Each row's email (if given) is checked against the login account for its UID.
 * Each pick is matched to a game by team name, so the order of picks in the file doesn't matter.
 * A row with any problem (unknown team, missing game, non-member) is skipped and reported.
 * After writing, each touched week is re-scored so standings include the imported picks.
 */
const DRY_RUN = (process.env.DRY_RUN ?? "true") !== "false";
const OVERWRITE = process.env.OVERWRITE === "true";
const POOL_NAME = (process.env.POOL_NAME ?? "G-1 Football Pool").trim();

interface Row {
  line: number;
  week: number;
  name: string;
  email: string | null;
  uid: string;
  picks: string[];
  tiebreaker: number;
}

interface Game {
  id: string;
  homeTeam: string;
  awayTeam: string;
  winner: "home" | "away" | null;
}

const norm = (s: string) =>
  s
    .toLowerCase()
    .replace(/\s+/g, " ")
    .trim()
    .replace(/^la /, "los angeles ")
    .replace(/^ny /, "new york ");

/** "Seattle" matches "Seattle Seahawks"; "LA Rams" matches "Los Angeles Rams". */
const teamMatches = (full: string, pick: string) => {
  const t = norm(full);
  const p = norm(pick);
  return t === p || t.startsWith(p + " ");
};

function parse(text: string): { rows: Row[]; errors: string[] } {
  const rows: Row[] = [];
  const errors: string[] = [];
  text.split(/\r?\n/).forEach((raw, i) => {
    const line = raw.trim();
    if (!line || line.startsWith("#")) return;
    const cells = line.split("|").map((c) => c.trim());
    const week = /^week\s+(\d+)$/i.exec(cells[0] ?? "");
    const tiebreaker = Number(cells[cells.length - 1]);
    // Layout: Week | Name | Email | UID | picks... | tiebreaker (the email column is optional).
    const hasEmail = (cells[2] ?? "").includes("@");
    const uidAt = hasEmail ? 3 : 2;
    if (!week || cells.length < uidAt + 3 || !cells[uidAt] || !Number.isInteger(tiebreaker)) {
      errors.push(`line ${i + 1}: cannot read this row`);
      return;
    }
    rows.push({
      line: i + 1,
      week: Number(week[1]),
      name: cells[1],
      email: hasEmail ? cells[2].toLowerCase() : null,
      uid: cells[uidAt],
      picks: cells.slice(uidAt + 1, -1).filter(Boolean),
      tiebreaker,
    });
  });
  return { rows, errors };
}

async function main(): Promise<void> {
  const raw = process.env.FIREBASE_SERVICE_ACCOUNT;
  if (!raw) throw new Error("FIREBASE_SERVICE_ACCOUNT is not set.");
  admin.initializeApp({ credential: admin.credential.cert(JSON.parse(raw)) });
  const db = admin.firestore();

  console.log(DRY_RUN ? "DRY RUN: nothing will be written." : "LIVE RUN: writing picks.");
  console.log(`Pool: "${POOL_NAME}"   overwrite existing: ${OVERWRITE}`);

  const file = path.join(__dirname, "..", "data", "historical-picks.txt");
  const { rows, errors: parseErrors } = parse(fs.readFileSync(file, "utf8"));
  parseErrors.forEach((e) => console.error("PROBLEM " + e));
  let problems = parseErrors.length;

  const found = await db.collection("pools").where("name", "==", POOL_NAME).get();
  if (found.size !== 1) {
    throw new Error(`Expected exactly one pool named "${POOL_NAME}", found ${found.size}.`);
  }
  const pool = found.docs[0];
  const season = pool.data().season as number;
  const members = new Set<string>(pool.data().memberUids ?? []);
  console.log(`Found pool ${pool.id}, season ${season}, ${members.size} members.\n`);

  const weeks = [...new Set(rows.map((r) => r.week))].sort((a, b) => a - b);
  const emailOwner = new Map<string, string | null>(); // email -> uid of that login (null = none)
  const touched: string[] = [];
  let written = 0;
  let skipped = 0;

  for (const weekNumber of weeks) {
    const weekId = weekDocId(season, weekNumber);
    const weekRef = pool.ref.collection("weeks").doc(weekId);
    const gamesSnap = await weekRef.collection("games").get();
    const games: Game[] = gamesSnap.docs.map((d) => ({
      id: d.id,
      homeTeam: d.data().homeTeam as string,
      awayTeam: d.data().awayTeam as string,
      winner: (d.data().winner as "home" | "away" | null) ?? null,
    }));
    console.log(`== Week ${weekNumber} (${weekId}): ${games.length} games ==`);
    if (games.length === 0) {
      console.error(`PROBLEM week ${weekNumber}: no games found in the database; skipping the week.`);
      problems++;
      continue;
    }

    for (const row of rows.filter((r) => r.week === weekNumber)) {
      const who = `${row.name} (${row.uid.slice(0, 6)}…)`;
      const issues: string[] = [];

      if (!members.has(row.uid)) issues.push("not a member of this pool");
      if (row.email) {
        if (!emailOwner.has(row.email)) {
          try {
            emailOwner.set(row.email, (await admin.auth().getUserByEmail(row.email)).uid);
          } catch {
            emailOwner.set(row.email, null);
          }
        }
        const owner = emailOwner.get(row.email);
        if (owner === null) issues.push(`no login account found for ${row.email}`);
        else if (owner !== row.uid) issues.push(`UID does not belong to ${row.email}`);
      }

      const selections: Record<string, "home" | "away"> = {};
      for (const pick of row.picks) {
        const hits = games.filter((g) => teamMatches(g.homeTeam, pick) || teamMatches(g.awayTeam, pick));
        if (hits.length === 0) {
          issues.push(`"${pick}" matches no game this week`);
          continue;
        }
        if (hits.length > 1) {
          issues.push(`"${pick}" matches more than one game`);
          continue;
        }
        const g = hits[0];
        if (selections[g.id]) {
          issues.push(`two picks for ${g.awayTeam} @ ${g.homeTeam}`);
          continue;
        }
        selections[g.id] = teamMatches(g.homeTeam, pick) ? "home" : "away";
      }
      const missing = games.filter((g) => !selections[g.id]);
      if (missing.length > 0) {
        issues.push("no pick for: " + missing.map((g) => `${g.awayTeam} @ ${g.homeTeam}`).join("; "));
      }

      if (issues.length > 0) {
        problems++;
        skipped++;
        console.error(`PROBLEM ${who}, line ${row.line}: ${issues.join(" | ")} -> row skipped`);
        continue;
      }

      const pickRef = weekRef.collection("picks").doc(row.uid);
      if (!OVERWRITE && (await pickRef.get()).exists) {
        skipped++;
        console.log(`skip    ${who}: picks already exist (set overwrite to replace)`);
        continue;
      }

      const correct = games.filter((g) => g.winner && selections[g.id] === g.winner).length;
      console.log(
        `${DRY_RUN ? "would write" : "write"} ${who}: ${row.picks.length} picks, ` +
          `tiebreaker ${row.tiebreaker}, ${correct}/${games.length} correct`,
      );
      if (!DRY_RUN) {
        await pickRef.set({
          selections,
          tiebreakerGuess: row.tiebreaker,
          submittedAt: admin.firestore.FieldValue.serverTimestamp(),
        });
        await weekRef
          .collection("submissions")
          .doc(row.uid)
          .set({ submittedAt: admin.firestore.FieldValue.serverTimestamp() });
      }
      written++;
      if (!touched.includes(weekId)) touched.push(weekId);
    }
    console.log("");
  }

  if (!DRY_RUN) {
    for (const weekId of touched) {
      const ok = await scoreWeek(pool.id, weekId);
      console.log(`re-scored ${weekId}: ${ok ? "done" : "not scored (last game not final)"}`);
    }
  }

  console.log(
    `\nSummary: ${written} ${DRY_RUN ? "would be written" : "written"}, ${skipped} skipped, ` +
      `${problems} problem(s).`,
  );
  if (problems > 0) process.exitCode = 1;
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
